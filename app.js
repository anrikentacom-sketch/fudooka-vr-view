// app.js：状態管理・3つの画面（スタート／つくる／見る）・保存と読み込み。
import { MapView } from './map.js';
import { SPOT_TYPES, typeDef, el } from './spottypes.js';
import { importImageFile } from './imageimport.js';
import { copyLinkFlow, countImported, readHashParam, unpackParam } from './sharelink.js';

const $ = (s, r = document) => r.querySelector(s);
const FORMAT = 'fudooka-vr-map';
const VERSION = 1;

// 「見本から選ぶ」に出す画像（先生が samples/ に置いたもの）。増やすときはここに足す。
const SAMPLES = {
  floor: [
    { src: 'samples/floor-campus.jpg', name: '校舎の鳥瞰イラスト', width: 1630, height: 742 },
    { src: 'samples/plans/school-top.png', name: '校舎の略図（3Dを真上から）', width: 1680, height: 1880 },
  ],
  // group は見出し。同じ group が続く間は1つの見出しの下にならぶ。場所（棟・階）は、本人が確かめたことだけ書く。
  pano: [
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-068.jpg', name: '情報学習室の中（写真068）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-071.jpg', name: 'パソコンがたくさんある広い部屋（写真071）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-073.jpg', name: '情報学習室の中（写真073）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-076.jpg', name: '情報学習室の中（写真076）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-077.jpg', name: 'パソコンの部屋（窓の前の柱）（写真077）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-080.jpg', name: '情報学習室の中（写真080）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-089.jpg', name: '赤いベンチがある廊下（写真089）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-091.jpg', name: '窓の外に校舎が見える廊下（写真091）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-092.jpg', name: '緑の黒板がある廊下（写真092）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-093.jpg', name: '廊下の奥に窓がある所（写真093）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-094.jpg', name: '扉が並ぶ廊下（写真094）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-095.jpg', name: '教室前の廊下（写真095）', width: 2048, height: 1024 },
    { group: '3階の渡り廊下', src: 'samples/pano/pano-083.jpg', name: '3階の渡り廊下（写真083）', width: 2048, height: 1024 },
    { group: '3階の渡り廊下', src: 'samples/pano/pano-086.jpg', name: '3階の渡り廊下（写真086）', width: 2048, height: 1024 },
  ],
  photo: [],
};
const PICK_TEXT = {
  floor: { title: '平面図（地図）を選ぶ', note: '卒業生の平面図や、先生が用意した図、この iPad の画像も選べます。紙の図は真上からまっすぐ撮る。PDF はスクリーンショットにしてね。' },
  pano: { title: '360度写真を選ぶ', note: '魚眼2枚（Insta360 の .insp を JPEG にしたもの）も、そのまま選べます。自動で360度写真に変換します。' },
  photo: { title: '写真を選ぶ', note: '見本から選ぶか、この端末の画像ファイルを選べます。' },
};

let doc = null;
let selectedId = null;
let movingId = null;   // 「場所を動かす」を押したスポット。次に地図をタップした場所へ動く
let placing = false;
let current = 'start';       // 'start' | 'edit' | 'view'
let viewFrom = 'start';

// ============================================================
// データ（JSON version 1）
// ============================================================
const nowIso = () => new Date().toISOString();
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

function newDoc() {
  return {
    format: FORMAT, version: VERSION, title: '', author: '',
    createdAt: nowIso(), updatedAt: nowIso(),
    floors: [{ id: 'f1', name: '1階', imageAssetId: null, spots: [] }],
    assets: {},
  };
}

/** 古い版 → 新しい版への変換。version を上げたらここに足す（例：if (d.version < 2) {...; d.version = 2;}） */
function migrate(d) {
  // 今は version 1 だけなので、変換は無い
  return d;
}

/** 欠けている欄を補う（知らない欄は触らず残す） */
function normalize(d) {
  if (!Array.isArray(d.floors) || d.floors.length === 0) d.floors = [{ id: 'f1', name: '1階', imageAssetId: null, spots: [] }];
  for (const f of d.floors) if (!Array.isArray(f.spots)) f.spots = [];
  if (!d.assets || typeof d.assets !== 'object') d.assets = {};
  if (typeof d.title !== 'string') d.title = '';
  return d;
}

async function acceptDoc(d) {
  if (!d || d.format !== FORMAT) throw new Error('このファイルは「つなぐマップ360」のデータではありません。');
  if (typeof d.version !== 'number') throw new Error('データの版が分かりません。');
  if (d.version > VERSION) {
    const ok = await askChoice('新しい版で作られたファイルです',
      'このツールより新しい版のデータです。分かる所だけ読みこみます。分からない部分は消さずに残します。',
      [{ label: '分かる所だけ読みこむ', value: true }, { label: 'やめる', value: null }]);
    if (!ok) return null;
  }
  return normalize(migrate(d));
}

const floor = () => doc.floors[0];
const findSpot = (id) => floor().spots.find((s) => s.id === id);

function assetUrl(id) {
  const a = id && doc && doc.assets[id];
  return a ? (a.data || a.src || null) : null;
}

function addSampleAsset(sample) {
  for (const [id, a] of Object.entries(doc.assets)) if (a.src === sample.src) return id;
  const id = uid('a-');
  doc.assets[id] = { kind: 'image', mime: /\.png$/i.test(sample.src) ? 'image/png' : 'image/jpeg', name: sample.src.split('/').pop(), width: sample.width, height: sample.height, src: sample.src };
  return id;
}
function addAsset(asset) { const id = uid('a-'); doc.assets[id] = asset; return id; }

/** どこからも使われていない写真を消す（知らない種類の欄も、"id" という文字列で探すので巻きぞえにならない） */
function pruneAssets(d) {
  const { assets, ...rest } = d;
  const refs = JSON.stringify(rest);
  for (const id of Object.keys(assets)) if (!refs.includes(JSON.stringify(id))) delete assets[id];
}

// ============================================================
// 自動保存（IndexedDB）：変更のたびに、この iPad の中へ自動で保存する
// ============================================================
const AUTOSAVE = false;                 // 体験用ページは make_view.py が false にする（つくる機能が無いため）
const SAVE_WAIT = 300;                 // 変更してから保存するまでの待ち（ミリ秒）
const BIG_BYTES = 200 * 1024 * 1024;   // 取り込んだ写真の合計がこれを超えたら、小さく注意を出す

let dbPromise = null;
function idb() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const r = indexedDB.open('tsunagu-map360', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbPromise = null; }; res(r.result); };
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('blocked'));
    }).catch((e) => { dbPromise = null; throw e; });
  }
  return dbPromise;
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
/** 複数の値を1つの取引でいっしょに書く（途中まで書けた、を防ぐ） */
async function idbPutAll(pairs) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction('kv', 'readwrite');
    for (const [k, v] of pairs) t.objectStore('kv').put(v, k);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('abort'));
  });
}

