// svcore.js：「ストリートビューをつくる」のデータを扱う関数。DOM は使わない（node でも試せる）。
// 文書の形は fudooka-vr-streetview の version 1（結果/ストリートビュー_UX設計.md の §5）。
// 矢印（tour.links）の形は、地図ツールの pano.links と同じ意味。

export const SV_FORMAT = 'fudooka-vr-streetview';
export const MAP_FORMAT = 'fudooka-vr-map';
export const SV_VERSION = 1;
export const NAME_MAX = 20;

export const nowIso = () => new Date().toISOString();
export const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const clone = (x) => JSON.parse(JSON.stringify(x));
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

/** 向き（度）を -180〜180 に直す。小数1けた */
export function wrapYaw(y) {
  let r = ((y % 360) + 360) % 360;
  if (r > 180) r -= 360;
  return Math.round(r * 10) / 10;
}
export const clampPitch = (p) => Math.max(-85, Math.min(85, p));

// ---------------------------------------------------------------- 文書
export function newSvDoc() {
  return {
    format: SV_FORMAT, version: SV_VERSION, title: '', author: '',
    createdAt: nowIso(), updatedAt: nowIso(),
    tour: { photos: [], links: [], initialView: { yaw: 0, pitch: 0, fov: 75 } },
    assets: {},
  };
}

/** 古い版 → 新しい版への変換。version を上げたらここに足す */
export function migrate(d) {
  return d;
}

/** 欠けている欄を補う。知らない欄は触らず残す。assetId が重なった写真は表示・編集から外して tour.photosIgnored に残す */
export function normalize(d) {
  if (!isObj(d.tour)) d.tour = {};
  const t = d.tour;
  if (!Array.isArray(t.links)) t.links = [];
  if (!isObj(t.initialView)) t.initialView = { yaw: 0, pitch: 0, fov: 75 };
  const seen = new Set();
  const keep = [];
  const ignored = Array.isArray(t.photosIgnored) ? t.photosIgnored : [];
  for (const p of (Array.isArray(t.photos) ? t.photos : [])) {
    if (isObj(p) && typeof p.assetId === 'string' && !seen.has(p.assetId)) {
      seen.add(p.assetId);
      if (typeof p.name !== 'string') p.name = '';
      keep.push(p);
    } else {
      ignored.push(p);
    }
  }
  t.photos = keep;
  if (ignored.length) t.photosIgnored = ignored;
  if (!isObj(d.assets)) d.assets = {};
  if (typeof d.title !== 'string') d.title = '';
  if (typeof d.author !== 'string') d.author = '';
  return d;
}

/** 開いてよいデータか。だめなら { message }、よければ null */
export function checkSvDoc(d) {
  if (!isObj(d)) return { message: 'このファイルは「ストリートビューをつくる」のデータではありません。' };
  if (d.format === MAP_FORMAT) return { message: '地図ツールのファイルです。「地図に360度を置く（つなぐマップ360）」で開いてね。' };
  if (d.format !== SV_FORMAT) return { message: 'このファイルは「ストリートビューをつくる」のデータではありません。' };
  if (typeof d.version !== 'number') return { message: 'データの版が分かりません。' };
  return null;
}
export const isNewerVersion = (d) => typeof d.version === 'number' && d.version > SV_VERSION;

/** 確かめてから形をととのえて返す。だめなら Error */
export function acceptSvDoc(d) {
  const bad = checkSvDoc(d);
  if (bad) throw new Error(bad.message);
  return normalize(migrate(d));
}

/** どこからも使われていない写真（asset）を消す。知らない欄にある id も "文字" で探すので巻きぞえにならない */
export function pruneAssets(d) {
  const { assets, ...rest } = d;
  const refs = JSON.stringify(rest);
  for (const id of Object.keys(assets)) if (!refs.includes(JSON.stringify(id))) delete assets[id];
  return d;
}

export const hasContent = (d) => !!(d.title || (d.tour && ((d.tour.photos || []).length || (d.tour.links || []).length)));
export function metaOf(d) {
  const t = d.tour || {};
  return { title: d.title || '', at: d.updatedAt || '', content: hasContent(d), photos: (t.photos || []).length, links: (t.links || []).length };
}

// ---------------------------------------------------------------- 矢印
/** 表示できる矢印か（形が正しい） */
export const linkValid = (l) => isObj(l) && typeof l.from === 'string' && typeof l.to === 'string'
  && typeof l.yaw === 'number' && typeof l.pitch === 'number' && isFinite(l.yaw + l.pitch);

