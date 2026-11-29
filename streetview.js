// streetview.js：「ストリートビューをつくる」専用ページの動き。
// 4つのステップ（①写真をならべる → ②矢印をおく → ③歩いてみる → ④保存する）と、自動保存・取り消し。
// データの関数は svcore.js、360度ビューは viewer.js、傾き・没入表示は panoui.js、画像の取り込みは imageimport.js。
// 設計：結果/ストリートビュー_UX設計.md
import { SV_FORMAT, SV_VERSION, newSvDoc, acceptSvDoc, checkSvDoc, isNewerVersion, pruneAssets, metaOf, uid, nowIso, linkValid, arrowsFrom, defaultLabel, relabelAuto, pickDest, putLink, putBackLink, movePhoto, removePhoto, wrapYaw, clampPitch } from './svcore.js';
import { PANO_SAMPLES, COURSES, courseItems, courseComplete, courseStopOf, practiceSamples, sampleAssetId } from './photobank.js';
import { importImageFile } from './imageimport.js';
import { createPanoUi } from './panoui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clone = (x) => JSON.parse(JSON.stringify(x));

/** 小さな DOM 作成関数 */
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}

const AUTOSAVE = false;                 // 体験用ページは make_view.py が false にする（つくる機能が無いため）
const SV_EDIT = false;                  // 体験用ページは make_view.py が false にする（見本を歩けるだけ）
const SAVE_WAIT = 300;                 // 変更してから保存するまでの待ち（ミリ秒）
const BIG_BYTES = 200 * 1024 * 1024;   // 取り込んだ写真の合計がこれを超えたら、小さく注意を出す
const PARAMS = new URLSearchParams(location.search);
const TEST = PARAMS.get('test') === '1';
const STEP_NAMES = { 1: '写真をならべる', 2: '矢印をおく', 3: '歩いてみる', 4: '保存する' };
const STEP1_LEAD = 'この順番で歩きます。順番を変えたいときは ↑↓。いらない写真は『はずす』。';

// ============================================================
// 状態
// ============================================================
let doc = null;                  // いま作っている文書（fudooka-vr-streetview）
const defaultUi = () => ({ step: 1, index: 0, back: true, coached: false, walked: false, exported: false });
let ui = defaultUi();            // この iPad に覚えておく画面の状態（自動保存の 'ui'）
let walkMode = false;            // 見本を歩くだけ（つくる機能なし・自動保存なし）
let walkFromStart = false;       // はじめの画面のボタンから入った（URL の ?walk=sample ではない）
let sel = null;                  // ステップ②で選んでいる矢印
let viewer = null, viewerSig = '', enterToken = 0;
let panoUi = null;
let askedMissingKey = '';        // 「矢印が無い写真があります」を、同じ内容では1回しか聞かない

const canSave = () => AUTOSAVE && !walkMode;
const links = () => doc.tour.links;
const photos = () => doc.tour.photos;

function assetUrl(id) {
  const a = id && doc && doc.assets[id];
  return a ? (a.data || a.src || null) : null;
}
const usableIds = () => photos().map((p) => p.assetId).filter((id) => assetUrl(id));
const photoName = (id) => { const p = photos().find((x) => x.assetId === id); return p ? p.name : ''; };

// ============================================================
// 自動保存（IndexedDB：地図ツール（tsunagu-map360）とは別の置き場所）
// ============================================================
let dbPromise = null;
function idb() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const r = indexedDB.open('tsunagu-streetview', 1);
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
/** 取り込んだ写真（data）の文字数の合計。だいたいのバイト数として使う */
function importedBytes(d) {
  let n = 0;
  for (const a of Object.values(d.assets || {})) if (a && typeof a.data === 'string') n += a.data.length;
  return n;
}