const clock = () => new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
const stamp = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.getMonth() + 1}月${d.getDate()}日 ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
};
const hasContent = (d) => !!(d.title || (d.floors || []).some((f) => f.imageAssetId || (f.spots && f.spots.length)));
const metaOf = (d) => ({ title: d.title || '', at: d.updatedAt || '', content: hasContent(d) });
/** 取り込んだ写真（data）の文字数の合計。だいたいのバイト数として使う */
function importedBytes(d) {
  let n = 0;
  for (const a of Object.values(d.assets || {})) if (a && typeof a.data === 'string') n += a.data.length;
  return n;
}

// 画面の下の帯の表示
let saveState = { kind: 'idle', at: '', big: 0 };
function renderSaveStatus() {
  const box = $('#save-status');
  if (!box) return;
  box.classList.toggle('error', saveState.kind === 'error');
  const text = {
    idle: '変更すると、自動で保存されます（この iPad の中）',
    pending: '変更しました。保存しています…',
    ok: `保存しました ${saveState.at}（この iPad の中）`,
    error: '保存できませんでした。「ファイルにも残す」でファイルに残してください',
  }[saveState.kind];
  box.replaceChildren(text);
  if (saveState.kind === 'ok' && saveState.big > BIG_BYTES) {
    box.append(el('small', { class: 'save-warn' },
      `　写真が多くて重くなっています（約 ${Math.round(saveState.big / 1048576)} MB）。「ファイルにも残す」で保存して、使わない写真は減らしてね。`));
  }
}
function setSaveState(kind, extra = {}) { saveState = { ...saveState, kind, ...extra }; renderSaveStatus(); }

