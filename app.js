// app.js：状態管理・3つの画面（スタート／つくる／見る）・保存と読み込み。
import { MapView } from './map.js';
import { SPOT_TYPES, typeDef, el } from './spottypes.js';
import { importImageFile } from './imageimport.js';

const $ = (s, r = document) => r.querySelector(s);
const FORMAT = 'fudooka-vr-map';
const VERSION = 1;

// 「見本から選ぶ」に出す画像（先生が samples/ に置いたもの）。増やすときはここに足す。
const SAMPLES = {
  floor: [{ src: 'samples/floor-campus.jpg', name: '校舎の鳥瞰イラスト', width: 1630, height: 742 }],
  // group は見出し。同じ group が続く間は1つの見出しの下にならぶ。場所（棟・階）は、本人が確かめたことだけ書く。
  pano: [
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-068.jpg', name: '情報学習室の中（写真068）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-071.jpg', name: 'パソコンがたくさんある広い部屋（写真071）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-073.jpg', name: '情報学習室の中（写真073）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-076.jpg', name: '情報学習室の中（写真076）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-077.jpg', name: 'パソコンの部屋（窓の前の柱）（写真077）', width: 2048, height: 1024 },
    { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-080.jpg', name: '情報学習室の中（写真080）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-087.jpg', name: '窓ぎわのソファがある廊下（写真087）', width: 2048, height: 1024 },
    { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-088.jpg', name: '洗面所がある廊下（写真088）', width: 2048, height: 1024 },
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
  floor: { title: '平面図（地図）を選ぶ', note: '見本から選ぶか、この端末の画像ファイルを選べます。' },
  pano: { title: '360度写真を選ぶ', note: '魚眼2枚（Insta360 の .insp を JPEG にしたもの）も、そのまま選べます。自動で360度写真に変換します。' },
  photo: { title: '写真を選ぶ', note: '見本から選ぶか、この端末の画像ファイルを選べます。' },
};

let doc = null;
let selectedId = null;
let movingId = null;   // 「場所を動かす」を押したスポット。次に地図をタップした場所へ動く
let placing = false;
let current = 'start';       // 'start' | 'edit' | 'view'
let viewFrom = 'start';
let localDoc = null;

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
  doc.assets[id] = { kind: 'image', mime: 'image/jpeg', name: sample.src.split('/').pop(), width: sample.width, height: sample.height, src: sample.src };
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
// 自動保存（IndexedDB）
// ============================================================
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('tsunagu-map360', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function idbSet(key, val) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(val, key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}

let saveTimer = null;
const clock = () => new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
  $('#save-status').textContent = '変更しました（もうすぐ自動保存）';
}
async function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!doc) return;
  try {
    pruneAssets(doc);
    doc.updatedAt = nowIso();
    await idbSet('current', JSON.parse(JSON.stringify(doc)));
    $('#save-status').textContent = `自動保存しました ${clock()}（この端末の中だけ。続きはファイルにも残してね）`;
  } catch (e) {
    $('#save-status').textContent = '自動保存できませんでした。「データを保存する」でファイルに残してね。';
  }
}
document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveNow(); });

// ============================================================
// 書き出し・読み込み
// ============================================================
function safeName(s) { return (s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40); }

async function saveFlow() {
  const mode = await askChoice('データを保存する',
    'どちらの形で保存しますか？',
    [
      { label: 'まるごと保存（写真も入る。1つのファイルで完結）', value: 'full' },
      { label: '配置だけ保存（写真は入らない。軽い）', value: 'layout' },
      { label: '保存をやめる', value: null },
    ]);
  if (!mode) return;
  pruneAssets(doc);
  const copy = JSON.parse(JSON.stringify(doc));
  copy.updatedAt = nowIso();
  if (mode === 'layout') for (const a of Object.values(copy.assets)) delete a.data; // サンプルの src は残る
  const blob = new Blob([JSON.stringify(copy, null, 1)], { type: 'application/json' });
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const name = `学校案内_${safeName(doc.author || doc.title) || '無題'}_${ymd}.json`;
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  toast(`保存しました。「ファイル」アプリの「ダウンロード」に「${name}」が入っています。`, 7000);
}