// 上の帯の保存の表示
let saveState = { kind: 'idle', at: '', big: 0 };
function renderSaveStatus() {
  const box = $('#st-save');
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
  if (!canSave() || !doc) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_WAIT);
  setSaveState('pending');
}
/** 待っている保存を、いますぐ実行する。保存できたら true */
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!canSave() || !doc) return Promise.resolve(true);
  saveChain = saveChain.then(doSave, doSave);   // 順番に1つずつ
  return saveChain;
}
async function doSave() {
  const d = doc;
  if (!d || !canSave()) return true;
  try {
    pruneAssets(d);
    d.updatedAt = nowIso();
    const big = importedBytes(d);
    await idbPutAll([['current', d], ['meta', metaOf(d)], ['ui', ui]]);   // 取り込んだ写真も入れて、まるごと保存
    setSaveState('ok', { at: clock(), big });
    return true;
  } catch (e) {
    setSaveState('error');
    return false;
  }
}
/** 画面の状態（ステップ・写真の番号など）だけを保存する。小さいのでいつでもすぐ書く */
function saveUi() {
  if (!canSave()) return;
  idbPutAll([['ui', ui]]).catch(() => {});
}
// ページを閉じる・隠すときは、待っている保存をすぐ実行する
const flushSave = () => { if (saveTimer) saveNow(); else saveUi(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);

/** 自動保存の「だいたいの中身」。無ければ null。写真ごと読まないよう meta を使う */
async function getLocalMeta() {
  if (!canSave()) return null;
  try {
    let m = await idbGet('meta');
    if (!m) { const d = await idbGet('current'); if (d && d.format === SV_FORMAT) m = metaOf(d); }
    return m || null;
  } catch (_) { return null; }   // IndexedDB が使えないときは「無い」として扱う
}

/** 自動保存のデータが消えてしまう操作の前に確かめる（地図ツールと同じ3択）。続けてよければ true */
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
      if (d) downloadDoc(d);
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

/** JSON ファイルをダウンロードする（常に「まるごと」。使っている写真だけ。取り込んだ写真は data で入る。見本の写真は src の参照のまま） */
function downloadDoc(d) {
  const out = { ...d, updatedAt: nowIso(), assets: { ...d.assets } };
  pruneAssets(out);
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const t = new Date();
  const ymd = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`;
  const name = `ストリートビュー_${safeName(d.author || d.title) || '無題'}_${ymd}.json`;
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  toast(`保存しました。「ファイル」アプリの「ダウンロード」に「${name}」が入っています。`, { ms: 7000 });
  return name;
}

function exportDoc() {
  if (!doc) return;
  downloadDoc(doc);
  ui.exported = true; saveUi();
  refreshChrome(); renderStep4();
}

async function openJsonFile(file) {
  const msg = $('#start-msg');
  try {
    const raw = JSON.parse(await file.text());
    const bad = checkSvDoc(raw);
    if (bad) throw new Error(bad.message);
    if (isNewerVersion(raw)) {
      const ok = await askChoice('新しい版で作られたファイルです',
        'このツールより新しい版のデータです。分かる所だけ読みこみます。分からない部分は消さずに残します。',
        [{ label: '分かる所だけ読みこむ', value: true }, { label: 'やめる', value: null }]);
      if (!ok) return;
    }
    const d = acceptSvDoc(raw);
    if (!(await okToReplaceAutosave('このファイルを開く'))) return;   // 開くと自動保存がこの内容に置きかわる
    openDoc(d, { step: 1 });
    scheduleSave(); saveUi();
  } catch (e) {
    msg.textContent = e instanceof SyntaxError ? 'ファイルの中身が読みとれませんでした。保存したファイルを選んでね。' : e.message;
  }
}

// ============================================================
// 小さな部品：お知らせ（取り消す付き）・質問・文字入力
// ============================================================
let toastTimer = null;
function hideToast() { clearTimeout(toastTimer); $('#toast').hidden = true; }
/** お知らせ。undo を渡すと「取り消す」ボタンが付く（5秒で消える） */
function toast(text, { ms = 3500, undo = null } = {}) {
  const t = $('#toast');
  $('#toast-text').textContent = text;
  const u = $('#toast-undo');
  u.hidden = !undo;
  u.onclick = () => { hideToast(); if (undo) undo(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, undo ? Math.max(ms, 5000) : ms);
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

/** 文字を入れる窓。入れた文字・やめたら null。extras を押したら { extra: value } */
function askText(title, note, value, okLabel, extras = []) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-text'), input = $('#text-input');
    $('#text-title').textContent = title;
    $('#text-note').textContent = note;
    $('#text-ok').textContent = okLabel;
    input.value = value;
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    const box = $('#text-extra');
    box.replaceChildren(...extras.map((x) => el('button', { class: 'btn', type: 'button', onclick: () => finish({ extra: x.value }) }, x.label)));
    box.hidden = extras.length === 0;
    $('#text-form').onsubmit = (e) => { e.preventDefault(); finish(input.value); };
    $('#text-cancel').onclick = () => finish(null);
    dlg.oncancel = () => finish(null);
    dlg.showModal();
    input.focus(); input.select();
  });
}

// ---- サムネイル（取り込んだ大きな写真は、小さくしてから出す：iPad のメモリのため） ----
const thumbCache = new Map();
let thumbChain = Promise.resolve();
function setThumb(img, id) {
  const a = doc && doc.assets[id];
  if (!a) return;
  if (!a.data) { img.src = a.src; return; }
  if (thumbCache.has(id)) { img.src = thumbCache.get(id); return; }
  thumbChain = thumbChain.then(async () => {
    try {
      const im = new Image();
      im.src = a.data;
      await im.decode();
      const c = document.createElement('canvas');
      c.width = 320; c.height = 160;
      c.getContext('2d').drawImage(im, 0, 0, 320, 160);
      thumbCache.set(id, c.toDataURL('image/jpeg', 0.7));
    } catch (_) { /* 読めない写真は、絵なしのまま */ }
    if (thumbCache.has(id)) img.src = thumbCache.get(id);
  });
}

// ============================================================
// 画面の切りかえ
// ============================================================
function showScreen(name) {
  $('#screen-start').hidden = name !== 'start';
  $('#screen-edit').hidden = name !== 'edit';
}

function showStart() {
  closeViewer();
  walkMode = false; doc = null;
  showScreen('start');
  $('#start-msg').textContent = '';
  refreshLocalButton();
}

/** はじめの画面の「コースで始める」で使うコース。写真がそろっていなければ null（1枚版では出さない） */
function startCourse() {
  const c = COURSES[0];
  return c && courseComplete(c) ? c : null;
}

/** 自動保存があれば「続きから」をいちばん上に目立たせる。無ければ「コースで始める」を目立たせる */
async function refreshLocalButton() {
  const m = await getLocalMeta();
  $('#local-box').hidden = !m;
  // 目立たせるのは1つだけ：自動保存があれば「続きから」、無ければ「コースで始める」
  const course = startCourse();
  $('#course-box').hidden = !course;
  $('#btn-new').classList.toggle('primary', !m && !course);   // コースが出せない（1枚版）ときは、こちらを主にする
  if (course) {
    $('#btn-course').textContent = `コースで始める：${course.title}（${courseItems(course).length}枚）`;
    $('#btn-course').classList.toggle('primary', !m);
    $('#course-desc').textContent = course.desc;
  }
  if (m) {
    const when = stamp(m.at);
    const count = (m.photos != null) ? `　写真${m.photos}枚・矢印${m.links || 0}こ` : '';
    $('#local-note').textContent = `${m.title ? `「${m.title}」` : '（題名なし）'}${count}　最後に保存：${when || '不明'}`;
  }
}

/** 文書を開いて、つくる画面へ。uiState で、止めたステップから開ける */
function openDoc(d, uiState = {}) {
  walkMode = false;
  doc = d;
  ui = { ...defaultUi(), back: ui.back, coached: ui.coached, ...uiState };
  sel = null; askedMissingKey = '';
  closeViewer();
  showScreen('edit');
  applyMode();
  setSaveState('idle');
  showStep(clampStep(ui.step));
}
const clampStep = (n) => (n >= 1 && n <= 4 ? n : 1);

async function loadSampleDoc() {
  const res = await fetch('samples/sv-sample.json');
  if (!res.ok) throw new Error('not ok');
  return acceptSvDoc(await res.json());
}

/** 見本のコピーを新しい文書にして、①へ。1枚版（写真が3枚だけ）では使わない */
async function copySampleAndEdit() {
  if (!SV_EDIT || window.__SINGLE_FILE) return;
  let d;
  try { d = await loadSampleDoc(); } catch (_) {
    const m = '見本を読みこめませんでした。先生が用意したURLから開いてね。';
    if (!$('#screen-start').hidden) $('#start-msg').textContent = m; else guide('見本を開けませんでした', m);
    return;
  }
  if (!(await okToReplaceAutosave('見本のコピーで始める'))) return;
  const t = new Date();
  d.title = `見本のコピー ${t.getMonth() + 1}月${t.getDate()}日 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  d.author = '';
  d.createdAt = d.updatedAt = nowIso();
  walkFromStart = false;
  openDoc(d, { step: 1, sampleCopy: true });
  scheduleSave(); saveUi();
}

/** 見本を歩くだけの画面（つくる機能なし・自動保存なし） */
async function startWalk(fromStart) {
  try {
    const d = await loadSampleDoc();
    walkMode = true; walkFromStart = !!fromStart;
    doc = d;
    ui = { ...defaultUi(), back: ui.back, coached: ui.coached, step: 3 };
    sel = null;
    closeViewer();
    showScreen('edit');
    applyMode();
    showStep(3);
  } catch (e) {
    const m = '見本を読みこめませんでした。ファイルを直接開いている場合は、先生が用意したURLから開いてね。';
    if (SV_EDIT) { showScreen('start'); $('#start-msg').textContent = m; } else guide('見本を開けませんでした', m);
  }
}

/** 見本を歩くとき（walkMode）は、タブ・保存の表示・つくるためのボタンを出さない */
function applyMode() {
  $('#st-tabs').hidden = walkMode;
  $('#st-save').hidden = walkMode;
  $('#st-home').textContent = (walkMode && !SV_EDIT) ? '← 地図の見本にもどる' : '← はじめの画面';
  $('#s3-fix').hidden = walkMode;
  $('#s3-main').hidden = walkMode;
  $('#s3-copy').hidden = !(walkMode && SV_EDIT && !window.__SINGLE_FILE);   // 体験用・1枚版では出さない
}

async function goHome() {
  if (walkMode) {
    if (!SV_EDIT) { location.href = 'index.html'; return; }
    if (!walkFromStart) history.replaceState(null, '', location.pathname);   // ?walk=sample を外す
    showStart();
    return;
  }
  const ok = await saveNow();
  showStart();
  if (!ok) $('#start-msg').textContent = '保存できませんでした。つくる画面にもどって「ファイルにも残す」を押してね。';
}

// ---- 上の帯（ステップのタブ・やること）----
function arrowCount(id, ids) { return arrowsFrom(links(), id, ids).length; }
function missingIds() {
  const ids = usableIds();
  return ids.filter((id) => arrowCount(id, ids) === 0);
}
function stepDone(n) {
  if (!doc) return false;
  if (n === 1) return photos().length >= 2;
  if (n === 2) { const ids = usableIds(); return ids.length >= 2 && ids.length === photos().length && missingIds().length === 0; }
  if (n === 3) return !!ui.walked;
  return !!ui.exported;
}
function todoText() {
  if (walkMode) return '写真の中の矢印をタップして、歩いてみよう';
  if (ui.step === 1) return photos().length > 0 ? STEP1_LEAD : '歩く順に写真をならべよう。1枚目がスタートです';
  if (ui.step === 2) {
    if (sel) return '矢印をなぞると場所を直せます。行き先は、下の写真で変えられます';
    const n = usableIds().length, i = viewer && viewer.running ? viewer.index : ui.index;
    const note = ui.sampleCopy ? '見本の矢印は仮の向きです。直してね。　' : '';
    return `${note}進みたい方向を、写真の上でタップしよう${n >= 2 ? `（${i + 1} / ${n} 枚目）` : ''}`;
  }
  if (ui.step === 3) return '写真の中の矢印をタップして、歩いてみよう';
  return '題名を書いて、ファイルにも残そう';
}
function refreshChrome() {
  if (!doc) return;
  for (const b of $$('.st-tab')) {
    const n = Number(b.dataset.step), done = stepDone(n);
    if (ui.step === n) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    $('.st-ok', b).hidden = !done;
    b.setAttribute('aria-label', `ステップ${n} ${STEP_NAMES[n]}${done ? '（済）' : ''}`);
  }
  $('#st-todo-text').textContent = todoText();
  const lead1 = ui.step === 1 && photos().length > 0;
  $('#st-todo-label').hidden = lead1;   // ①は、文だけを最初の1行にする
  $('#st-todo').classList.toggle('lead1', lead1);
}

/** 文書を変えたときに呼ぶ（自動保存を予約・「ファイルに残した」を取り消す） */
function changed() {
  if (!doc) return;
  ui.exported = false;
  if (walkMode) return;
  scheduleSave();
  refreshChrome();
}

/** ステップを移る。利用者の操作（タブ・主ボタン）からは requestStep を使う */
function showStep(n) {
  if (!doc) return;
  if (walkMode) n = 3;
  const prev = ui.step;
  if (prev !== n) { if (panoUi) panoUi.exit(); }
  if (prev === 2 && n !== 2) ui.sampleCopy = false;   // 「仮の向きです」は、②を最初に開いている間だけ
  if (n === 1 || n === 4) closeViewer();
  hideToast();
  ui.step = n; saveUi();
  sel = null;
  $('#step1').hidden = n !== 1;
  $('#view-panel').hidden = !(n === 2 || n === 3);
  $('#step4').hidden = n !== 4;
  if (n === 1) renderStep1();
  else if (n === 4) renderStep4();
  else enterViewer();
  refreshChrome();
}

/** 利用者がステップを選んだ。③へ行くときは、矢印の無い写真を1回だけ知らせる */
async function requestStep(n) {
  if (!doc) return;
  if (n === 3 && ui.step !== 3 && !walkMode) {
    const ids = usableIds();
    const miss = ids.length >= 2 ? missingIds() : [];
    const key = miss.join('|');
    if (miss.length && key !== askedMissingKey) {
      askedMissingKey = key;
      const nums = miss.map((id) => `${ids.indexOf(id) + 1}枚目`);
      const first = ids.indexOf(miss[0]);
      const pick = await askChoice(`矢印が無い写真が ${miss.length} 枚あります`,
        `${nums.join('・')}には、矢印がありません。そこで行き止まりになります。`,
        [{ label: `${nums[0]}に矢印をおく`, value: 'fix' }, { label: 'このまま歩いてみる', value: 'go' }]);
      if (!pick) return;
      if (pick === 'fix') { ui.index = first; showStep(2); return; }
    }
  }
  showStep(n);
}

// ============================================================
// ステップ① 写真をならべる
// ============================================================
function renderStep1() {
  const list = photos();
  const n = list.length;
  $('#s1-empty').hidden = n > 0;
  $('#s1-scroll').hidden = n === 0;
  $('#s1-title').value = doc.title || '';
  const pr = practiceSamples();
  $('#s1-practice').textContent = `見本の「3階の廊下」${pr.length}枚で練習する`;
  $('#s1-practice').hidden = pr.length === 0;
  $('#s1-add-sample').hidden = PANO_SAMPLES.length === 0;
  $('#s1-main').textContent = n < 2 ? '写真をふやす' : 'つぎは：矢印をおく ▶';
  $('#s1-more').parentElement.hidden = n < 2;   // 2枚未満は主ボタンが「写真をふやす」なので、小さいほうは出さない

  // コースで始めた文書だけ、見出し（渡り廊下・3階の廊下・情報学習室）を区切りに入れる。見た目だけで、データは1つの並び
  const course = COURSES.find((c) => c.id === doc.courseId);
  const stopOf = (p) => {
    const a = doc.assets[p.assetId];
    return course && a && a.src ? courseStopOf(course, a.src) : '';
  };
  const rows = [];
  let lastStop = null;
  list.forEach((p, i) => {
    const stop = stopOf(p);
    if (stop && stop !== lastStop) rows.push(el('li', { class: 'photo-group', 'data-stop': stop }, stop));
    lastStop = stop;
    rows.push(photoCard(p, i, n));
  });
  $('#photo-list').replaceChildren(...rows);
}

/** 1枚の行：番号・サムネイル・名前・↑↓・はずす */
function photoCard(p, i, n) {
  const id = p.assetId;
  const url = assetUrl(id);
  const thumb = url ? el('img', { alt: `${i + 1}枚目の写真`, draggable: 'false' }) : el('div', { class: 'photo-missing' }, '写真が読めません');
  if (url) setThumb(thumb, id);
  return el('li', { class: 'photo-card' + (url ? '' : ' missing'), 'data-asset-id': id, 'data-index': String(i) },
    el('div', { class: 'photo-head' },
      el('span', { class: 'photo-no' }, String(i + 1)),
      i === 0 ? el('span', { class: 'badge' }, 'スタート') : null),
    el('div', { class: 'photo-thumb' }, thumb),
    el('button', { class: 'btn photo-name', type: 'button', disabled: !url, onclick: () => renamePhoto(i) },
      p.name ? p.name : el('span', { class: 'muted' }, '名前をつける'), ' ✎'),
    el('div', { class: 'photo-btns' },
      el('button', { class: 'btn', type: 'button', disabled: i === 0 || !url, 'aria-label': `${i + 1}枚目を前へ`, onclick: () => moveBy(i, -1) }, '↑'),
      el('button', { class: 'btn', type: 'button', disabled: i === n - 1 || !url, 'aria-label': `${i + 1}枚目を後ろへ`, onclick: () => moveBy(i, 1) }, '↓'),
      el('button', { class: 'btn danger', type: 'button', onclick: () => removeAt(i) }, 'はずす')));
}

function moveBy(i, d) {
  if (movePhoto(doc.tour, i, i + d)) { changed(); renderStep1(); }
}

function removeAt(i) {
  const p = photos()[i];
  if (!p) return;
  const snapLinks = clone(links());
  const asset = doc.assets[p.assetId];
  const r = removePhoto(doc, p.assetId);
  if (!r) return;
  changed(); renderStep1();
  toast(`${i + 1}枚目をはずしました${r.removedLinks ? `（この写真の矢印 ${r.removedLinks}こ も消しました）` : ''}`, {
    undo: () => {
      photos().splice(r.index, 0, r.photo);
      links().splice(0, links().length, ...snapLinks);
      if (asset) doc.assets[p.assetId] = asset;   // 自動保存が使われない写真を先に消してしまうので、手元の写真をもどす
      changed(); renderStep1();
    },
  });
}

async function renamePhoto(i) {
  const p = photos()[i];
  if (!p) return;
  const extras = i > 0 ? [{ label: 'この写真をスタート（1枚目）にする', value: 'start' }] : [];
  const r = await askText('この写真の場所の名前', '例：エレベーター前。歩くときに画面の上に出ます（20文字まで）', p.name || '', 'この名前にする', extras);
  if (r == null) return;
  if (typeof r === 'object') {
    if (r.extra === 'start' && movePhoto(doc.tour, i, 0)) { changed(); renderStep1(); toast('スタート（1枚目）にしました。'); }
    return;
  }
  p.name = r.trim().slice(0, 20);
  changed(); renderStep1();
}

// ---- 長押しで動かして、順番を変える（Pointer Events。◀▶でも並べかえられる）----
function bindReorder() {
  const list = $('#photo-list');
  let st = null;
  const block = (e) => e.preventDefault();
  const clear = () => {
    if (!st) return;
    clearTimeout(st.timer);
    st.li.classList.remove('lifted');
    for (const x of $$('.drop-before, .drop-after', list)) x.classList.remove('drop-before', 'drop-after');
    document.removeEventListener('touchmove', block);
    st = null;
  };
  const targetAt = (x, y) => {
    const t = document.elementFromPoint(x, y);
    const li = t && t.closest ? t.closest('.photo-card') : null;
    if (!li || !list.contains(li)) return null;
    const r = li.getBoundingClientRect();
    return { li, after: y > r.top + r.height / 2 };   // 縦の並び：行の下半分なら、その行のあとに入る
  };
  list.addEventListener('pointerdown', (e) => {
    const thumb = e.target.closest ? e.target.closest('.photo-thumb') : null;
    if (!thumb || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const li = thumb.closest('.photo-card');
    clear();
    st = { li, thumb, id: e.pointerId, x: e.clientX, y: e.clientY, from: Number(li.dataset.index), active: false, to: null };
    st.timer = setTimeout(() => {
      if (!st) return;
      st.active = true;
      li.classList.add('lifted');
      try { thumb.setPointerCapture(st.id); } catch (_) { /* 無視 */ }
      document.addEventListener('touchmove', block, { passive: false });   // つかんだあとは、画面のスクロールを止める
    }, 300);
  });
  list.addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.id) return;
    if (!st.active) { if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > 10) clear(); return; }
    e.preventDefault();
    for (const x of $$('.drop-before, .drop-after', list)) x.classList.remove('drop-before', 'drop-after');
    const t = targetAt(e.clientX, e.clientY);
    if (t) {
      const idx = Number(t.li.dataset.index);
      st.to = idx + (t.after ? 1 : 0);
      t.li.classList.add(t.after ? 'drop-after' : 'drop-before');
    } else st.to = null;
  });
  const end = (e) => {
    if (!st || e.pointerId !== st.id) return;
    const s = st;
    const drop = s.active && e.type === 'pointerup' ? s.to : null;
    clear();
    if (drop != null) {
      let to = drop;
      if (s.from < to) to -= 1;   // 自分を抜いたぶん、入れる場所が1つ前になる
      if (movePhoto(doc.tour, s.from, to)) { changed(); renderStep1(); }
    }
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

// ============================================================
// 写真を選ぶ窓（見本から選ぶ／この iPad の写真・ファイル）
// ============================================================
let phSel = [];          // 選んだ見本の src（タップした順）
let importing = false, importStop = false;

const srcPos = (src) => photos().findIndex((p) => doc.assets[p.assetId] && doc.assets[p.assetId].src === src);

function openPhotoDialog(tab = 'sample') {
  if (!doc) return;
  phSel = [];
  $('#ph-progress').replaceChildren();
  $('#ph-stop').hidden = true;
  setPhotoTab(tab);
  renderSamplePane();
  updatePhotoFoot();
  $('#dlg-photos').showModal();
}
function setPhotoTab(tab) {
  const isSample = tab === 'sample';
  $('#ph-tab-sample').setAttribute('aria-selected', String(isSample));
  $('#ph-tab-file').setAttribute('aria-selected', String(!isSample));
  $('#ph-sample').hidden = !isSample;
  $('#ph-file').hidden = isSample;
  $('#ph-foot').hidden = !isSample;
  $('#ph-cancel').textContent = !isSample && $('#ph-progress').children.length ? 'とじる' : '選ぶのをやめる';
  $('#ph-todo').hidden = !isSample;
}
function renderSamplePane() {
  const pane = $('#ph-sample');
  pane.replaceChildren();
  $('#ph-tab-sample').textContent = `見本の写真（${PANO_SAMPLES.length}枚）`;
  // いちばん上：コース（歩く順にならんでいる。下の見出しと同じ写真が、もう一度出る）
  for (const c of COURSES) {
    if (!courseComplete(c)) continue;
    const items = courseItems(c).map((x) => x.sample);
    pane.append(el('div', { class: 'ph-group ph-course' },
      el('h4', {}, `コース：${c.title}`),
      el('button', { class: 'btn', type: 'button', onclick: () => selectGroup(items) }, 'この見出しをぜんぶ選ぶ')));
    const cgrid = el('div', { class: 'ph-grid' });
    for (const s of items) cgrid.append(sampleItem(s, 'csrc'));
    pane.append(cgrid);
  }
  let group = null, grid = null;
  for (const s of PANO_SAMPLES) {
    if (s.group !== group) {
      group = s.group;
      const items = PANO_SAMPLES.filter((x) => x.group === group);
      pane.append(el('div', { class: 'ph-group' },
        el('h4', {}, group),
        el('button', { class: 'btn', type: 'button', onclick: () => selectGroup(items) }, 'この見出しをぜんぶ選ぶ')));
      grid = el('div', { class: 'ph-grid' });
      pane.append(grid);
    }
    grid.append(sampleItem(s, 'src'));
  }
}
/** 見本の写真1枚のボタン。attr は、見出しの下の一覧は 'src'、コースの一覧は 'csrc'（同じ写真が2か所に出るため、属性を分けている） */
function sampleItem(s, attr) {
  const pos = srcPos(s.src);
  const picked = phSel.indexOf(s.src);
  return el('button', {
    class: 'btn ph-item', type: 'button', [`data-${attr}`]: s.src,
    'aria-pressed': String(picked >= 0), disabled: pos >= 0,
    onclick: () => { const k = phSel.indexOf(s.src); if (k >= 0) phSel.splice(k, 1); else phSel.push(s.src); refreshSamplePane(); },
  },
    el('img', { src: s.src, alt: '', loading: 'lazy' }),
    el('span', { class: 'ph-no' }, picked >= 0 ? String(picked + 1) : ''),
    el('span', { class: 'ph-name' }, pos >= 0 ? `入っています（${pos + 1}枚目）` : s.name));
}
/** 選んだ順の番号・足すボタンを更新する（絵は作りなおさない） */
function refreshSamplePane() {
  for (const b of $$('.ph-item', $('#ph-sample'))) {
    const k = phSel.indexOf(b.dataset.src || b.dataset.csrc);
    b.setAttribute('aria-pressed', String(k >= 0));
    $('.ph-no', b).textContent = k >= 0 ? String(k + 1) : '';
  }
  updatePhotoFoot();
}
function selectGroup(items) {
  const free = items.filter((s) => srcPos(s.src) < 0);
  if (!free.length) return;
  if (free.every((s) => phSel.includes(s.src))) phSel = phSel.filter((x) => !free.some((s) => s.src === x));
  else for (const s of free) if (!phSel.includes(s.src)) phSel.push(s.src);
  refreshSamplePane();
}
function updatePhotoFoot() {
  const n = phSel.length;
  $('#ph-count').textContent = `えらんだ写真：${n}枚（タップした順に、最後に入ります）`;
  $('#ph-add').textContent = `えらんだ ${n} 枚を足す`;
  $('#ph-add').disabled = n === 0;
}

/** 見本の写真の asset を作る（同じ写真は、同じ assetId のまま使う） */
function ensureSampleAsset(s) {
  let id = sampleAssetId(s.src);
  const a = doc.assets[id];
  if (a && a.src !== s.src) id = uid('a-');
  if (!doc.assets[id]) {
    doc.assets[id] = { kind: 'image', mime: 'image/jpeg', name: s.src.split('/').pop(), width: s.width, height: s.height, src: s.src };
  }
  return id;
}
/** 見本の写真を、歩く順の最後に足す（同じ写真を2回入れない） */
function addSamples(srcs) {
  let n = 0;
  for (const src of srcs) {
    const s = PANO_SAMPLES.find((x) => x.src === src);
    if (!s || srcPos(src) >= 0) continue;
    const id = ensureSampleAsset(s);
    if (photos().some((p) => p.assetId === id)) continue;
    photos().push({ assetId: id, name: '' });
    n++;
  }
  if (n) { changed(); renderStep1(); toast(`写真を ${n} 枚、足しました。`); }
  return n;
}

/** この iPad の写真・ファイルを、1枚ずつ順に取り込む（iPad のメモリのため、同時には変換しない） */
async function runImport(files) {
  if (!files.length || importing || !doc) return;
  importing = true; importStop = false;
  const ol = $('#ph-progress');
  const rows = files.map((f) => el('li', {}, `${f.name}　待っています`));
  ol.replaceChildren(...rows);
  $('#ph-stop').hidden = false;
  $('#ph-cancel').textContent = 'とじる';
  let remembered = null;
  // 魚眼2枚かどうかを何回も聞かれないよう、答えを覚えて「さっきと同じにする」を足す
  const ask = async (title, msg, choices) => {
    const ch = remembered ? [{ label: `さっきと同じにする（${(choices.find((c) => c.value === remembered) || {}).label || ''}）`, value: remembered }, ...choices] : choices;
    const v = await askChoice(title, msg, ch);
    if (v) remembered = v;
    return v;
  };
  let added = 0;
  for (let i = 0; i < files.length; i++) {
    if (importStop) { for (let k = i; k < files.length; k++) rows[k].textContent = `${files[k].name}　取り込みをやめました`; break; }
    const f = files[i];
    const say = (m) => { rows[i].textContent = `${f.name}　${m}`; };
    try {
      const { asset, warning } = await importImageFile(f, 'pano', { ask, onStatus: say });
      if (!doc) break;   // 取り込みの途中で、画面を閉じた
      const id = uid('a-');
      doc.assets[id] = asset;
      photos().push({ assetId: id, name: '' });
      added++;
      changed(); renderStep1();
      say(`済${asset.convertedFrom ? '（魚眼2枚 → 360度に変えました）' : ''}${warning ? `　※${warning}` : ''}`);
    } catch (e) {
      say(`読めませんでした：${e && e.message ? e.message : '不明なエラー'}`);
    }
  }
  importing = false;
  $('#ph-stop').hidden = true;
  return added;
}

function bindPhotoDialog() {
  const dlg = $('#dlg-photos');
  $('#ph-cancel').onclick = () => { if (importing) importStop = true; dlg.close(); };
  dlg.addEventListener('cancel', () => { if (importing) importStop = true; });
  $('#ph-tab-sample').onclick = () => setPhotoTab('sample');
  $('#ph-tab-file').onclick = () => setPhotoTab('file');
  $('#ph-add').onclick = () => { addSamples(phSel); dlg.close(); };
  $('#ph-choose').onclick = () => { const i = $('#file-photos'); i.value = ''; i.click(); };
  $('#file-photos').onchange = (e) => runImport([...(e.target.files || [])]);
  $('#ph-stop').onclick = () => { importStop = true; };
}

// ============================================================
// 360度ビュー（ステップ②③で共通）
// ============================================================
async function getViewer() {
  if (viewer) return viewer;
  // three.js を使うのは360度ビューだけ。lib/ に無い場合も、ほかの画面は動くようにここで読みこむ
  const { PanoViewer } = await import('./viewer.js');
  viewer = new PanoViewer($('#st-host'), { onTap: onStageTap });
  return viewer;
}
function closeViewer() {
  enterToken++;
  if (panoUi) panoUi.exit();
  if (viewer) viewer.close();
  viewerSig = '';
  sel = null;
}
function stageMsg(text, ms) {
  const m = $('#st-msg');
  m.textContent = text; m.hidden = !text;
  if (text && ms) setTimeout(() => { if (m.textContent === text) m.hidden = true; }, ms);
}

const curIndex = () => (viewer && viewer.running ? viewer.index : ui.index);

function viewerHooks(ids, startIndex) {
  return {
    ids, links: links(), startIndex,
    onArrow: ui.step === 2 ? onArrowTap : onWalkArrow,
    onArrowMove,
    onIndex: onViewerIndex,
    onLoading: onViewerLoading,
    onError: () => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000),
  };
}