let saveTimer = null;
let saveChain = Promise.resolve(true);
function scheduleSave() {
  if (!AUTOSAVE || !doc) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_WAIT);
  setSaveState('pending');
}
/** 待っている保存を、いますぐ実行する。保存できたら true */
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!AUTOSAVE || !doc) return Promise.resolve(true);
  saveChain = saveChain.then(doSave, doSave);   // 順番に1つずつ
  return saveChain;
}
async function doSave() {
  const d = doc;
  if (!d) return true;
  try {
    pruneAssets(d);
    d.updatedAt = nowIso();
    const big = importedBytes(d);
    await idbPutAll([['current', d], ['meta', metaOf(d)]]);   // 取り込んだ写真も入れて、まるごと保存
    setSaveState('ok', { at: clock(), big });
    return true;
  } catch (e) {
    setSaveState('error');
    return false;
  }
}
// ページを閉じる・隠すときは、待っている保存をすぐ実行する
const flushSave = () => { if (saveTimer) saveNow(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);

/** 自動保存の「だいたいの中身」（題名・時刻・中身があるか）。無ければ null。写真ごと読まないよう meta を使う */
async function getLocalMeta() {
  if (!AUTOSAVE) return null;
  try {
    let m = await idbGet('meta');
    if (!m) { const d = await idbGet('current'); if (d && d.format === FORMAT) m = metaOf(d); }
    return m || null;
  } catch (_) { return null; }   // IndexedDB が使えないときは「無い」として扱う
}

/**
 * 自動保存のデータが消えてしまう操作の前に確かめる。続けてよければ true。
 * 中身のある自動保存があるときだけ聞く。「ファイルに残してから」を選ぶと、先にファイルを出す。
 */
async function okToReplaceAutosave(verb) {
  const m = await getLocalMeta();
  if (!m || !m.content) return true;
  const when = stamp(m.at);
  const pick = await askChoice('いまの自動保存のデータは消えます',
    `この iPad には、「${m.title || '無題'}」${when ? `（${when}に保存）` : ''}が自動で保存されています。${verb}と、そのデータは消えてしまいます。`,
    [
      { label: `いまのデータをファイルに残してから、${verb}`, value: 'export' },
      { label: `いまのデータを消して、${verb}`, value: 'replace' },
      { label: 'やめる（いまのデータはそのまま）', value: null },
    ]);
  if (!pick) return false;
  if (pick === 'export') {
    try {
      const d = await idbGet('current');
      if (!d) return true;
      downloadDoc(d);
    } catch (_) {
      guide('ファイルに残せませんでした', 'いまのデータは消さずに残しています。もう一度ためしてね。');
      return false;
    }
  }
  return true;
}

// ============================================================
// 書き出し・読み込み
// ============================================================
function safeName(s) { return (s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40); }

/** JSON ファイルをダウンロードする（常に「まるごと」。取り込んだ写真も入る。見本の写真は src の参照のまま） */
function downloadDoc(d) {
  const out = { ...d, updatedAt: nowIso() };
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const t = new Date();
  const ymd = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`;
  const name = `学校案内_${safeName(d.author || d.title) || '無題'}_${ymd}.json`;
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  toast(`保存しました。「ファイル」アプリの「ダウンロード」に「${name}」が入っています。`, 7000);
}

function saveFlow() {
  if (!doc) return;
  pruneAssets(doc);
  downloadDoc(doc);
  const n = $('#jx-dl-note'); if (n) n.hidden = false;   // ダウンロードできたかは分からないので、案内を常に出す
}

// ---- JSON をコピーする／文字で見る（ダウンロードが止められる場所用） ----
/** 軽い版：配置だけ（見本の src 参照は残し、取り込み写真の data は外す）。重い版：まるごと */
function jsonText(heavy, compact = false) {
  const out = { ...doc, updatedAt: nowIso(), assets: { ...doc.assets } };
  pruneAssets(out);
  if (!heavy) {
    for (const [id, a] of Object.entries(out.assets)) {
      if (a && typeof a === 'object' && 'data' in a) { const { data, ...rest } = a; out.assets[id] = rest; }
    }
  }
  return JSON.stringify(out, null, compact ? 0 : 1);
}

// ---- リンクをコピー（作品を URL の # 以下に入れて持ち帰る。取り込み写真は入らない） ----
function copyLink() {
  if (!doc) return;
  const probe = { ...doc, assets: { ...doc.assets } };
  pruneAssets(probe);
  return copyLinkFlow({
    makeText: () => jsonText(false, true),
    imported: countImported(probe.assets),
    askChoice, notify: (t) => toast(t, 5000),
  }).catch(() => { guide('リンクをつくれませんでした', 'もう一度ためしてね。だめなときは「ファイルにも残す」を使ってね。'); });
}

// ---- 見本の外のファイル（AR の USDZ など）が、サイトに置いてあるか確かめる。無ければそのスポットは灰色（エラーにしない） ----
const missingFiles = new Set();
async function probeFiles() {
  if (!doc || !/^https?:$/.test(location.protocol)) return;
  const srcs = new Set();
  for (const f of doc.floors) for (const s of f.spots) {
    if (s && s.type === 'usdz' && s.usdz && typeof s.usdz.src === 'string' && s.usdz.src && !/^(https?:|data:|blob:)/i.test(s.usdz.src)) srcs.add(s.usdz.src);
  }
  const d = doc;
  await Promise.all([...srcs].map(async (src) => {
    let ok = false;
    try { const r = await fetch(src, { method: 'HEAD', cache: 'no-cache' }); ok = r.ok; } catch (_) { ok = false; }
    if (ok) missingFiles.delete(src); else missingFiles.add(src);
  }));
  if (doc !== d) return;
  if (current === 'view') mapView.setSpots(floor().spots, null, isReady, isKnown);
  else if (current === 'edit') renderEdit(false);
}
function jxShowText() {
  const heavy = $('#jx-heavy').checked;
  const s = jsonText(heavy);
  $('#jx-text').value = s;
  $('#jx-size small').textContent = `${heavy ? '写真も入れた版' : '写真は入れない版（配置だけ）'}：約 ${s.length >= 1048576 ? (s.length / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(s.length / 1024)) + ' KB'}`;
  $('#jx-view').hidden = false;
  $('#jx-show').setAttribute('aria-expanded', 'true');
}
function jxSelectAll() { const ta = $('#jx-text'); ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); }
function jxMsg(t) { const m = $('#jx-msg'); m.textContent = t; m.hidden = !t; }
async function jxCopy() {
  if (!doc) return;
  const s = jsonText($('#jx-heavy').checked);
  try {
    await navigator.clipboard.writeText(s);
    jxMsg('コピーしました。メモや Box、チャットに貼って渡してね');
  } catch (_) {
    jxShowText(); jxSelectAll();
    jxMsg('コピーできませんでした。下の文字を長押ししてコピーしてね');
  }
}
function wireJx() {
  $('#jx-copy').onclick = jxCopy;
  $('#jx-show').onclick = () => {
    if (!$('#jx-view').hidden) { $('#jx-view').hidden = true; $('#jx-show').setAttribute('aria-expanded', 'false'); return; }
    jxShowText(); jxSelectAll();
  };
  $('#jx-heavy').onchange = () => { jxShowText(); jxSelectAll(); };
  $('#jx-text').addEventListener('click', jxSelectAll);
}

async function openJsonFile(file) {
  const msg = $('#start-msg');
  try {
    const d = await acceptDoc(JSON.parse(await file.text()));
    if (!d) return;
    if (!(await okToReplaceAutosave('このファイルを開く'))) return;   // 開くと自動保存がこの内容に置きかわる
    doc = d; selectedId = null; placing = false;
    startEdit();
    scheduleSave();
  } catch (e) {
    msg.textContent = e instanceof SyntaxError ? 'ファイルの中身が読みとれませんでした。保存したファイルを選んでね。' : e.message;
  }
}

// ============================================================
// 小さな部品：お知らせ・質問・写真の選択
// ============================================================
let toastTimer = null;
function toast(text, ms = 3500) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/** 選んだ choices[].value を返す（外側を押して閉じたら null） */
function askChoice(title, msg, choices) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-ask');
    $('#ask-title').textContent = title;
    $('#ask-msg').textContent = msg;
    const box = $('#ask-buttons');
    box.replaceChildren();
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    choices.forEach((c, i) => box.append(el('button', {
      class: 'btn' + (i === 0 && c.value ? ' primary' : ''), type: 'button', onclick: () => finish(c.value),
    }, c.label)));
    dlg.oncancel = () => finish(null);
    dlg.showModal();
  });
}
const guide = (title, msg) => askChoice(title, msg, [{ label: 'とじる', value: true }]);

function chooseImage(kind) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-pick');
    const text = PICK_TEXT[kind];
    $('#pick-title').textContent = text.title;
    $('#pick-note').textContent = text.note;
    const status = $('#pick-status');
    status.textContent = '';
    const list = $('#pick-list');
    list.replaceChildren();
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };

    const samples = SAMPLES[kind] || [];
    if (samples.length === 0) list.append(el('p', { class: 'hint' }, 'このしゅるいの見本はありません。ファイルから選んでね。'));
    let lastGroup = null;
    for (const s of samples) {
      if (s.group && s.group !== lastGroup) { list.append(el('h4', { class: 'pick-group' }, s.group)); lastGroup = s.group; }
      list.append(el('button', { class: 'btn pick-item', type: 'button', onclick: () => finish(addSampleAsset(s)) },
        el('img', { src: s.src, alt: '' }), el('span', {}, `見本：${s.name}`)));
    }
    const input = $('#file-img');
    $('#pick-file').onclick = () => { input.value = ''; input.click(); };
    input.onchange = async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      try {
        const { asset, warning } = await importImageFile(f, kind, { ask: askChoice, onStatus: (m) => { status.textContent = m; } });
        const id = addAsset(asset);
        finish(id);
        if (warning) toast(warning, 6000);
      } catch (e) {
        status.textContent = e.message || '読みこみに失敗しました。';
      }
    };
    $('#pick-cancel').onclick = () => finish(null);
    dlg.oncancel = () => finish(null);
    dlg.showModal();
  });
}

// ============================================================
// 360度ビュー（全画面）
// ============================================================
let viewer = null;
let viewerBusy = false;

async function getViewer() {
  if (viewer) return viewer;
  // three.js を使うのは360度ビューだけ。lib/ に無い場合も、地図の編集は動くようにここで読みこむ
  const { PanoViewer } = await import('./viewer.js');
  viewer = new PanoViewer($('#pano-host'), { onTap: () => { if ($('#overlay-pano').classList.contains('goggle')) $('#overlay-pano').classList.toggle('ui-hidden'); } });
  return viewer;
}

function setPanoMsg(text, ms) {
  const m = $('#pano-msg');
  m.textContent = text; m.hidden = !text;
  if (text && ms) setTimeout(() => { if (m.textContent === text) m.hidden = true; }, ms);
}
function setGyroButton(on) {
  const b = $('#pano-gyro');
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? '傾きをやめる（指で見る）' : '傾きで見る';
}
function setGoggleButton(on) {
  const b = $('#pano-goggle');
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? 'ゴーグルをやめる' : 'ゴーグルで見る';
}
function gyroResultMessage(r) {
  if (r === 'denied') return '傾きが許可されませんでした。Safari を閉じて開きなおすと、もう一度たずねられることがあります。ドラッグでも見回せます。';
  if (r === 'noevents') return 'この端末では傾きが読みとれませんでした（https のページでないと使えないことがあります）。ドラッグで見回せます。';
  if (r === 'unsupported') return 'この端末は傾きに対応していません。ドラッグで見回せます。';
  return '';
}

// ゴーグル表示は、URL に ?goggle=1 が付いたときだけ使える（授業ではふだん出さない）
const GOGGLE_ON = new URLSearchParams(location.search).get('goggle') === '1';

/** 連続写真の「2 / 9」とボタンの表示（2枚以上のときだけ出す） */
function updateSeriesUi(i, n) {
  $('#pano-series').hidden = n < 2;
  $('#overlay-pano').classList.toggle('has-series', n >= 2);
  $('#pano-count').textContent = `${i + 1} / ${n}`;
  $('#pano-prev').disabled = i <= 0;
  $('#pano-next').disabled = i >= n - 1;
}

async function openPano({ url, urls, ids, links, title, note, view, onSetView }) {
  const list = (urls && urls.length) ? urls : [url];
  const ov = $('#overlay-pano');
  ov.hidden = false;
  ov.classList.remove('goggle', 'ui-hidden', 'has-series', 'immersive');
  updateSeriesUi(0, list.length);
  $('#pano-loading').hidden = true;
  setGyroButton(false); setGoggleButton(false);
  $('#pano-name').textContent = title || '';
  { const a = $('#pano-sv-sample'); if (a) a.hidden = !(svLinkOnce && !onSetView); svLinkOnce = false; }
  $('#pano-setview').hidden = !onSetView;
  $('#pano-setview').onclick = () => {
    onSetView(viewer.getView());
    closePano();
    toast('この向きで始まるようにしました。');
  };
  setPanoMsg(onSetView ? '見たい向きにして、「この向きで始める」を押してね。' : (note || ''), 6000);
  try {
    const v = await getViewer();
    await v.open(list, view, {
      ids: ids || [], links: links || [],   // 写真の中の矢印（pano.links）。タップで to の写真へ進む
      onIndex: updateSeriesUi,
      onLoading: (on) => { $('#pano-loading').hidden = !on; },
      onError: () => setPanoMsg('写真を読みこめませんでした。もう一度、矢印をタップしてみてね。', 4000),
    });
  } catch (e) {
    closePano();
    const missing = /Failed to fetch|dynamically imported|Importing a module|module/i.test(String(e && e.message));
    guide('360度ビューを開けませんでした',
      missing ? 'lib/three.module.min.js が見つかりません。先生に知らせてね。' : (e.message || '写真を読みこめませんでした。'));
  }
}

function closePano() {
  if (viewer) viewer.close();
  const ov = $('#overlay-pano');
  ov.hidden = true;
  ov.classList.remove('goggle', 'ui-hidden', 'has-series', 'immersive');
  leaveImmersive();
  $('#pano-loading').hidden = true;
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (_) { /* 無視 */ }
}

function requestFs(elm) {
  try {
    if (elm.requestFullscreen) elm.requestFullscreen().catch(() => {});
    else if (elm.webkitRequestFullscreen) elm.webkitRequestFullscreen();
  } catch (_) { /* iPhone の Safari では使えない */ }
}


// ---- 没入表示：傾きで見るとき、画面の中の部品をぜんぶ消して、右上の × だけにする ----
let hintTimer = null;
function exitFullscreenSafe() {
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
}
function showHint(text, ms = 4500) {
  const h = $('#pano-hint');
  clearTimeout(hintTimer);
  h.textContent = text; h.classList.remove('fade'); h.hidden = false;
  hintTimer = setTimeout(() => { h.classList.add('fade'); setTimeout(() => { h.hidden = true; }, 700); }, ms);
}
function enterImmersive() {
  const ov = $('#overlay-pano');
  ov.classList.add('immersive');
  const n = viewer && viewer.urls ? viewer.urls.length : 1;
  const hasArrow = !!(viewer && viewer.arrows && viewer.arrows.length);
  showHint(n >= 2 ? `${hasArrow ? '写真の中の矢印をタップでも進めます。' : ''}画面の右をタップで「つぎの写真」、左で「まえの写真」。右上の × で終わります。` : '端末を動かして見回そう。右上の × で終わります。');
}
function leaveImmersive() {
  $('#overlay-pano').classList.remove('immersive');
  clearTimeout(hintTimer);
  const h = $('#pano-hint'); h.hidden = true; h.classList.remove('fade');
}
// 没入表示のとき、画面の右がわ・左がわをタップ（なぞらずに軽く触れる）すると、写真を進める・もどす
function bindImmersiveTaps() {
  const host = $('#pano-host');
  let down = null;
  host.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  host.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    const ov = $('#overlay-pano');
    if (e.svArrow) return;   // 矢印をタップしたときは、矢印のほうを優先（右・左タップの移動はしない）
    if (!d || !ov.classList.contains('immersive') || !viewer) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || performance.now() - d.t > 450) return;
    const r = e.clientX / window.innerWidth;
    const step = r > 0.7 ? 1 : (r < 0.3 ? -1 : 0);
    if (step) viewer.go(step).catch(() => showHint('写真を読みこめませんでした。もう一度、軽くタップしてみてね。', 3500));
  });
  $('#pano-x').onclick = closePano;
}

function bindPanoButtons() {
  bindImmersiveTaps();
  $('#pano-close').onclick = closePano;
  $('#pano-goggle').hidden = !GOGGLE_ON;

  const step = (d) => {
    if (!viewer) return;
    viewer.go(d).catch(() => setPanoMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000));
  };
  $('#pano-prev').onclick = () => step(-1);
  $('#pano-next').onclick = () => step(1);

  $('#pano-gyro').onclick = () => {
    if (!viewer) return;
    // 注意：iOS の許可ダイアログは、ボタンを押した直後に呼ばないと出ない（先に await を置かない）
    const turningOn = !viewer.gyro;
    // 先に傾きの許可をたずねる（iOS は、押した直後でないと許可ダイアログが出ない。全画面を先に頼むと、許可が取れなくなる）
    const p = viewer.setGyro(turningOn);
    // iPhone・iPad（許可が要る端末）では全画面を頼まない（傾きの許可を優先。没入表示で部品は消える）
    if (turningOn && !(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function')) requestFs($('#overlay-pano'));
    p.then((r) => {
      setGyroButton(r === 'on');
      if (r === 'on') { enterImmersive(); return; }
      exitFullscreenSafe();
      setPanoMsg(gyroResultMessage(r), 7000);
    });
  };

  $('#pano-goggle').onclick = () => {
    if (!viewer) return;
    const ov = $('#overlay-pano');
    if (viewer.stereo) {
      viewer.setStereo(false);
      ov.classList.remove('goggle', 'ui-hidden');
      setGoggleButton(false);
      return;
    }
    const gp = viewer.gyro ? Promise.resolve('on') : viewer.setGyro(true); // 先に呼ぶ（iOS の許可のため）
    requestFs(ov);
    viewer.setStereo(true);
    ov.classList.add('goggle', 'ui-hidden');
    setGoggleButton(true);
    setPanoMsg(window.innerHeight > window.innerWidth
      ? '端末を横向きにしてね。画面をタップするとボタンが出ます。'
      : '画面をタップすると、ボタンが出ます。座って、1回1分までにしよう。', 5000);
    gp.then((r) => { setGyroButton(r === 'on'); if (r !== 'on') setPanoMsg(gyroResultMessage(r), 7000); });
  };
}

// ============================================================
// ストリートビューをつくる（全画面）：写真の中に矢印（pano.links）を置く
// ============================================================
let svViewer = null;
let sv = null;   // 作っている最中の状態 { ids, work, selected, hadLinks, onDone }

async function getSvViewer() {
  if (svViewer) return svViewer;
  const { PanoViewer } = await import('./viewer.js');
  svViewer = new PanoViewer($('#sv-host'), { onTap: () => svSelect(null) });   // 矢印のないところをタップ＝選ぶのをやめる
  return svViewer;
}

const wrapYaw = (y) => { let r = ((y % 360) + 360) % 360; if (r > 180) r -= 360; return Math.round(r * 10) / 10; };
const isLinkOf = (l, id) => l && typeof l === 'object' && l.from === id;

function svMsg(text, ms) {
  const m = $('#sv-msg');
  m.textContent = text; m.hidden = !text;
  if (text && ms) setTimeout(() => { if (m.textContent === text) m.hidden = true; }, ms);
}
/** 初めの名前：すぐ次・すぐ前ならそう呼ぶ。遠い写真は「5枚目へ」 */
function svDefaultLabel(from, to) {
  if (to === from + 1) return 'つぎ';
  if (to === from - 1) return 'まえ';
  return `${to + 1}枚目へ`;
}

function updateSvUi() {
  if (!sv || !svViewer) return;
  const n = sv.ids.length, i = svViewer.shownIndex >= 0 ? svViewer.shownIndex : svViewer.index;
  const here = sv.ids[i];
  const cnt = sv.work.filter((l) => isLinkOf(l, here)).length;
  $('#sv-count').textContent = `${i + 1} / ${n}`;
  $('#sv-prev').disabled = i <= 0;
  $('#sv-next').disabled = i >= n - 1;
  $('#sv-place').textContent = '矢印をここに置く';
  const sel = sv.selected;
  $('#sv-sel').hidden = !sel;
  if (sel) {
    const t = sv.ids.indexOf(sel.to);
    $('#sv-sel-text').textContent = `選んだ矢印：「${sel.label || '名前なし'}」（${t + 1}枚目の写真へ進む）`;
  }
  $('#sv-name').textContent = `ストリートビューをつくる　この写真の矢印：${cnt}こ`;
}

function svSelect(link) {
  if (!sv) return;
  sv.selected = link || null;
  svViewer.setSelected(sv.selected);
  updateSvUi();
}

/** 行き先の写真を選ぶ小さな一覧。選んだ写真の番号（0始まり）か、やめたら null。初期値は「つぎの写真」 */
function svChooseDest(cur) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-dest');
    const n = sv.ids.length;
    const def = cur + 1 < n ? cur + 1 : cur - 1;
    $('#dest-note').textContent = `いま見ている写真は ${cur + 1} 枚目です。${def === cur + 1 ? '色のついた「つぎの写真」が、最初に選ばれている行き先です。' : '最後の写真なので、「まえの写真」が最初の行き先です。'}`;
    const list = $('#dest-list');
    list.replaceChildren();
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    let defBtn = null;
    sv.ids.forEach((id, j) => {
      if (j === cur) return;
      const b = el('button', { class: 'btn pick-item' + (j === def ? ' default' : ''), type: 'button', onclick: () => finish(j) },
        el('img', { src: assetUrl(id), alt: '' }),
        el('span', { class: 'dest-no' }, `${j + 1}枚目${j === def ? (def > cur ? '（つぎの写真）' : '（まえの写真）') : (j === cur + 1 ? '（つぎの写真）' : (j === cur - 1 ? '（まえの写真）' : ''))}`));
      if (j === def) defBtn = b;
      list.append(b);
    });
    $('#dest-cancel').onclick = () => finish(null);
    dlg.oncancel = () => finish(null);
    dlg.showModal();
    if (defBtn) defBtn.focus();
  });
}

/** 矢印を work に入れる。同じ from→to が既にあれば、重ねずに向きだけ置きかえる（名前は残す） */
function svPut(link) {
  const k = sv.work.findIndex((l) => l && typeof l === 'object' && l.from === link.from && l.to === link.to);
  if (k >= 0) {
    const old = sv.work[k];
    sv.work[k] = { ...old, ...link, label: (typeof old.label === 'string' && old.label) ? old.label : link.label };
    return sv.work[k];
  }
  sv.work.push(link);
  return link;
}

async function svPlace() {
  if (!sv || !svViewer) return;
  const i = svViewer.shownIndex;
  if (i < 0) return;
  const v = svViewer.getView();
  const yaw = wrapYaw(v.yaw), pitch = Math.max(-85, Math.min(85, v.pitch));
  const dest = await svChooseDest(i);
  if (dest == null || !sv) return;
  const from = sv.ids[i], to = sv.ids[dest];
  const placed = svPut({ from, to, yaw, pitch, label: svDefaultLabel(i, dest) });
  let msg = `矢印を置きました（${dest + 1}枚目の写真へ進む）。`;
  if ($('#sv-back').checked) {
    svPut({ from: to, to: from, yaw: wrapYaw(yaw + 180), pitch, label: svDefaultLabel(dest, i) });
    msg += `${dest + 1}枚目の写真にも、帰りの矢印を置きました。`;
  }
  svViewer.setLinks(sv.work);
  svSelect(placed);
  svMsg(msg, 5000);
}

async function svDelete() {
  if (!sv || !sv.selected) return;
  const sel = sv.selected;
  const ok = await askChoice('この矢印を消しますか？', `「${sel.label || '名前なし'}」の矢印を消します。帰りの矢印は消えません。`,
    [{ label: '消す', value: true }, { label: '消さない', value: null }]);
  if (!ok || !sv) return;
  sv.work = sv.work.filter((l) => l !== sel);
  svViewer.setLinks(sv.work);
  svSelect(null);
  svMsg('矢印を消しました。', 3000);
}

function askText(title, note, value, okLabel) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-text'), input = $('#text-input');
    $('#text-title').textContent = title;
    $('#text-note').textContent = note;
    $('#text-ok').textContent = okLabel;
    input.value = value;
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    $('#text-form').onsubmit = (e) => { e.preventDefault(); finish(input.value); };
    $('#text-cancel').onclick = () => finish(null);
    dlg.oncancel = () => finish(null);
    dlg.showModal();
    input.focus(); input.select();
  });
}

async function svRename() {
  if (!sv || !sv.selected) return;
  const sel = sv.selected;
  const name = await askText('矢印の名前を変える', '矢印の下に出る名前です（20文字まで）。', sel.label || '', 'この名前にする');
  if (name == null || !sv) return;
  sel.label = name.trim().slice(0, 20);
  svViewer.setLinks(sv.work);
  svViewer.setSelected(sel);
  updateSvUi();
}

async function openStreetView({ title, ids, links, onDone }) {
  const usable = (ids || []).filter((id) => assetUrl(id));
  if (usable.length < 2) { guide('写真が2枚いるよ', 'ストリートビューは、写真が2枚以上あるスポットでつくれます。「写真を足す」で写真を足してね。'); return; }
  sv = {
    ids: usable, selected: null, onDone,
    hadLinks: Array.isArray(links),
    work: JSON.parse(JSON.stringify(Array.isArray(links) ? links : [])),   // 作業用のコピー。「できた」で doc に入れる
  };
  const ov = $('#overlay-sv');
  ov.hidden = false;
  $('#sv-back').checked = false;
  $('#sv-sel').hidden = true;
  $('#sv-loading').hidden = true;
  $('#sv-count').textContent = '';
  $('#sv-name').textContent = 'ストリートビューをつくる';
  svMsg('見回して、進みたい方向を中央の＋に合わせて、「矢印をここに置く」を押してね。', 8000);
  try {
    const v = await getSvViewer();
    await v.open(usable.map(assetUrl), { yaw: 0, pitch: 0, fov: 75 }, {
      ids: usable, links: sv.work,
      onArrow: (l) => svSelect(l),
      onIndex: (i) => {
        if (sv && sv.selected && sv.selected.from !== sv.ids[i]) svSelect(null);   // 別の写真へ動いたら選びなおし
        updateSvUi();
      },
      onLoading: (on) => { $('#sv-loading').hidden = !on; if (!on) updateSvUi(); },
      onError: () => svMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000),
    });
    updateSvUi();
  } catch (e) {
    closeStreetView(false);
    guide('ストリートビューを開けませんでした', e.message || '写真を読みこめませんでした。');
  }
}

/** 閉じる。save=true なら、作った矢印を onDone に渡して doc に入れる */
function closeStreetView(save) {
  const s = sv;
  sv = null;
  if (svViewer) svViewer.close();
  $('#overlay-sv').hidden = true;
  if (s && save && (s.work.length || s.hadLinks)) {
    s.onDone(s.work);
    toast(`矢印を保存しました（矢印 ${s.work.length}こ）。「できあがりを見る」や写真の連続表示で、矢印が出ます。`, 5000);
  }
}

function bindStreetViewButtons() {
  const step = (d) => { if (svViewer && sv) svViewer.go(d).catch(() => svMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000)); };
  $('#sv-prev').onclick = () => step(-1);
  $('#sv-next').onclick = () => step(1);
  $('#sv-place').onclick = svPlace;
  $('#sv-del').onclick = svDelete;
  $('#sv-rename').onclick = svRename;
  $('#sv-unsel').onclick = () => svSelect(null);
  $('#sv-done').onclick = () => closeStreetView(true);
}

function openMedia(title, node) {
  $('#media-name').textContent = title || '';
  $('#media-body').replaceChildren(node);
  $('#overlay-media').hidden = false;
}

// ============================================================
// 画面の切り替え
// ============================================================
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  current = id.replace('screen-', '');
}

const ctx = {
  assetUrl, chooseImage, openPano, openStreetView, openMedia, guide, toast,
  fileMissing: (src) => missingFiles.has(src),   // サイトに置いていないファイル（確かめ済みのもの）か
  isEditing: () => current === 'edit',
  changed(opts = {}) {
    if (!doc) return;
    renderEdit(opts.panel !== false);
    scheduleSave();
  },
};
const isReady = (sp) => typeDef(sp.type).isReady(sp, ctx);
const isKnown = (sp) => !typeDef(sp.type).unknown;

let svLinkOnce = false;   // 次に開く360度ビューに「ストリートビューで歩く（見本）」を出すか（見本の1番の丸だけ）
function openSpot(sp) {
  svLinkOnce = viewFrom === 'start' && floor().spots[0] === sp;
  typeDef(sp.type).open(sp, ctx);
}

// ---- 編集画面 ----
let mapEdit, mapView;

function startEdit() {
  show('screen-edit');
  $('#doc-title').value = doc.title || '';
  placing = false;
  renderEdit(true);
  renderSaveStatus();
  if (!assetUrl(floor().imageAssetId)) $('#tool-hint').textContent = '';
  probeFiles();
}

function renderEdit(panel = true) {
  const url = assetUrl(floor().imageAssetId);
  mapEdit.setImage(url);
  $('#floor-empty').hidden = !!url;
  $('#btn-floor').textContent = url ? '平面図を選びなおす' : '平面図を選ぶ';
  mapEdit.setSpots(floor().spots, selectedId, isReady, isKnown);
  const pb = $('#btn-place');
  pb.setAttribute('aria-pressed', String(placing));
  pb.textContent = placing ? '置くのをやめる' : '＋スポットを置く';
  const mvSp = movingId && findSpot(movingId);
  $('#tool-hint').textContent = placing ? '置きたい場所を、地図の上でタップしてね。'
    : (mvSp ? `「${mvSp.label || '名前なし'}」を動かしたい場所を、地図の上でタップしてね。` : '');
  $('#btn-place').disabled = !url;
  if (panel) renderPanel();
}

function renderPanel() {
  const p = $('#panel');
  p.replaceChildren();
  const sp = selectedId && findSpot(selectedId);
  if (!sp) {
    selectedId = null;
    p.append(el('h3', {}, 'スポットの設定'),
      el('p', { class: 'hint' }, '「＋スポットを置く」を押してから、置きたい場所を地図でタップしよう。置いたスポットをタップすると、ここで設定できます。位置を動かすときは、スポットを指でなぞるか、スポットを選んで「この場所を動かす」を押してね。'));
    const spots = floor().spots;
    if (spots.length) {
      p.append(el('div', { class: 'lbl', style: 'font-weight:600;margin-top:12px' }, `置いたスポット（${spots.length}）`));
      p.append(el('ul', { class: 'spot-list' }, spots.map((s, i) => el('li', {},
        el('button', { class: 'btn', type: 'button', onclick: () => { selectedId = s.id; movingId = null; renderEdit(true); } },
          `${i + 1}. ${s.label || '名前なし'}${isReady(s) ? '' : '（写真まだ）'}`)))));
    }
    return;
  }
  const idx = floor().spots.indexOf(sp) + 1;
  const def = typeDef(sp.type);
  const typeSel = el('select', {
    id: 'spot-type',
    onchange: (e) => { sp.type = e.target.value; typeDef(sp.type).create(sp); ctx.changed(); },
  }, [...Object.entries(SPOT_TYPES).map(([k, d]) => el('option', { value: k, selected: k === sp.type }, d.label)),
      def.unknown ? el('option', { value: sp.type, selected: true }, def.label) : null]);

  p.append(
    el('h3', {}, `${idx}番のスポット`),
    el('div', { class: 'field' },
      el('label', { for: 'spot-label' }, '場所の名前'),
      el('input', { id: 'spot-label', type: 'text', value: sp.label || '', placeholder: '例：昇降口',
        oninput: (e) => { sp.label = e.target.value; ctx.changed({ panel: false }); } })),
    el('div', { class: 'field' },
      el('div', { class: 'lbl', style: 'font-weight:600' }, 'スポットの場所'),
      el('div', { class: 'row' },
        el('button', { class: 'btn' + (movingId === sp.id ? ' primary' : ''), type: 'button', 'aria-pressed': String(movingId === sp.id),
          onclick: () => { movingId = (movingId === sp.id) ? null : sp.id; placing = false; renderEdit(true); } },
          movingId === sp.id ? '動かすのをやめる' : 'この場所を動かす')),
      el('p', { class: 'hint' }, movingId === sp.id ? '動かしたい場所を、地図の上でタップしてね。' : '「この場所を動かす」を押して、地図をタップ。または、スポットを指でなぞって動かせます。'),
      el('div', { class: 'row' }, [['←', -1, 0, '左へ少し動かす'], ['→', 1, 0, '右へ少し動かす'], ['↑', 0, -1, '上へ少し動かす'], ['↓', 0, 1, '下へ少し動かす']].map(([t, dx, dy, aria]) =>
        el('button', { class: 'btn', type: 'button', 'aria-label': aria, onclick: () => {
          sp.x = Math.min(1, Math.max(0, Math.round((sp.x + dx * 0.005) * 1e4) / 1e4));
          sp.y = Math.min(1, Math.max(0, Math.round((sp.y + dy * 0.005) * 1e4) / 1e4));
          ctx.changed({ panel: false });
        } }, t)))),
    el('div', { class: 'field' }, el('label', { for: 'spot-type' }, '種類'), typeSel),
    el('div', { class: 'field' },
      el('label', { for: 'spot-note' }, 'ひとこと説明'),
      el('textarea', { id: 'spot-note', placeholder: '例：朝はここから入る',
        oninput: (e) => { sp.note = e.target.value; ctx.changed({ panel: false }); } }, sp.note || '')),
    def.settings(sp, ctx),
    el('div', { class: 'field' },
      el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', onclick: () => { selectedId = null; movingId = null; renderEdit(true); } }, 'スポットの一覧にもどる'),
        el('button', { class: 'btn danger', type: 'button', onclick: async () => {
          const ok = await askChoice('このスポットを消しますか？', `「${sp.label || '名前なし'}」を消します。もとにはもどせません。`,
            [{ label: '消す', value: true }, { label: '消さない', value: null }]);
          if (!ok) return;
          floor().spots = floor().spots.filter((s) => s.id !== sp.id);
          selectedId = null; ctx.changed();
        } }, 'このスポットを消す'))));
}

// ---- 見る画面 ----
function startView(from) {
  viewFrom = from;
  show('screen-view');
  $('#view-title').textContent = doc.title || '校内案内';
  $('#view-back').textContent = from === 'edit' ? 'つくる画面にもどる' : 'トップにもどる';
  { const a = $('#link-sv-walk'); if (a) a.hidden = from !== 'start'; }   // 見本のときだけ、ストリートビューの見本へ行ける
  // 見本（デモ）を見ているときは、編集・リンクのボタンを出さない（本人の決定 11/30：見本のページに編集機能はいらない）
  { const isDemo = from === 'start'; const e = $('#view-edit'); if (e) e.hidden = isDemo; const c = $('#view-copylink'); if (c) c.hidden = isDemo; }
  mapView.setImage(assetUrl(floor().imageAssetId));
  mapView.setSpots(floor().spots, null, isReady, isKnown);
  probeFiles();
}

// ---- リンクで開く（URL の # 以下に作品が入っているとき） ----
/** #w= か #j= があれば作品として開いて true。壊れていたらやさしい案内を出して true（スタート画面は出したまま）。無ければ false */
async function openFromHash() {
  const p = readHashParam();
  if (!p) return false;
  try {
    const d = await acceptDoc(await unpackParam(p));
    if (!d) { startScreen(); return true; }
    doc = d; selectedId = null; placing = false;
    startView('link');
  } catch (e) {
    startScreen();
    const text = e && e.message ? e.message : 'リンクが短すぎるか、壊れています。';
    $('#start-msg').textContent = text;
    guide('リンクを開けませんでした', text);
  }
  return true;
}

// ---- スタート画面 ----
function startScreen() {
  show('screen-start');
  $('#start-msg').textContent = '';
  // 体験用：URL に何も付けなくても見本をすぐ開く（続きから・新しくつくるは出さない）
  loadSample();
}
/** 自動保存があれば「続きから」をいちばん上に目立たせる。無ければ「見本を見る」を目立たせる（今までどおり） */
async function refreshLocalButton() {
  const m = await getLocalMeta();
  $('#local-box').hidden = !m;
  $('#btn-sample').classList.toggle('primary', !m);
  if (m) {
    const when = stamp(m.at);
    $('#local-note').textContent = `${m.title ? `「${m.title}」　` : ''}最後に保存した時刻：${when || '不明'}`;
  }
}

async function loadSample() {
  const msg = $('#start-msg');
  msg.textContent = '見本を読みこんでいます…';
  try {
    const res = await fetch('samples/sample.json');
    if (!res.ok) throw new Error('not ok');
    const d = await acceptDoc(await res.json());
    if (!d) { msg.textContent = ''; return; }
    doc = d; selectedId = null; placing = false;
    msg.textContent = '';
    startView('start');
  } catch (e) {
    msg.textContent = '見本を読みこめませんでした。ファイルを直接開いている場合は、先生が用意したURLから開いてね。';
  }
}

// ============================================================
// 起動
// ============================================================
function show3dLink() {
  // 3Dマップ（試作）のページが同じ場所にあるときだけ、入口のリンクを出す（1枚版などでは出さない）
  if (!/^https?:$/.test(location.protocol)) return;
  try {
    fetch('map3d.html', { method: 'HEAD' }).then((r) => { if (r && r.ok) { const a = $('#link-3d'); if (a) a.hidden = false; } }).catch(() => {});
  } catch (_) { /* 無視 */ }
}


// ---- スタート画面のスライド（体験してみよう／つくろう1／つくろう2）----
function setupStartSlides() {
  const track = $('#slide-track');
  if (!track) return;
  const slides = () => [...track.querySelectorAll('.start-slide')].filter((s) => getComputedStyle(s).display !== 'none' && getComputedStyle(s.parentElement).display !== 'none');
  const tabs = $('#slide-tabs'), dots = $('#slide-dots'), nav = $('#slide-nav');
  let cur = 0;
  function build() {
    const list = slides();
    tabs.replaceChildren(...list.map((s, i) => el('button', { class: 'slide-tab', type: 'button', onclick: () => go(i) }, s.dataset.tab || String(i + 1))));
    dots.replaceChildren(...list.map(() => el('span')));
    const many = list.length > 1;
    tabs.hidden = !many; nav.hidden = !many;
    mark();
  }
  function mark() {
    const list = slides();
    [...tabs.children].forEach((b, i) => b.setAttribute('aria-current', String(i === cur)));
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === cur));
    $('#slide-prev').disabled = cur <= 0;
    $('#slide-next').disabled = cur >= list.length - 1;
  }
  function go(i) {
    const list = slides();
    cur = Math.max(0, Math.min(list.length - 1, i));
    track.scrollTo({ left: list[cur].offsetLeft - list[0].offsetLeft, behavior: 'smooth' });
    mark();
  }
  let t = null;
  track.addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const list = slides();
      const x = track.scrollLeft;
      let best = 0, bd = Infinity;
      list.forEach((s, i) => { const d = Math.abs(s.offsetLeft - list[0].offsetLeft - x); if (d < bd) { bd = d; best = i; } });
      if (best !== cur) { cur = best; mark(); }
    }, 80);
  });
  $('#slide-prev').onclick = () => go(cur - 1);
  $('#slide-next').onclick = () => go(cur + 1);
  document.addEventListener('keydown', (e) => {
    if ($('#screen-start').hidden) return;
    if (e.key === 'ArrowRight') go(cur + 1); else if (e.key === 'ArrowLeft') go(cur - 1);
  });
  window.addEventListener('resize', () => go(cur));
  build();
  // ページの最初の表示：#make1 / #make2 で、つくろうのページから
  const h = location.hash;
  if (h === '#make1') go(1); else if (h === '#make2') go(2);
}

function init() {
  setupStartSlides();
  show3dLink();
  // 端末の空きが少ないとき、ブラウザが自動保存を消さないよう頼む（許可されなくても動く）
  try { if (AUTOSAVE && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) { /* 無視 */ }
  mapEdit = new MapView($('#edit-map'), {
    canMoveSpots: true,
    onSpotTap: (id) => { selectedId = id; placing = false; movingId = null; renderEdit(true); $('#panel').scrollTop = 0; },
    onMapTap: (x, y) => {
      if (movingId) {
        const m = findSpot(movingId);
        movingId = null;
        if (m) { m.x = Math.round(x * 1e4) / 1e4; m.y = Math.round(y * 1e4) / 1e4; toast('場所を動かしました。'); ctx.changed(); return; }
      }
      if (!placing) { if (selectedId) { selectedId = null; renderEdit(true); } return; }
      const n = floor().spots.length + 1;
      const sp = { id: uid('s'), type: 'pano360', label: `スポット${n}`, x: Math.round(x * 1e4) / 1e4, y: Math.round(y * 1e4) / 1e4, note: '' };
      SPOT_TYPES.pano360.create(sp);
      floor().spots.push(sp);
      selectedId = sp.id; placing = false; // 置いたらモードは自動で解除
      ctx.changed();
    },
    onSpotMove: (id, x, y, final) => {
      const sp = findSpot(id);
      if (!sp) return;
      sp.x = Math.round(x * 1e4) / 1e4; sp.y = Math.round(y * 1e4) / 1e4;
      if (final) ctx.changed({ panel: false });
    },
  });
  mapView = new MapView($('#view-map'), { onSpotTap: (id) => { const sp = findSpot(id); if (sp) openSpot(sp); } });

  // スタート
  $('#btn-sample').onclick = loadSample;
  $('#btn-new').onclick = async () => {
    if (!(await okToReplaceAutosave('新しくつくる'))) return;   // 誤タップで作品が消えないよう確かめる
    doc = newDoc(); selectedId = null; startEdit(); scheduleSave();
  };
  $('#btn-open-file').onclick = () => { const i = $('#file-json'); i.value = ''; i.click(); };
  $('#file-json').onchange = (e) => { const f = e.target.files && e.target.files[0]; if (f) openJsonFile(f); };
  $('#btn-open-local').onclick = async () => {
    try {
      const cur = await idbGet('current');
      if (!cur) { $('#start-msg').textContent = '自動保存のデータが見つかりませんでした。'; refreshLocalButton(); return; }
      const d = await acceptDoc(cur);
      if (d) { doc = d; selectedId = null; placing = false; setSaveState('idle'); startEdit(); }
    } catch (e) {
      $('#start-msg').textContent = '自動保存のデータを開けませんでした。' + (e && e.message ? e.message : '');
    }
  };

  // つくる
  $('#edit-back').onclick = async () => {
    const ok = await saveNow();
    startScreen();
    if (!ok) $('#start-msg').textContent = '保存できませんでした。つくる画面にもどって「ファイルにも残す」を押してね。';
  };
  $('#doc-title').oninput = (e) => { doc.title = e.target.value; scheduleSave(); };
  $('#edit-save').onclick = saveFlow;
  $('#edit-copylink').onclick = copyLink;
  $('#view-copylink').onclick = copyLink;
  wireJx();
  $('#edit-view').onclick = () => { startView('edit'); };
  const pickFloor = async () => {
    const id = await chooseImage('floor');
    if (id) { floor().imageAssetId = id; ctx.changed(); }
  };
  $('#btn-floor').onclick = pickFloor;
  $('#btn-floor-empty').onclick = pickFloor;
  $('#btn-place').onclick = () => { placing = !placing; if (placing) { selectedId = null; movingId = null; } renderEdit(true); };

  // 見る
  $('#view-back').onclick = () => { if (viewFrom === 'edit') startEdit(); else startScreen(); };
  $('#view-edit').onclick = async () => {
    if (viewFrom === 'start' || viewFrom === 'link') {
      // 見本・リンクで開いた地図（見る専用）から入るとき：そのコピーを編集することになり、自動保存に入る
      if (!(await okToReplaceAutosave(viewFrom === 'link' ? 'このリンクの地図をコピーして編集する' : 'この見本をコピーして編集する'))) return;
      startEdit(); scheduleSave();
      return;
    }
    startEdit();
  };

  // 重ね表示
  bindPanoButtons();
  bindStreetViewButtons();
  $('#media-close').onclick = () => { $('#overlay-media').hidden = true; $('#media-body').replaceChildren(); };

  // リンクで開かれたとき（URL に #w= か #j=）は、スタート画面を出さずに見る画面へ。同じタブでリンクを貼りかえたときも開く
  openFromHash().then((opened) => { if (!opened) startScreen(); });
  window.addEventListener('hashchange', () => { if (readHashParam()) openFromHash(); });

  // オフライン用（https か localhost のときだけ）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