/** ids の中で、id から出る（表示できる）矢印 */
export function arrowsFrom(links, id, ids) {
  return (links || []).filter((l) => linkValid(l) && l.from === id && l.to !== id && ids.includes(l.to));
}

/** 初めの名前：すぐ次なら「つぎ」、すぐ前なら「まえ」、遠い写真は「5枚目へ」（i, j は 0 始まりの番号） */
export function defaultLabel(i, j) {
  if (j === i + 1) return 'つぎ';
  if (j === i - 1) return 'まえ';
  return `${j + 1}枚目へ`;
}

/** 自動でつけた名前（labelAuto）の矢印だけ、いまの写真の並びに合わせて名前をつけなおす */
export function relabelAuto(tour) {
  const ids = (tour.photos || []).map((p) => p.assetId);
  for (const l of tour.links || []) {
    if (!linkValid(l) || l.labelAuto !== true) continue;
    const i = ids.indexOf(l.from), j = ids.indexOf(l.to);
    if (i >= 0 && j >= 0) l.label = defaultLabel(i, j);
  }
}

/**
 * i 枚目の写真に置く矢印の行き先（番号）。
 * ① つぎ（まだ矢印が無ければ）→ ② まえ → ③ まだ矢印が無い写真のうち、近い番号 → ④ 全部にあるなら null
 */
export function pickDest(ids, links, i) {
  const have = new Set(arrowsFrom(links, ids[i], ids).map((l) => l.to));
  const free = (j) => j >= 0 && j < ids.length && j !== i && !have.has(ids[j]);
  if (free(i + 1)) return i + 1;
  if (free(i - 1)) return i - 1;
  for (let d = 2; d < ids.length; d++) {
    if (free(i + d)) return i + d;
    if (free(i - d)) return i - d;
  }
  return null;
}

/** 矢印を links に入れる（今の svPut）。同じ from→to が既にあれば、重ねずに向きだけ置きかえる（名前・着いたときの向きは残す）。入れた矢印を返す */
export function putLink(links, link) {
  const k = links.findIndex((l) => isObj(l) && l.from === link.from && l.to === link.to);
  if (k >= 0) {
    const old = links[k];
    const keepLabel = typeof old.label === 'string' && old.label;
    links[k] = { ...old, ...link, label: keepLabel ? old.label : link.label };
    if (keepLabel) { if (old.labelAuto === undefined) delete links[k].labelAuto; else links[k].labelAuto = old.labelAuto; }
    if (old.arrive === undefined) delete links[k].arrive; else links[k].arrive = old.arrive;   // 自分で決めた「着いたときの向き」を上書きしない
    return links[k];
  }
  links.push(link);
  return link;
}

/**
 * 帰りの矢印（to→from を yaw+180°・同じ pitch）。to→from がもうあるときは、それには触らず null を返す
 * （自分で直した帰りの矢印を上書きしないため）。
 */
export function putBackLink(links, ids, fwd) {
  if (links.some((l) => isObj(l) && l.from === fwd.to && l.to === fwd.from)) return null;
  const i = ids.indexOf(fwd.from), j = ids.indexOf(fwd.to);
  const back = {
    from: fwd.to, to: fwd.from, yaw: wrapYaw(fwd.yaw + 180), pitch: fwd.pitch,
    label: (i >= 0 && j >= 0) ? defaultLabel(j, i) : 'まえ', labelAuto: true,
    arrive: { yaw: 0, pitch: 0, how: 'forward' },   // 値は refreshForwardArrives が入れる
  };
  links.push(back);
  return back;
}