async function enterViewer() {
  const my = ++enterToken;
  const ids = usableIds();
  const n = ids.length;
  const step = ui.step;
  const empty = n < 2;
  $('#s2-empty').hidden = !empty;
  $('#view-main').hidden = empty;
  if (empty) {
    if (viewer) viewer.close();
    viewerSig = '';
    $('#s2-empty-text').replaceChildren(el('b', {}, '写真が2枚いるよ。'), '矢印は、写真と写真をつなぐものです。');
    return;
  }
  $('#s2-bottom').hidden = step !== 2;
  $('#s3-bottom').hidden = step !== 3;
  $('#s2-arrows-row').hidden = step !== 2;
  $('#s2-progress').hidden = step !== 2;
  $('#chk-back').checked = !!ui.back;
  panoUi.setGyroButton(false);
  $('#s3-setview').hidden = true;
  buildStrip(ids);
  ui.index = Math.max(0, Math.min(ui.index | 0, n - 1));
  const idx = ui.index;
  let v;
  try { v = await getViewer(); } catch (e) {
    const missing = /Failed to fetch|dynamically imported|Importing a module|module/i.test(String(e && e.message));
    guide('360度ビューを開けませんでした', missing ? 'lib/three.module.min.js が見つかりません。先生に知らせてね。' : (e.message || '写真を読みこめませんでした。'));
    return;
  }
  if (my !== enterToken) return;
  const sig = ids.join('|');
  const hooks = viewerHooks(ids, idx);
  try {
    if (v.running && viewerSig === sig) {
      // ②と③の行き来：写真は開いたまま、動きだけ入れかえる
      v.onArrow = hooks.onArrow; v.onArrowMove = hooks.onArrowMove; v.onIndex = hooks.onIndex;
      v.onLoading = hooks.onLoading; v.onError = hooks.onError;
      v.setLinks(links()); v.setSelected(null); v.setDraggable(null);
      if (v.index !== idx) await v.go(idx - v.index);
    } else {
      viewerSig = sig;
      await v.open(ids.map(assetUrl), doc.tour.initialView, hooks);
    }
  } catch (e) {
    if (my !== enterToken) return;
    viewerSig = '';
    guide('ストリートビューを開けませんでした', (e && e.message) || '写真を読みこめませんでした。');
    return;
  }
  if (my !== enterToken) return;
  updateViewUi();
}

