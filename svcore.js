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

/** 矢印を links に入れる（今の svPut）。同じ from→to が既にあれば、重ねずに向きだけ置きかえる（名前は残す）。入れた矢印を返す */
export function putLink(links, link) {
  const k = links.findIndex((l) => isObj(l) && l.from === link.from && l.to === link.to);
  if (k >= 0) {
    const old = links[k];
    const keepLabel = typeof old.label === 'string' && old.label;
    links[k] = { ...old, ...link, label: keepLabel ? old.label : link.label };
    if (keepLabel) { if (old.labelAuto === undefined) delete links[k].labelAuto; else links[k].labelAuto = old.labelAuto; }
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
  };
  links.push(back);
  return back;
}

// ---------------------------------------------------------------- 写真の並び
/** 写真を from 番目から to 番目へ動かす（0 始まり）。動かしたら true */
export function movePhoto(tour, from, to) {
  const a = tour.photos;
  if (from === to || from < 0 || to < 0 || from >= a.length || to >= a.length) return false;
  const [p] = a.splice(from, 1);
  a.splice(to, 0, p);
  relabelAuto(tour);
  return true;
}

/** 写真をはずす。その写真につながる矢印も消す。{ photo, index, removedLinks } を返す（無ければ null） */
export function removePhoto(d, assetId) {
  const t = d.tour;
  const index = t.photos.findIndex((p) => p.assetId === assetId);
  if (index < 0) return null;
  const [photo] = t.photos.splice(index, 1);
  const before = t.links.length;
  const keep = t.links.filter((l) => !(isObj(l) && (l.from === assetId || l.to === assetId)));
  t.links.splice(0, t.links.length, ...keep);   // 配列そのものは入れかえない（画面の表示と同じ配列を使っているため）
  relabelAuto(t);
  return { photo, index, removedLinks: before - t.links.length };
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
export function toMapSpot(sv, { id = 's1', x = 0.5, y = 0.5 } = {}) {
  const t = sv.tour;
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
  return out;
}