// ---------------------------------------------------------------- 向き（着いたときの向き・写真ごとの最初の向き・北合わせ）
export const DEFAULT_VIEW = { yaw: 0, pitch: 0, fov: 75 };
/** 向きとして使える形か（{yaw, pitch} が数）。形の悪い値は「無いもの」として扱う（消さない） */
export const isView = (v) => !!(isObj(v) && typeof v.yaw === 'number' && typeof v.pitch === 'number' && isFinite(v.yaw + v.pitch));
/** 矢印の「着いたときの向き」。無い・形が悪い → null（＝そのまま） */
export const arriveOf = (l) => (isObj(l) && isView(l.arrive) ? l.arrive : null);
/** 'keep'（そのまま）／'forward'（進む向き）／'pick'（えらんだ向き）。how が分からない値は pick */
export const arriveHow = (l) => { const a = arriveOf(l); return !a ? 'keep' : (a.how === 'forward' ? 'forward' : 'pick'); };
const isDefaultView = (v) => !isView(v) || (v.yaw === 0 && v.pitch === 0 && (v.fov == null || v.fov === 75));
/** 写真ごとの最初の向き：1枚目は tour.initialView、ほかは photos[].view。無ければ null（向きを変えない） */
export function photoViewOf(tour, assetId) {
  const i = (tour.photos || []).findIndex((p) => p.assetId === assetId);
  if (i < 0) return null;
  if (i === 0) return isView(tour.initialView) ? tour.initialView : null;
  return isView(tour.photos[i].view) ? tour.photos[i].view : null;
}
/** 最初の向きが決まっているか（1枚目は initialView が初めの値のままでなければ決まっている） */
export function hasPhotoView(tour, assetId) {
  const i = (tour.photos || []).findIndex((p) => p.assetId === assetId);
  if (i < 0) return false;
  return i === 0 ? !isDefaultView(tour.initialView) : isView(tour.photos[i].view);
}
/** その写真の最初の向きを決める（1枚目は initialView、ほかは view）。view は {yaw, pitch, fov} */
export function setPhotoView(tour, assetId, view) {
  const i = (tour.photos || []).findIndex((p) => p.assetId === assetId);
  if (i < 0 || !isView(view)) return false;
  const v = { yaw: view.yaw, pitch: view.pitch, fov: typeof view.fov === 'number' ? view.fov : 75 };
  if (i === 0) { tour.initialView = v; delete tour.photos[0].view; } else tour.photos[i].view = v;
  return true;
}
/** 1枚目が入れかわったとき：新しい1枚目の view を initialView に、古い1枚目に古い initialView を view として残す */
function swapStart(tour, oldFirst, newFirst) {
  if (!oldFirst || !newFirst || oldFirst === newFirst) return;
  const iv = tour.initialView;
  if (!isDefaultView(iv)) oldFirst.view = clone(iv);
  if (isView(newFirst.view)) { tour.initialView = { fov: 75, ...clone(newFirst.view) }; delete newFirst.view; }
  else tour.initialView = clone(DEFAULT_VIEW);
}

const northNum = (p) => (p && typeof p.north === 'number' && isFinite(p.north) ? p.north : null);
/**
 * 「進む向き」：A→B の矢印で B に着いたとき、進んできた方向を B の写真の中の向き（yaw）で表す。
 * ① 写真ごとの north が両方にあればそれ ② B→A の矢印の yaw + 180 ③ A→B の yaw
 */
export function forwardArrive(tour, link) {
  const ph = (id) => (tour.photos || []).find((p) => p.assetId === id);
  const nA = northNum(ph(link.from)), nB = northNum(ph(link.to));
  if (nA != null && nB != null) return { yaw: wrapYaw(link.yaw - nA + nB), pitch: 0, how: 'forward' };
  const back = (tour.links || []).find((l) => linkValid(l) && l.from === link.to && l.to === link.from);
  if (back) return { yaw: wrapYaw(back.yaw + 180), pitch: 0, how: 'forward' };
  return { yaw: wrapYaw(link.yaw), pitch: 0, how: 'forward' };
}
/** how が 'forward' の矢印すべての arrive を計算しなおす（'pick'・arrive 無しには触らない）。変えた数を返す */
export function refreshForwardArrives(tour) {
  let n = 0;
  for (const l of tour.links || []) {
    if (!linkValid(l) || !isObj(l.arrive) || l.arrive.how !== 'forward') continue;
    const a = forwardArrive(tour, l);
    if (!isView(l.arrive) || l.arrive.yaw !== a.yaw || l.arrive.pitch !== a.pitch) { l.arrive = a; n++; }
  }
  return n;
}