function onViewerIndex(i) {
  ui.index = i; saveUi();
  const ids = usableIds();
  if (sel && sel.from !== ids[i]) select(null);
  updateViewUi();
}
function onViewerLoading(on) {
  $('#st-loading').hidden = !on;
  if (on) return;
  updateViewUi();
  if (ui.step === 3 && viewer && !viewer.arrows.length) {
    stageMsg(walkMode ? 'この写真には矢印がありません。「まえの写真」「つぎの写真」で動けます。'
      : 'この写真には矢印がありません。「この写真の矢印を直す」で置けます', 4000);
  } else if ($('#st-msg').textContent.startsWith('この写真には矢印がありません')) stageMsg('');
}

function updateViewUi() {
  if (!doc || !viewer || $('#view-panel').hidden) return;
  const ids = usableIds();
  const n = ids.length;
  if (n < 2) return;
  const i = Math.max(0, Math.min(viewer.index, n - 1));
  const name = photoName(ids[i]);
  $('#s2-counter').textContent = `${i + 1} / ${n}${name ? `　${name}` : ''}`;
  if (ui.step === 2) updateStep2Ui(ids, i);
  else {
    $('#s3-prev').disabled = i <= 0;
    $('#s3-next').disabled = i >= n - 1;
    $('#s3-setview').hidden = walkMode || i !== 0;
  }
  refreshChrome();
}