async function openJsonFile(file) {
  const msg = $('#start-msg');
  try {
    const d = await acceptDoc(JSON.parse(await file.text()));
    if (!d) return;
    doc = d; selectedId = null; placing = false;
    startEdit();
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

async function openPano({ url, urls, title, note, view, onSetView }) {
  const list = (urls && urls.length) ? urls : [url];
  const ov = $('#overlay-pano');
  ov.hidden = false;
  ov.classList.remove('goggle', 'ui-hidden', 'has-series', 'immersive');
  updateSeriesUi(0, list.length);
  $('#pano-loading').hidden = true;
  setGyroButton(false); setGoggleButton(false);
  $('#pano-name').textContent = title || '';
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
      onIndex: updateSeriesUi,
      onLoading: (on) => { $('#pano-loading').hidden = !on; },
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
  showHint(n >= 2 ? '画面の右をタップで「つぎの写真」、左で「まえの写真」。右上の × で終わります。' : '端末を動かして見回そう。右上の × で終わります。');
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
    // ボタンを押した直後に全画面を頼む（iPad の Safari は、押した直後でないと許可されない）
    if (turningOn) requestFs($('#overlay-pano'));
    const p = viewer.setGyro(turningOn);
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
  assetUrl, chooseImage, openPano, openMedia, guide, toast,
  isEditing: () => current === 'edit',
  changed(opts = {}) {
    if (!doc) return;
    renderEdit(opts.panel !== false);
    scheduleSave();
  },
};
const isReady = (sp) => typeDef(sp.type).isReady(sp, ctx);
const isKnown = (sp) => !typeDef(sp.type).unknown;

function openSpot(sp) { typeDef(sp.type).open(sp, ctx); }

// ---- 編集画面 ----
let mapEdit, mapView;

function startEdit() {
  show('screen-edit');
  $('#doc-title').value = doc.title || '';
  placing = false;
  renderEdit(true);
  if (!assetUrl(floor().imageAssetId)) $('#tool-hint').textContent = '';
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
  $('#view-back').textContent = from === 'edit' ? 'つくる画面にもどる' : 'スタートにもどる';
  mapView.setImage(assetUrl(floor().imageAssetId));
  mapView.setSpots(floor().spots, null, isReady, isKnown);
}

// ---- スタート画面 ----
function startScreen() {
  show('screen-start');
  $('#start-msg').textContent = '';
  // 体験用：URL に何も付けなくても見本をすぐ開く（続きから・新しくつくるは出さない）
  loadSample();
}
async function refreshLocalButton() {
  try {
    const d = await idbGet('current');
    if (d && d.format === FORMAT) {
      localDoc = d;
      const b = $('#btn-open-local');
      b.hidden = false;
      b.textContent = `続きから（この端末の自動保存：${d.title || '無題'}）`;
    }
  } catch (_) { /* IndexedDB が使えないときは出さない */ }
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

function init() {
  show3dLink();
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
  $('#btn-new').onclick = () => { doc = newDoc(); selectedId = null; startEdit(); scheduleSave(); };
  $('#btn-open-file').onclick = () => { const i = $('#file-json'); i.value = ''; i.click(); };
  $('#file-json').onchange = (e) => { const f = e.target.files && e.target.files[0]; if (f) openJsonFile(f); };
  $('#btn-open-local').onclick = async () => {
    if (!localDoc) return;
    const d = await acceptDoc(localDoc);
    if (d) { doc = d; selectedId = null; startEdit(); }
  };

  // つくる
  $('#edit-back').onclick = async () => { await saveNow(); startScreen(); };
  $('#doc-title').oninput = (e) => { doc.title = e.target.value; scheduleSave(); };
  $('#edit-save').onclick = saveFlow;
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
  $('#view-edit').onclick = () => startEdit();

  // 重ね表示
  bindPanoButtons();
  $('#media-close').onclick = () => { $('#overlay-media').hidden = true; $('#media-body').replaceChildren(); };

  startScreen();

  // オフライン用（https か localhost のときだけ）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