const pos2 = (p) => (p && isObj(p.pos) && typeof p.pos.x === 'number' && typeof p.pos.y === 'number' && isFinite(p.pos.x + p.pos.y) ? p.pos : null);
/** 地図の上での方向（度。上が0・時計回り。-180〜180）。a, b は {x, y}（0〜1の割合）、planSize は {w, h}（画素） */
export function bearing(a, b, planSize) {
  const dx = (b.x - a.x) * planSize.w, dy = (b.y - a.y) * planSize.h;
  return Math.atan2(dx, -dy) * 180 / Math.PI;
}
/** 写真の中で「平面図の上」にあたる yaw。north があればそれ、無ければ地図の位置と矢印から求める（円の平均）。分からなければ null */
export function northOf(tour, assetId, planSize) {
  const ph = (tour.photos || []).find((p) => p.assetId === assetId);
  if (!ph) return null;
  if (northNum(ph) != null) return ph.north;
  const A = pos2(ph);
  if (!A || !planSize) return null;
  const ds = [];   // 矢印ごとの「地図の上」の推定（ラジアン）
  for (const l of tour.links || []) {
    if (!linkValid(l) || l.from !== assetId) continue;
    const B = pos2((tour.photos || []).find((p) => p.assetId === l.to));
    if (!B || Math.abs((B.x - A.x) * planSize.w) + Math.abs((B.y - A.y) * planSize.h) < planSize.w * 0.005) continue;
    ds.push((l.yaw - bearing(A, B, planSize)) * Math.PI / 180);
  }
  const mean = (a) => Math.atan2(a.reduce((s, d) => s + Math.sin(d), 0), a.reduce((s, d) => s + Math.cos(d), 0)) * 180 / Math.PI;
  if (!ds.length) return null;
  let m = mean(ds);
  if (ds.length >= 3) {   // 3本以上あるとき、平均から 30 度より外れた矢印（遠くの写真への近道など）は、平均から外す
    const keep = ds.filter((d) => Math.abs(wrapYaw(d * 180 / Math.PI - m)) <= 30);
    if (keep.length >= 2 && keep.length < ds.length) m = mean(keep);
  }
  return wrapYaw(m);
}

// ---------------------------------------------------------------- 平面図（tour.plan・photos[].pos）
const clamp01 = (v) => Math.max(0, Math.min(1, v));
/** 平面図 { assetId, name }。無い・形が悪い → null（データは消さない） */
export const planOf = (tour) => (tour && isObj(tour.plan) && typeof tour.plan.assetId === 'string' && tour.plan.assetId ? tour.plan : null);
/** 写真の地図の位置 {x, y}（0〜1 に収めて返す）。数でなければ null（＝置いていない。データは消さない） */
export function posOf(photo) {
  const p = pos2(photo);
  return p ? { x: clamp01(p.x), y: clamp01(p.y) } : null;
}
/** 写真の位置を書く（0〜1・小数3けた）。書いたら true */
export function setPos(tour, assetId, x, y) {
  const ph = (tour.photos || []).find((p) => p.assetId === assetId);
  if (!ph || typeof x !== 'number' || typeof y !== 'number' || !isFinite(x + y)) return false;
  ph.pos = { x: Math.round(clamp01(x) * 1000) / 1000, y: Math.round(clamp01(y) * 1000) / 1000 };
  return true;
}
/** 地図に置いた写真の数 { placed, total }（ids：数える写真。省略すると全部） */
export function planProgress(tour, ids) {
  const list = (tour.photos || []).filter((p) => !ids || ids.includes(p.assetId));
  return { placed: list.filter((p) => posOf(p)).length, total: list.length };
}
/** 次に置く写真：from の次から数えて、最初の「まだ」。無ければ先頭から。ぜんぶ置いてあれば null。from は assetId（省略可） */
export function nextUnplaced(tour, from) {
  const a = tour.photos || [];
  const k = from ? a.findIndex((p) => p.assetId === from) : -1;
  for (let i = k + 1; i < a.length; i++) if (!posOf(a[i])) return a[i].assetId;
  for (let i = 0; i < a.length; i++) if (!posOf(a[i])) return a[i].assetId;
  return null;
}
/**
 * 地図の線 [{x1,y1,x2,y2,dashed}]。
 * mode 'order'：置いた写真を番号の順につなぐ（置いていない写真をとばした所は点線）
 * mode 'arrows'：矢印のつながり（A→B と B→A は1本にまとめる。両方とも置いてあるものだけ）
 */
export function planLines(tour, mode, ids) {
  const photos = (tour.photos || []).filter((p) => !ids || ids.includes(p.assetId));
  const out = [];
  if (mode === 'arrows') {
    const at = (id) => posOf(photos.find((p) => p.assetId === id));
    const seen = new Set();
    for (const l of tour.links || []) {
      if (!linkValid(l) || l.from === l.to) continue;
      const key = [l.from, l.to].sort().join('|');
      if (seen.has(key)) continue;
      const a = at(l.from), b = at(l.to);
      if (!a || !b) continue;
      seen.add(key);
      out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, dashed: false });
    }
    return out;
  }
  let prev = null, skipped = false;
  for (const p of photos) {
    const q = posOf(p);
    if (!q) { if (prev) skipped = true; continue; }
    if (prev) out.push({ x1: prev.x, y1: prev.y, x2: q.x, y2: q.y, dashed: skipped });
    prev = q; skipped = false;
  }
  return out;
}
/** 扇の向き：いま見ている向き（yaw）から、その写真の「地図の上」の向き（north）を引く。north が分からなければ null */
export const fanBearing = (viewYaw, north) => (typeof north === 'number' && isFinite(north) ? wrapYaw(viewYaw - north) : null);