// ============================================================
// ステップ② 矢印をおく
// ============================================================
function buildStrip(ids) {
  const strip = $('#s2-strip');
  strip.replaceChildren(...ids.map((id, j) => {
    const img = el('img', { alt: '', draggable: 'false' });
    setThumb(img, id);
    return el('button', { class: 'st-thumb', type: 'button', 'data-index': String(j), 'aria-label': `${j + 1}枚目の写真に移る`,
      onclick: () => gotoPhoto(j) },
      img, el('span', { class: 'st-thumb-no' }, String(j + 1)), el('span', { class: 'st-thumb-mark' }));
  }));
}
function gotoPhoto(j) {
  if (!viewer || !viewer.running) return;
  viewer.go(j - viewer.index).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000));
}

function updateStep2Ui(ids, i) {
  const here = ids[i];
  const have = ids.filter((id) => arrowCount(id, ids) > 0).length;
  $('#s2-progress').textContent = have === ids.length ? '全部の写真に矢印があります' : `矢印あり ${have} / ${ids.length} 枚`;
  // この写真の矢印
  const mine = arrowsFrom(links(), here, ids);
  const box = $('#s2-arrows');
  if (!mine.length) box.replaceChildren(el('span', { class: 'muted' }, 'まだありません'));
  else box.replaceChildren(...mine.map((l) => el('button', {
    class: 'btn st-arrowbtn', type: 'button', 'aria-pressed': String(l === sel),
    onclick: () => { viewer.lookAtLink(l); select(l); },
  }, `${l.label || '名前なし'} → ${ids.indexOf(l.to) + 1}枚目`)));
  // 写真の帯
  for (const b of $$('.st-thumb', $('#s2-strip'))) {
    const j = Number(b.dataset.index);
    if (j === i) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    const has = arrowCount(ids[j], ids) > 0;
    $('.st-thumb-mark', b).textContent = has ? '✓' : 'なし';
    b.classList.toggle('none', !has);
  }
  $('#s2-prev').disabled = i <= 0;
  // 主ボタン
  $('#s2-main').textContent = i < ids.length - 1 ? `つぎの写真へ ▶（${i + 2} / ${ids.length}）` : '③ 歩いてみる へ進む ▶';
  // 選んだ矢印の帯
  $('#s2-normal').hidden = !!sel;
  $('#s2-opts').hidden = !!sel;
  $('#s2-selected').hidden = !sel;
  if (sel) {
    $('#s2-sel-text').textContent = `選んだ矢印「${sel.label || '名前なし'}」の行き先：`;
    const toIdx = ids.indexOf(sel.to);
    $('#s2-dest').replaceChildren(...ids.map((id, j) => {
      if (j === i) return null;   // いまの写真は行き先に出さない
      const img = el('img', { alt: '', draggable: 'false' });
      setThumb(img, id);
      return el('button', { class: 'st-thumb', type: 'button', 'data-index': String(j), 'aria-current': j === toIdx ? 'true' : false,
        'aria-label': `${j + 1}枚目を行き先にする`, onclick: () => changeDest(j) },
        img, el('span', { class: 'st-thumb-no' }, String(j + 1)));
    }).filter(Boolean));
  }
  updateCoach();
}