// ---------------------------------------------------------------- 数値を打って直す（範囲）
/** 打てる数の範囲。yaw は -180〜180（外は丸める）、pitch は -90〜90、fov は 30〜120、地図の位置は 0〜1 */
export const NUM_RANGE = { yaw: [-180, 180], pitch: [-90, 90], fov: [30, 120], pos: [0, 1] };
/** 打った数を、範囲に直して返す。{ value, fixed（直したか） }。数でなければ null。yaw・pitch は小数1けた、fov は整数、pos は小数3けた */
export function fixNum(kind, raw) {
  if (typeof raw !== 'number' || !isFinite(raw) || !NUM_RANGE[kind]) return null;
  const [lo, hi] = NUM_RANGE[kind];
  if (kind === 'yaw') return { value: raw === -180 ? -180 : wrapYaw(raw), fixed: raw < lo || raw > hi };
  const v = Math.max(lo, Math.min(hi, raw));
  const k = kind === 'pos' ? 1000 : (kind === 'fov' ? 1 : 10);
  return { value: Math.round(v * k) / k, fixed: v !== raw };
}

// ---------------------------------------------------------------- 写真1枚ぶんの設定（コピー・貼りつけ）
export const PHOTO_FORMAT = 'fudooka-vr-streetview-photo';
export const PHOTO_VERSION = 1;
/** 写真1枚ぶんの設定（JSON にできる形）。index は 1 から数えた番号。1枚目は view のかわりに initialView。無いものは null。見つからなければ null */
export function photoSettings(doc, assetId) {
  const t = doc.tour, i = (t.photos || []).findIndex((p) => p.assetId === assetId);
  if (i < 0) return null;
  const p = t.photos[i];
  const out = { format: PHOTO_FORMAT, version: PHOTO_VERSION, index: i + 1, assetId, name: p.name || '', pos: posOf(p) };
  if (i === 0) out.initialView = isView(t.initialView) ? clone(t.initialView) : null;
  else out.view = isView(p.view) ? clone(p.view) : null;
  out.north = northNum(p);
  out.links = (t.links || []).filter((l) => isObj(l) && l.from === assetId).map(clone);
  return out;
}

/**
 * 写真1枚ぶんの設定（photoSettings の形）を、同じ assetId の写真に書く。他の写真は変えない。
 * 書いていない欄は、いまのまま。null と書いた欄は「無し」にする。
 * 戻り値：{ ok: true, index, notes: [..] } か { ok: false, message }（直す前に全部確かめるので、失敗したときは何も変わらない）
 */