function updateCoach() {
  const show = ui.step === 2 && !ui.coached && !sel && links().filter(linkValid).length === 0 && !$('#view-panel').hidden;
  $('#st-coach').hidden = !show;
}
function dismissCoach() {
  if (ui.coached) return;
  ui.coached = true; saveUi();
  $('#st-coach').hidden = true;
}

function select(link) {
  sel = link || null;
  if (viewer) { viewer.setSelected(sel); viewer.setDraggable(sel); }
  updateViewUi();
  refreshChrome();
}

function onArrowTap(link) { select(link); }
/** ステップ③：矢印をタップして進む。1回でも進めたら③に ✓ */
function onWalkArrow(link) {
  viewer.goToId(link.to).then(() => {
    if (!ui.walked) { ui.walked = true; saveUi(); refreshChrome(); }
  }).catch(() => stageMsg('写真を読みこめませんでした。もう一度、矢印をタップしてみてね。', 4000));
}
/** 写真の矢印のない所をタップ：選んでいなければ矢印を置く／選んでいれば選ぶのをやめるだけ */
function onStageTap(cx, cy) {
  if (ui.step !== 2 || walkMode || !viewer) return;
  if (sel) { select(null); return; }
  const q = viewer.screenToYawPitch(cx, cy);
  if (q) placeArrow(q.yaw, q.pitch);
}
function onArrowMove(link, final) {
  link.yaw = wrapYaw(link.yaw);
  link.pitch = clampPitch(link.pitch);
  if (final) { changed(); updateViewUi(); }
}

const restoreLinks = (snap) => { links().splice(0, links().length, ...clone(snap)); };

/** いまの写真に矢印を置く。行き先は決まりで自動（pickDest）。帰りの矢印は、ui.back がオンのとき（すでにあれば触らない） */
function placeArrow(yaw, pitch) {
  if (!viewer || !viewer.running) return;
  const ids = usableIds();
  const i = viewer.index;
  const dest = pickDest(ids, links(), i);
  if (dest == null) {
    stageMsg('この写真からは、全部の写真へ矢印があります。矢印をタップすると、行き先を変えられます', 6000);
    return;
  }
  const snap = clone(links());
  const link = putLink(links(), { from: ids[i], to: ids[dest], yaw: wrapYaw(yaw), pitch: clampPitch(pitch), label: defaultLabel(i, dest), labelAuto: true });
  const back = ui.back ? putBackLink(links(), ids, link) : null;
  viewer.setLinks(links());
  select(link);
  dismissCoach();
  changed();
  toast(`矢印を置きました（${dest + 1}枚目へ）。${back ? '帰りの矢印も置きました。' : ''}`, {
    undo: () => { restoreLinks(snap); select(null); if (viewer) viewer.setLinks(links()); changed(); updateViewUi(); },
  });
}

async function changeDest(j) {
  const ids = usableIds();
  if (!sel || !viewer) return;
  const to = ids[j];
  if (to === sel.to) return;
  const dup = links().find((l) => l !== sel && linkValid(l) && l.from === sel.from && l.to === to);
  if (dup) {
    const ok = await askChoice(`${j + 1}枚目へは、もう矢印があります`, 'その矢印を選びますか？',
      [{ label: 'その矢印を選ぶ', value: true }, { label: 'やめる', value: null }]);
    if (ok) { viewer.lookAtLink(dup); select(dup); }
    return;
  }
  const i = ids.indexOf(sel.from);
  sel.to = to;
  if (sel.labelAuto === true) sel.label = defaultLabel(i, j);
  viewer.setLinks(links()); viewer.setSelected(sel);
  changed(); updateViewUi();
}

function deleteSelected() {
  if (!sel) return;
  const gone = sel;
  const snap = clone(links());
  links().splice(0, links().length, ...links().filter((l) => l !== gone));
  select(null);
  viewer.setLinks(links());
  changed();
  toast('矢印を消しました', { undo: () => { restoreLinks(snap); select(null); if (viewer) viewer.setLinks(links()); changed(); updateViewUi(); } });
}

async function renameSelected() {
  if (!sel) return;
  const link = sel;
  const ids = usableIds();
  const destName = photoName(link.to);
  const extras = destName ? [{ label: `写真の名前にする（${destName}）`, value: destName }] : [];
  const r = await askText('矢印の名前を変える', '矢印の下に出る名前です（20文字まで）。', link.label || '', 'この名前にする', extras);
  if (r == null) return;
  link.label = (typeof r === 'object' ? r.extra : r).trim().slice(0, 20);
  delete link.labelAuto;   // 自分で付けた名前は、並べかえても変えない
  viewer.setLinks(links()); viewer.setSelected(link);
  changed(); updateViewUi();
}

// ============================================================
// ステップ③ 歩いてみる
// ============================================================
async function walkToStart() {
  if (!viewer || !viewer.running) return;
  try { await viewer.go(0 - viewer.index); } catch (_) { stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000); return; }
  viewer.setView(doc.tour.initialView);
}

// ============================================================
// ステップ④ 保存する
// ============================================================
function renderStep4() {
  $('#doc-title').value = doc.title || '';
  $('#doc-author').value = doc.author || '';
  const ids = usableIds();
  const nl = links().filter((l) => linkValid(l) && photos().some((p) => p.assetId === l.from) && photos().some((p) => p.assetId === l.to)).length;
  const miss = ids.length >= 2 ? missingIds().length : 0;
  $('#s4-sum1').textContent = `写真 ${photos().length} 枚 ／ 矢印 ${nl} こ ／ 矢印が無い写真 ${miss} 枚`;
  const imp = photos().map((p) => doc.assets[p.assetId]).filter((a) => a && a.data);
  const bytes = imp.reduce((s, a) => s + a.data.length, 0);
  $('#s4-sum2').textContent = imp.length ? `取り込んだ写真 ${imp.length} 枚（約 ${Math.max(1, Math.round(bytes / 1048576))} MB）` : '取り込んだ写真はありません（見本の写真だけ）';
  $('#s4-warn').hidden = !!ui.exported;
}