export function applyPhotoSettings(doc, input) {
  let o = input;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch (_) { return { ok: false, message: '文字が JSON として読みとれません。コピーした文字が途中で切れていないか、確かめてね。' }; }
  }
  const bad = (message) => ({ ok: false, message });
  if (!isObj(o)) return bad('JSON の形が違います。{ から } までの1つのかたまりを貼りつけてね。');
  if (o.format === SV_FORMAT) return bad('これは「全部のデータ」です。写真1枚ぶんではありません。はじめの画面の「続きから（ファイルを選ぶ）」で開いてね。');
  if (o.format !== PHOTO_FORMAT) return bad(`写真1枚ぶんの設定ではありません（format が「${PHOTO_FORMAT}」ではありません）。「この写真の設定をコピー」で出した文字を貼りつけてね。`);
  if (typeof o.version === 'number' && o.version > PHOTO_VERSION) return bad('新しい版で作られた設定です。このツールでは読みこめません。');
  if (typeof o.assetId !== 'string' || !o.assetId) return bad('assetId（どの写真の設定か）が書かれていません。');
  const t = doc.tour, photos = t.photos || [];
  const i = photos.findIndex((p) => p.assetId === o.assetId);
  if (i < 0) return bad(`いま開いているデータに、assetId「${o.assetId}」の写真がありません。この写真を入れてから、もう一度貼りつけてね。`);
  const ph = photos[i];
  // yaw：-360〜360 の値は、そのまま使う（コピーしたものを貼って、数が書きかわらないように。向きは同じ）。それより外は -180〜180 に直す
  const yawKeep = (y) => (y >= -360 && y <= 360 ? Math.round(y * 10) / 10 : wrapYaw(y));
  const nums = (label, v, kinds) => {   // { yaw, pitch, fov } を直して返す。形が悪ければ文字（エラー）
    if (!isObj(v) || !isView(v)) return `${label} は { "yaw": 数, "pitch": 数, "fov": 数 } の形で書いてね。`;
    const r = { yaw: yawKeep(v.yaw), pitch: fixNum('pitch', v.pitch).value };
    if (kinds === 'view') r.fov = v.fov == null ? 75 : (fixNum('fov', v.fov) || { value: 75 }).value;
    else if (typeof v.how === 'string') r.how = v.how;
    return r;
  };
  const notes = [];
  const plan = {};   // 書くものをためておいて、全部確かめたあとで書く
  if ('name' in o) { if (typeof o.name !== 'string') return bad('name は文字で書いてね。'); plan.name = o.name.trim().slice(0, NAME_MAX); }
  if ('pos' in o) {
    if (o.pos === null) plan.pos = null;
    else if (isObj(o.pos) && typeof o.pos.x === 'number' && typeof o.pos.y === 'number' && isFinite(o.pos.x + o.pos.y)) plan.pos = { x: fixNum('pos', o.pos.x).value, y: fixNum('pos', o.pos.y).value };
    else return bad('pos は { "x": 0〜1の数, "y": 0〜1の数 } の形で書いてね。');
  }
  const viewKey = i === 0 ? 'initialView' : 'view';
  const given = viewKey in o ? viewKey : (('initialView' in o) ? 'initialView' : ('view' in o ? 'view' : null));
  if (given) {
    if (o[given] === null) plan.view = null;
    else { const r = nums(given, o[given], 'view'); if (typeof r === 'string') return bad(r); plan.view = r; }
    if (given !== viewKey) notes.push(`${given} を ${viewKey} として読みこみました`);
  }
  if ('north' in o) {
    if (o.north === null) plan.north = null;
    else if (typeof o.north === 'number' && isFinite(o.north)) plan.north = wrapYaw(o.north);
    else return bad('north は数（または null）で書いてね。');
  }
  if ('links' in o) {
    if (!Array.isArray(o.links)) return bad('links は、矢印の並び（[ ... ]）で書いてね。');
    const ids = new Set(photos.map((p) => p.assetId));
    const seen = new Set();
    plan.links = [];
    for (const [k, l] of o.links.entries()) {
      if (!isObj(l) || typeof l.to !== 'string' || typeof l.yaw !== 'number' || typeof l.pitch !== 'number' || !isFinite(l.yaw + l.pitch)) return bad(`links の ${k + 1} つ目に、to・yaw・pitch がそろっていません。`);
      if (l.from != null && l.from !== o.assetId) return bad(`links の ${k + 1} つ目の from が、assetId と違います。この写真から出る矢印だけを書いてね。`);
      if (!ids.has(l.to)) { notes.push(`行き先「${l.to}」の写真が無いので、その矢印は読みこみませんでした`); continue; }
      if (l.to === o.assetId || seen.has(l.to)) { notes.push(`行き先「${l.to}」が重なっているので、その矢印は読みこみませんでした`); continue; }
      seen.add(l.to);
      const c = clone(l);
      c.from = o.assetId; c.yaw = yawKeep(l.yaw); c.pitch = fixNum('pitch', l.pitch).value;
      if ('arrive' in l) {
        if (l.arrive === null) delete c.arrive;
        else { const r = nums(`links の ${k + 1} つ目の arrive`, l.arrive, 'arrive'); if (typeof r === 'string') return bad(r); c.arrive = { ...clone(l.arrive), ...r }; }
      }
      plan.links.push(c);
    }
  }
  // ---- ここまで失敗が無ければ、書く
  if ('name' in plan) ph.name = plan.name;
  if ('pos' in plan) { if (plan.pos) ph.pos = plan.pos; else delete ph.pos; }
  if ('view' in plan) {
    if (i === 0) { if (plan.view) t.initialView = plan.view; else t.initialView = clone(DEFAULT_VIEW); delete ph.view; }
    else if (plan.view) ph.view = plan.view; else delete ph.view;
  }
  if ('north' in plan) { if (plan.north != null) ph.north = plan.north; else delete ph.north; }
  if ('links' in plan) {
    const all = t.links;
    // 前の矢印があった場所に、同じ行き先の新しい矢印を入れる（並びは変えない）。新しい行き先の矢印は、この写真の最後の矢印のあとへ
    const own = (l) => isObj(l) && l.from === o.assetId;
    const byTo = new Map(plan.links.map((l) => [l.to, l]));
    const used = new Set();
    const out = [];
    let last = -1;
    for (const l of all) {
      if (!own(l)) { out.push(l); continue; }
      const nl = byTo.get(l.to);
      if (nl && !used.has(l.to)) { used.add(l.to); out.push(nl); last = out.length - 1; }   // 同じ行き先がもう一度あれば捨てる
    }
    out.splice(last >= 0 ? last + 1 : out.length, 0, ...plan.links.filter((l) => !used.has(l.to)));
    all.splice(0, all.length, ...out);
    refreshForwardArrives(t);
  }
  return { ok: true, index: i + 1, notes };
}