// ============================================================
// つなぎ合わせ・起動
// ============================================================
/** コースの写真を歩く順に並べた、新しい文書を作る（名前は写真バンクの名前） */
function newCourseDoc(course) {
  const d = newSvDoc();
  d.title = course.title;
  d.courseId = course.id;   // ①の見出しを出すための印。写真の並びとは別
  const prev = doc; doc = d;   // ensureSampleAsset は doc.assets に書くので、作っている間だけ差しかえる
  try {
    for (const { sample } of courseItems(course)) {
      d.tour.photos.push({ assetId: ensureSampleAsset(sample), name: sample.name });
    }
  } finally { doc = prev; }
  return d;
}

function bindStart() {
  $('#btn-course').onclick = async () => {
    const course = startCourse();
    if (!course) return;
    if (!(await okToReplaceAutosave('コースで始める'))) return;   // 誤タップで作品が消えないよう確かめる
    openDoc(newCourseDoc(course), { step: 1 });
    scheduleSave(); saveUi();
  };
  $('#btn-new').onclick = async () => {
    if (!(await okToReplaceAutosave('新しくつくる'))) return;   // 誤タップで作品が消えないよう確かめる
    openDoc(newSvDoc(), { step: 1 });
    scheduleSave(); saveUi();
  };
  $('#btn-open-file').onclick = () => { const i = $('#file-json'); i.value = ''; i.click(); };
  $('#file-json').onchange = (e) => { const f = e.target.files && e.target.files[0]; if (f) openJsonFile(f); };
  $('#btn-open-local').onclick = async () => {
    try {
      const cur = await idbGet('current');
      if (!cur) { $('#start-msg').textContent = '自動保存のデータが見つかりませんでした。'; refreshLocalButton(); return; }
      const d = acceptSvDoc(cur);
      let u = {};
      try { u = (await idbGet('ui')) || {}; } catch (_) { /* 画面の状態が読めなくても、続きから開ける */ }
      openDoc(d, { step: clampStep(u.step), index: u.index | 0, back: u.back !== false, coached: !!u.coached, walked: !!u.walked, exported: !!u.exported });
    } catch (e) {
      $('#start-msg').textContent = '自動保存のデータを開けませんでした。' + (e && e.message ? e.message : '');
    }
  };
  $('#btn-walk').onclick = () => startWalk(true);
  $('#btn-copy-sample').onclick = copySampleAndEdit;
  $('#s3-copy').onclick = copySampleAndEdit;
}

function bindEdit() {
  $('#st-home').onclick = goHome;
  for (const b of $$('.st-tab')) b.onclick = () => requestStep(Number(b.dataset.step));

  // ①
  $('#s1-add-sample').onclick = () => openPhotoDialog('sample');
  $('#s1-add-file').onclick = () => openPhotoDialog('file');
  $('#s1-practice').onclick = () => { addSamples(practiceSamples().map((s) => s.src)); };
  $('#s1-title').oninput = (e) => { doc.title = e.target.value; changed(); };
  $('#s1-main').onclick = () => { if (photos().length < 2) openPhotoDialog('sample'); else requestStep(2); };
  $('#s1-more').onclick = () => openPhotoDialog('sample');
  bindReorder();
  bindPhotoDialog();

  // ②
  $('#s2-prev').onclick = () => { if (viewer) viewer.go(-1).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000)); };
  $('#chk-back').onchange = (e) => { ui.back = e.target.checked; saveUi(); };
  $('#s2-center').onclick = () => {
    if (!viewer) return;
    if (sel) { select(null); return; }
    const v = viewer.getView();
    placeArrow(v.yaw, v.pitch);
  };
  $('#s2-main').onclick = () => {
    const n = usableIds().length;
    if (viewer && viewer.index < n - 1) viewer.go(1).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000));
    else requestStep(3);
  };
  $('#s2-del').onclick = deleteSelected;
  $('#s2-rename').onclick = renameSelected;
  $('#s2-unsel').onclick = () => select(null);
  $('#s2-empty-go').onclick = () => showStep(1);

  // ③
  $('#s3-gyro').onclick = () => { panoUi.toggleGyro(); };   // 注意：iOS の許可ダイアログは、押した直後に呼ばないと出ない
  $('#s3-start').onclick = walkToStart;
  $('#s3-fix').onclick = () => { ui.index = curIndex(); showStep(2); };
  $('#s3-setview').onclick = () => {
    if (!viewer) return;
    doc.tour.initialView = viewer.getView();
    changed(); toast('この向きで始まるようにしました。');
  };
  $('#s3-prev').onclick = () => { if (viewer) viewer.go(-1).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000)); };
  $('#s3-next').onclick = () => { if (viewer) viewer.go(1).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000)); };
  $('#s3-main').onclick = () => requestStep(4);

  // ④
  $('#doc-title').oninput = (e) => { doc.title = e.target.value; changed(); renderStep4Warn(); };
  $('#doc-author').oninput = (e) => { doc.author = e.target.value; changed(); renderStep4Warn(); };
  $('#s4-main').onclick = exportDoc;
}
function renderStep4Warn() { $('#s4-warn').hidden = !!ui.exported; }

async function init() {
  panoUi = createPanoUi({
    root: $('#screen-edit'), host: $('#st-host'), xBtn: $('#st-x'), hintEl: $('#st-hint'), gyroBtn: $('#s3-gyro'),
    getViewer: () => viewer, onMessage: stageMsg,
  });
  bindStart();
  bindEdit();
  if (TEST) window.__sv = { doc: () => doc, viewer: () => viewer, ui: () => ui };   // 試験のためだけ（ふつうの URL では出さない）

  // 1枚版（ひとつの HTML）では、地図ツールのページへのリンクが切れるので出さない
  if (window.__SINGLE_FILE) $('#link-map').parentElement.hidden = true;
  // 見本をコピーして直す：つくる用ページだけ。1枚版（写真3枚）・体験用では出さない
  $('#btn-copy-sample').hidden = !SV_EDIT || !!window.__SINGLE_FILE;

  if (!SV_EDIT || PARAMS.get('walk') === 'sample') {
    startWalk(false);   // 体験用ページ：はじめの画面を出さずに、見本をすぐ歩けるようにする
  } else {
    // 端末の空きが少ないとき、ブラウザが自動保存を消さないよう頼む（許可されなくても動く）
    try { if (AUTOSAVE && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) { /* 無視 */ }
    // 「帰りの矢印」「最初の案内を出したか」は、前に使ったときの状態を引きつぐ
    try {
      const u = AUTOSAVE ? await idbGet('ui') : null;
      if (u) ui = { ...ui, back: u.back !== false, coached: !!u.coached };
    } catch (_) { /* 無視 */ }
    showStart();
  }

  // オフライン用（https か localhost のときだけ）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