// ---------------------------------------------------------------- 写真の並び
/** 写真を from 番目から to 番目へ動かす（0 始まり）。動かしたら true。1枚目が変わるときは、最初の向きもいっしょに入れかえる */
export function movePhoto(tour, from, to) {
  const a = tour.photos;
  if (from === to || from < 0 || to < 0 || from >= a.length || to >= a.length) return false;
  const oldFirst = a[0];
  const [p] = a.splice(from, 1);
  a.splice(to, 0, p);
  swapStart(tour, oldFirst, a[0]);
  relabelAuto(tour);
  return true;
}

/** 写真をはずす。その写真につながる矢印も消す。{ photo, index, removedLinks } を返す（無ければ null） */
export function removePhoto(d, assetId) {
  const t = d.tour;
  const index = t.photos.findIndex((p) => p.assetId === assetId);
  if (index < 0) return null;
  const oldFirst = t.photos[0];
  const [photo] = t.photos.splice(index, 1);
  swapStart(t, oldFirst, t.photos[0]);
  const before = t.links.length;
  const keep = t.links.filter((l) => !(isObj(l) && (l.from === assetId || l.to === assetId)));
  t.links.splice(0, t.links.length, ...keep);   // 配列そのものは入れかえない（画面の表示と同じ配列を使っているため）
  relabelAuto(t);
  return { photo, index, removedLinks: before - t.links.length };
}

/**
 * 写真の差しかえ（撮りなおし）：photo.assetId と、その写真に出入りする矢印の from/to を新しい id に書きかえる。
 * 名前・矢印・最初の向きは残る。向きがずれるので、つながる矢印に recheck: true の印を付ける。
 * 新しい id がもう使われている・古い id が無いときは null。{ links: 書きかえた矢印の数 } を返す
 */
export function replacePhoto(d, oldId, newId) {
  const t = d.tour;
  const p = t.photos.find((x) => x.assetId === oldId);
  if (!p || oldId === newId || t.photos.some((x) => x.assetId === newId)) return null;
  p.assetId = newId;
  let n = 0;
  for (const l of t.links) {
    if (!isObj(l)) continue;
    let hit = false;
    if (l.from === oldId) { l.from = newId; hit = true; }
    if (l.to === oldId) { l.to = newId; hit = true; }
    if (hit) { l.recheck = true; n++; }
  }
  return { links: n };
}

/**
 * ④の点検：使える写真（usable：assetId の配列、並び順）について、問題のある所を集める。
 * deadEnd＝矢印が出ていない／isolated＝1枚目から矢印をたどっても行けない／oneWay＝帰りの矢印が無い矢印／
 * noName＝名前が無い／keepArrive＝着いたときの向きが「そのまま」の矢印／person＝人が写っている／recheck＝差しかえて向きの確認が要る矢印
 */
export function inspectTour(tour, usable) {
  const ids = usable || (tour.photos || []).map((p) => p.assetId);
  const links = (tour.links || []).filter((l) => linkValid(l) && ids.includes(l.from) && ids.includes(l.to) && l.from !== l.to);
  const out = { deadEnd: [], isolated: [], oneWay: [], noName: [], keepArrive: [], person: [], recheck: [], unplaced: [] };
  if (planOf(tour)) out.unplaced = ids.filter((id) => !posOf((tour.photos || []).find((x) => x.assetId === id)));   // 地図（平面図）があるときだけ数える
  if (ids.length >= 2) {
    out.deadEnd = ids.filter((id) => !links.some((l) => l.from === id));
    const seen = new Set([ids[0]]);
    const q = [ids[0]];
    while (q.length) { const c = q.shift(); for (const l of links) if (l.from === c && !seen.has(l.to)) { seen.add(l.to); q.push(l.to); } }
    out.isolated = ids.filter((id) => !seen.has(id));
  }
  out.oneWay = links.filter((l) => !links.some((m) => m.from === l.to && m.to === l.from));
  out.noName = ids.filter((id) => { const p = tour.photos.find((x) => x.assetId === id); return !p || !String(p.name || '').trim(); });
  out.keepArrive = links.filter((l) => !arriveOf(l));
  out.person = ids.filter((id) => { const p = tour.photos.find((x) => x.assetId === id); return !!(p && isObj(p.flags) && p.flags.person === true); });
  out.recheck = links.filter((l) => l.recheck === true);
  return out;
}

// ---------------------------------------------------------------- 地図ツールとの行き来
const TOUR_KNOWN = new Set(['photos', 'links', 'initialView']);

/** 地図ツールの連続写真の assetId の並び（spottypes.js の seriesIds と同じ決まり：先頭は pano.assetId） */
export function seriesIdsOf(spot) {
  const p = spot.pano || {};
  const head = p.assetId || null;
  const rest = Array.isArray(p.series) ? p.series.filter((x) => typeof x === 'string') : [];
  if (!rest.length) return head ? [head] : [];
  if (!head) return rest;
  return rest[0] === head ? rest : [head, ...rest.slice(1)];
}

/** ストリートビュー → 地図のスポット。{ spot, assets } */
export function toMapSpot(sv, { id = 's1', x, y } = {}) {
  const t = sv.tour;
  // x・y を指定しないときは、1枚目の写真の地図の位置（pos）。無ければ地図の真ん中
  const first = posOf((t.photos || [])[0]);
  if (typeof x !== 'number') x = first ? first.x : 0.5;
  if (typeof y !== 'number') y = first ? first.y : 0.5;
  const ids = t.photos.map((p) => p.assetId);
  const names = {};
  const photoExtra = {};
  for (const p of t.photos) {
    if (p.name) names[p.assetId] = p.name;
    const { assetId, name, ...extra } = p;
    if (Object.keys(extra).length) photoExtra[assetId] = clone(extra);
  }
  const pano = { assetId: ids[0] || null, series: ids, links: clone(t.links || []), initialView: clone(t.initialView || { yaw: 0, pitch: 0, fov: 75 }) };
  if (Object.keys(names).length) pano.names = names;
  const unknown = {};
  for (const [k, v] of Object.entries(t)) if (!TOUR_KNOWN.has(k)) unknown[k] = clone(v);
  if (Object.keys(photoExtra).length) unknown.__photoExtra = photoExtra;
  if (Object.keys(unknown).length) pano.sv = unknown;
  const assets = {};
  for (const aid of ids) if (sv.assets && sv.assets[aid]) assets[aid] = sv.assets[aid];
  const pl = planOf(t);   // 平面図の画像も運ぶ（tour.plan は pano.sv に入って運ばれる）
  if (pl && sv.assets && sv.assets[pl.assetId]) assets[pl.assetId] = sv.assets[pl.assetId];
  return { spot: { id, type: 'pano360', label: sv.title || '', x, y, note: '', pano }, assets };
}

/** 地図のスポット → ストリートビュー */
export function fromMapSpot(spot, assets) {
  const p = spot.pano || {};
  const ids = seriesIdsOf(spot);
  const unknown = isObj(p.sv) ? clone(p.sv) : {};
  const photoExtra = isObj(unknown.__photoExtra) ? unknown.__photoExtra : {};
  delete unknown.__photoExtra;
  const photos = ids.map((assetId) => ({ assetId, name: (p.names && p.names[assetId]) || '', ...(photoExtra[assetId] || {}) }));
  const out = {
    format: SV_FORMAT, version: SV_VERSION, title: spot.label || '', author: '',
    createdAt: nowIso(), updatedAt: nowIso(),
    tour: {
      photos, links: Array.isArray(p.links) ? clone(p.links) : [],
      initialView: isObj(p.initialView) ? clone(p.initialView) : { yaw: 0, pitch: 0, fov: 75 },
      ...unknown,
    },
    assets: {},
  };
  for (const id of ids) if (assets && assets[id]) out.assets[id] = assets[id];
  const pl = planOf(out.tour);
  if (pl && assets && assets[pl.assetId]) out.assets[pl.assetId] = assets[pl.assetId];
  return out;
}
