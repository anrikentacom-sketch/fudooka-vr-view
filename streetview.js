// streetview.js：「ストリートビューをつくる」専用ページの動き。
// 4つのステップ（①写真をならべる → ②矢印をおく → ③歩いてみる → ④保存する）と、自動保存・取り消し。
// データの関数は svcore.js、360度ビューは viewer.js、傾き・没入表示は panoui.js、画像の取り込みは imageimport.js。
// 設計：結果/ストリートビュー_UX設計.md
import { SV_FORMAT, SV_VERSION, newSvDoc, acceptSvDoc, checkSvDoc, isNewerVersion, pruneAssets, metaOf, uid, nowIso, linkValid, arrowsFrom, defaultLabel, relabelAuto, pickDest, putLink, putBackLink, movePhoto, removePhoto, wrapYaw, clampPitch,
  arriveOf, arriveHow, forwardArrive, refreshForwardArrives, photoViewOf, hasPhotoView, setPhotoView, replacePhoto, inspectTour,
  planOf, posOf, setPos, planProgress, nextUnplaced, planLines, northOf, fanBearing,
  fixNum, photoSettings, applyPhotoSettings } from './svcore.js';
import { PANO_SAMPLES, PLAN_SAMPLES, COURSES, courseItems, courseComplete, courseStopOf, practiceSamples, sampleAssetId, planAssetId } from './photobank.js';
import { importImageFile } from './imageimport.js';
import { createPanoUi } from './panoui.js';
import { MapView } from './map.js';
import { copyLinkFlow, countImported, readHashParam, unpackParam } from './sharelink.js';

const $ =(s, r = document) => r.querySelector(s);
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
// s1mode：①の見せ方（'list' 一覧／'plan' 地図に置く）。minimap：③のミニマップ（'show'／'hidden'）。planLines：地図の線（'order' 番号の順／'arrows' 矢印のつながり）。planCoached：「撮った場所をタップ」の案内を出したか
const defaultUi = () => ({ step: 1, index: 0, back: true, coached: false, walked: false, exported: false, s1mode: 'list', minimap: 'show', planLines: 'order', planCoached: false, nums: 'hidden' });   // nums：向きの数値の帯（'show'／'hidden'）
let ui = defaultUi();            // この iPad に覚えておく画面の状態（自動保存の 'ui'）
let walkMode = false;            // 見本を歩くだけ（つくる機能なし・自動保存なし）
let walkFromStart = false;       // はじめの画面のボタンから入った（URL の ?walk=sample ではない）
let walkLinkDoc = null;          // リンク（#w=）で開いた作品。「歩く」画面で見ているとき、コピーして直す元になる
let sel = null;                  // ステップ②で選んでいる矢印
let viewer = null, viewerSig = '', enterToken = 0;
let panoUi = null;
let askedMissingKey = '';        // 「矢印が無い写真があります」を、同じ内容では1回しか聞かない
let pick = null;                 // ②「向きをえらぶ…」のモード中：{ link, fromIndex, before }。そうでなければ null
let previewViewer = null;        // ①の拡大の窓の360度ビュー（初めて開いたときに作って使い回す）
let autoTimer = null;            // ③「自動で歩く」のタイマー
let endTimer = null;             // ③「ここが最後の写真です」を消すタイマー
const ARROW_SCALE = { small: 0.7, medium: 1, large: 1.4 };
let planMap = null;              // ①「地図に置く」の地図（MapView）
let planSel = null;              // ①の地図で選んでいる写真（assetId）
let planMoving = false;          // 「この場所を動かす」を押したあと、地図のタップを待っている
let planDrag = null;             // 丸をなぞっている間の { id, snap }
let planNote = '', planNoteTimer = null;   // 「やること」の行に4秒だけ出す案内
let mm = null;                   // ③のミニマップ（MapView）
let mmBig = false, mmSig = '', fanTimer = null;
let planFitSig = '';             // ①の地図を、どの図で「置いた丸が見える範囲」に合わせたか（地図を開くたびに合わせなおす）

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
    stashAndPrune(d);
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
  if (!AUTOSAVE) return null;   // 歩く画面（walkMode）でも読む：「コピーして直す」が、いまの自動保存を確かめずに上書きしないように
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
  $('#s4-dl-note').hidden = false;   // ダウンロードできたかはページから分からないので、案内を常に出す
}

// ---- JSON をコピーする／文字で見る（ダウンロードが止められる場所用） ----
/** 軽い版：配置と矢印だけ（見本の src 参照は残し、取り込み写真の data は外す）。重い版：まるごと */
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
    askChoice, notify: (t) => toast(t, { ms: 5000 }),
  }).catch(() => { guide('リンクをつくれませんでした', 'もう一度ためしてね。だめなときは「ファイルにも残す」を使ってね。'); });
}

/** URL の # 以下（#w= か #j=）の作品を読む。無ければ null。壊れていれば { error } */
async function readLinkDoc() {
  const p = readHashParam();
  if (!p) return null;
  try {
    const raw = await unpackParam(p);
    const bad = checkSvDoc(raw);
    if (bad) throw new Error(raw && raw.format && raw.format !== SV_FORMAT ? 'このリンクは「ストリートビュー」の作品ではありません。地図の作品のリンクは、地図のページで開いてね。' : 'リンクが短すぎるか、壊れています。もう一度リンクをコピーして、開きなおしてね。');
    return { doc: acceptSvDoc(raw) };
  } catch (e) {
    return { error: (e && e.message) || 'リンクが短すぎるか、壊れています。' };
  }
}
function jxShowText() {
  const view = $('#jx-view'), ta = $('#jx-text');
  const heavy = $('#jx-heavy').checked;
  const s = jxPhoto ? jxPhoto.text : jsonText(heavy);   // 写真1枚ぶんのコピーに失敗したときは、その文字を出す
  ta.value = s;
  $('#jx-size small').textContent = jxPhoto ? `${jxPhoto.i + 1}枚目の設定だけ（写真1枚ぶん）：約 ${Math.max(1, Math.round(s.length / 1024))} KB`
    : `${heavy ? '写真も入れた版' : '写真は入れない版（配置と矢印だけ）'}：約 ${s.length >= 1048576 ? (s.length / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(s.length / 1024)) + ' KB'}`;
  view.hidden = false;
  $('#jx-show').setAttribute('aria-expanded', 'true');
  return s;
}
function jxSelectAll() { const ta = $('#jx-text'); ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); }
function jxMsg(t) { const m = $('#jx-msg'); m.textContent = t; m.hidden = !t; }
async function jxCopy() {
  if (!doc) return;
  jxPhoto = null;   // 「全部をコピー」は、いつも全部
  if (!$('#jx-view').hidden) jxShowText();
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
    if (!$('#jx-view').hidden) { $('#jx-view').hidden = true; $('#jx-show').setAttribute('aria-expanded', 'false'); jxPhoto = null; return; }
    jxPhoto = null;
    jxShowText(); jxSelectAll();
  };
  $('#jx-heavy').onchange = () => { jxPhoto = null; jxShowText(); jxSelectAll(); };
  $('#jx-text').addEventListener('click', jxSelectAll);
  $('#jx-text').addEventListener('focus', () => $('#jx-text').select());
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

// ============================================================
// 数値の表示と、打って直す（向き yaw・pitch・fov／矢印／地図の位置／北合わせ）
// ============================================================
const NUM_LABEL = { yaw: '左右の向き（yaw）', pitch: '上下の向き（pitch）', fov: 'ひろがり（fov）', x: '横の位置（x）', y: '縦の位置（y）', north: '北合わせ（north）' };
const NUM_KIND = { yaw: 'yaw', pitch: 'pitch', fov: 'fov', x: 'pos', y: 'pos', north: 'yaw' };
const RANGE_TEXT = { yaw: '−180〜180', pitch: '−90〜90', fov: '30〜120', pos: '0〜1' };

/** 数を打つ欄（number）。打ち終わったら（change）範囲に直して欄に入れ、直したときは「範囲に直しました」を3.5秒出し、onCommit(値) を呼ぶ。
 *  node.set(値) で外から値を入れる（打っている最中の欄は書きかえない） */
function numField({ name, label, aria, placeholder = '', onCommit, bare = false }) {
  const kind = NUM_KIND[name];
  // inputmode は付けない：iPad の「小数用」キーパッドにはマイナス（−）が無く、向きの負の数が打てなくなるため
  const input = el('input', { type: 'number', step: 'any', class: 'num-in', 'data-num': name, 'aria-label': aria || label || NUM_LABEL[name], placeholder, autocomplete: 'off' });
  const note = el('small', { class: 'num-fix', role: 'status', hidden: true });
  const node = el('label', { class: 'numf' + (bare ? ' bare' : '') }, bare ? null : el('span', { class: 'numf-lbl' }, label || NUM_LABEL[name]), input, note);
  let cur = null, t = null;
  const say = (text) => { note.textContent = text; note.hidden = false; clearTimeout(t); t = setTimeout(() => { note.hidden = true; }, 3500); };
  node.set = (v) => {
    cur = (typeof v === 'number' && isFinite(v)) ? v : null;
    if (document.activeElement === input) return;
    input.value = cur == null ? '' : String(cur);
  };
  input.addEventListener('change', () => {
    const r = fixNum(kind, input.valueAsNumber);   // 空・文字だと NaN → もとの値にもどす
    if (!r) { input.value = cur == null ? '' : String(cur); return; }
    input.value = String(r.value); cur = r.value;
    if (r.fixed) say(`範囲に直しました（${RANGE_TEXT[kind]}）`);
    onCommit(r.value, say);
  });
  node.say = say; node.input = input;
  return node;
}

// ---- 向きの帯（いまの向き yaw・pitch・fov）：②③の写真の左下と、①の拡大の窓。回すとすぐ変わる。打つと、その向きを向く ----
const huds = [];
function buildHud(box, getViewer, isOpen) {
  const apply = (k) => (v) => {
    const vw = getViewer();
    if (!vw || !vw.running) return;
    vw.setView({ ...vw.getView(), [k]: v });
  };
  const f = {
    yaw: numField({ name: 'yaw', aria: 'いまの左右の向き（yaw）', onCommit: apply('yaw') }),
    pitch: numField({ name: 'pitch', aria: 'いまの上下の向き（pitch）', onCommit: apply('pitch') }),
    fov: numField({ name: 'fov', aria: 'いまのひろがり（fov）', onCommit: apply('fov') }),
  };
  const body = el('div', { class: 'nums-body' }, el('span', { class: 'nums-title' }, 'いまの向き'), f.yaw, f.pitch, f.fov);
  const toggle = el('button', { class: 'btn nums-toggle', type: 'button', 'aria-expanded': 'false' }, '数値を見る');
  toggle.onclick = () => { ui.nums = ui.nums === 'hidden' ? 'show' : 'hidden'; saveUi(); renderHuds(); };
  box.replaceChildren(body, toggle);
  huds.push({ box, body, toggle, f, getViewer, isOpen });
}
function renderHuds() {
  for (const h of huds) {
    const vw = h.getViewer();
    const open = SV_EDIT && !!doc && h.isOpen() && !!vw && vw.running;
    h.box.hidden = !open;
    if (!open) continue;
    const off = ui.nums === 'hidden';
    h.box.classList.toggle('off', off);
    h.body.hidden = off;
    h.toggle.textContent = off ? '数値を見る' : '数値をかくす';
    h.toggle.setAttribute('aria-expanded', String(!off));
    if (off) continue;
    const v = vw.getView();
    h.f.yaw.set(wrapYaw(v.yaw)); h.f.pitch.set(v.pitch); h.f.fov.set(v.fov);
  }
}
function initHuds() {
  if (!SV_EDIT) return;   // 体験用ページは、見るだけなので数値は出さない
  buildHud($('#nums-stage'), () => viewer, () => !$('#view-panel').hidden && ui.step >= 2 && ui.step <= 3);
  buildHud($('#nums-pv'), () => previewViewer, () => $('#dlg-preview').open);
  setInterval(renderHuds, 100);
}

// ---- 写真1枚ぶんの設定：コピー・貼りつけ ----
let jxPhoto = null;   // 「文字で見る」に出している、写真1枚ぶんの設定（コピーできなかったとき）
const saySmart = (text, undo) => { if ($('#dlg-preview').open) previewNote(text, undo); else toast(text, undo ? { undo } : {}); };
async function copyPhoto(i) {
  const p = photos()[i];
  if (!doc || !p) return;
  const text = JSON.stringify(photoSettings(doc, p.assetId), null, 1);
  try {
    await navigator.clipboard.writeText(text);
    saySmart(`${i + 1}枚目の設定をコピーしました`);
  } catch (_) {   // コピーが止められた：④の「文字で見る」の欄に出す
    closePreview();
    showStep(4);
    jxPhoto = { text, i };
    jxShowText(); jxSelectAll();
    jxMsg(`${i + 1}枚目の設定をコピーできませんでした。下の文字を長押ししてコピーしてね`);
    $('#jx-view').scrollIntoView({ block: 'nearest' });
  }
}
function copyCurrentPhoto() {
  if (!viewer || !viewer.running) return;
  const k = photos().findIndex((p) => p.assetId === usableIds()[viewer.index]);
  if (k >= 0) copyPhoto(k);
}
function openPaste() {
  if (!doc) return;
  $('#paste-text').value = ''; $('#paste-msg').hidden = true;
  $('#dlg-paste').showModal();
  $('#paste-text').focus();
}
function doPaste() {
  const snap = snapTour();
  const r = applyPhotoSettings(doc, $('#paste-text').value);
  if (!r.ok) { const m = $('#paste-msg'); m.textContent = r.message; m.hidden = false; return; }
  $('#dlg-paste').close();
  changed('paste');
  if (ui.step === 4) renderStep4(); else renderStep1();
  toast(`${r.index}枚目の設定を読みこみました。${r.notes.length ? r.notes.join('。') + '。' : ''}`, { ms: 6000, undo: () => { restoreTour(snap); changed(); if (ui.step === 4) renderStep4(); else renderStep1(); } });
}
function bindPaste() {
  $('#s4-paste').onclick = openPaste;
  $('#paste-cancel').onclick = () => $('#dlg-paste').close();
  $('#paste-ok').onclick = doPaste;
  $('#paste-clip').onclick = async () => {
    try { $('#paste-text').value = await navigator.clipboard.readText(); $('#paste-msg').hidden = true; }
    catch (_) { const m = $('#paste-msg'); m.textContent = '自動では貼りつけられませんでした。上の欄を長押しして「ペースト」してね。'; m.hidden = false; }
  };
}

// ---- ① 写真の行の「くわしく」：その写真の設定の一覧（打って直せる） ----
const openDetail = new Set();   // 「くわしく ▲」で開いている写真（assetId）
const HOW_TEXT = { keep: 'そのまま', forward: '進む向き', pick: 'えらんだ向き' };
function photoDetail(p, i) {
  const id = p.assetId;
  const first = i === 0;
  const upd = [];   // 打ったあと、表の全部の欄を最新の値にそろえる
  const reg = (node, fn) => { upd.push(() => node.set(fn())); return node; };
  const done = (key) => { changed(key); upd.forEach((u) => u()); };
  const noOf = (to) => photos().findIndex((x) => x.assetId === to) + 1;

  // 最初の向き
  const viewNow = () => photoViewOf(doc.tour, id);
  const vf = (k, ph) => reg(numField({ name: k, aria: `${i + 1}枚目の最初の${NUM_LABEL[k]}`, placeholder: ph,
    onCommit: (v) => { const c = viewNow() || { yaw: 0, pitch: 0, fov: 75 }; setPhotoView(doc.tour, id, { ...c, [k]: v }); done('v:' + id); } }), () => (viewNow() ? viewNow()[k] : null));
  const clearView = el('button', { class: 'btn', type: 'button', onclick: () => { delete p.view; done(); }, hidden: first }, '最初の向きを消す');
  const posNow = () => posOf(p);
  const pf = (k) => reg(numField({ name: k, aria: `${i + 1}枚目の地図の${NUM_LABEL[k]}`, placeholder: '未設定',
    onCommit: (v, say) => { const q = posNow(); const n = q || { x: 0.5, y: 0.5 }; n[k] = v; setPos(doc.tour, id, n.x, n.y); if (!q) say('もう一方は 0.5 にしました'); done('pos:' + id); } }), () => (posNow() ? posNow()[k] : null));
  const unplace = el('button', { class: 'btn', type: 'button', onclick: () => { delete p.pos; done(); } }, '地図からはずす');
  const nf = reg(numField({ name: 'north', aria: `${i + 1}枚目の北合わせ（north）`, placeholder: '未設定',
    onCommit: (v) => { p.north = v; done('north:' + id); } }), () => (typeof p.north === 'number' ? p.north : null));
  const clearNorth = el('button', { class: 'btn', type: 'button', onclick: () => { delete p.north; done(); } }, '北合わせを消す');
  const row = (th, ...cells) => el('tr', {}, el('th', { scope: 'row' }, th), el('td', { class: 'dt-cells' }, ...cells));
  const t1 = el('table', { class: 'detail-table' },
    el('tbody', {},
      row(first ? 'スタートの向き（initialView）' : '最初の向き（view）', vf('yaw'), vf('pitch'), vf('fov', '75'), clearView),
      row('平面図の位置（0〜1）', pf('x'), pf('y'), unplace),
      row('北合わせ（north）', nf, clearNorth)));
  upd.push(() => { clearView.hidden = first || !viewNow(); unplace.hidden = !posNow(); clearNorth.hidden = typeof p.north !== 'number'; });

  // 出ていく矢印
  const mine = links().filter((l) => linkValid(l) && l.from === id);
  const rows = mine.map((l) => {
    const arr = () => arriveOf(l);
    const lf = (k, aria) => reg(numField({ name: k, bare: true, aria: `${noOf(l.to)}枚目への矢印の${aria}`,
      onCommit: (v) => { l[k] = v; delete l.recheck; done('l:' + id + l.to); } }), () => l[k]);
    const af = (k, aria) => reg(numField({ name: k, bare: true, aria: `${noOf(l.to)}枚目に着いたときの${aria}`, placeholder: 'なし',
      onCommit: (v) => { const a = arr(); l.arrive = { yaw: a ? a.yaw : 0, pitch: a ? a.pitch : 0, [k]: v, how: 'pick' }; delete l.recheck; done('a:' + id + l.to); } }), () => (arr() ? arr()[k] : null));
    const how = el('td', {}, '');
    upd.push(() => { how.textContent = HOW_TEXT[arriveHow(l)]; });
    return el('tr', {},
      el('th', { scope: 'row' }, `${noOf(l.to)}枚目`, l.label ? el('small', {}, ` ${l.label}`) : null),
      el('td', {}, lf('yaw', '左右の向き（yaw）')), el('td', {}, lf('pitch', '上下の向き（pitch）')),
      el('td', {}, af('yaw', '左右の向き（yaw）')), el('td', {}, af('pitch', '上下の向き（pitch）')), how);
  });
  const t2 = mine.length ? el('div', { class: 'detail-scroll' }, el('table', { class: 'detail-table links' },
    el('thead', {}, el('tr', {},
      el('th', { scope: 'col' }, '行き先'), el('th', { scope: 'col' }, '矢印 左右（yaw）'), el('th', { scope: 'col' }, '矢印 上下（pitch）'),
      el('th', { scope: 'col' }, '着いたとき 左右（yaw）'), el('th', { scope: 'col' }, '着いたとき 上下（pitch）'), el('th', { scope: 'col' }, '方式'))),
    el('tbody', {}, ...rows))) : el('p', { class: 'hint' }, 'この写真から出ていく矢印は、まだありません。');
  upd.forEach((u) => u());
  return el('div', { class: 'photo-detail' }, t1,
    el('p', { class: 'detail-h' }, `出ていく矢印（${mine.length}こ）`), t2,
    el('div', { class: 'detail-actions' },
      el('button', { class: 'btn', type: 'button', onclick: () => copyPhoto(i) }, 'この写真の設定をコピー'),
      el('button', { class: 'btn', type: 'button', onclick: openPaste }, '設定を貼りつけて読みこむ…')));
}

// ---- ② 選んだ矢印の数値（矢印の向き・着いたときの向き） ----
let arrNums = null;
function buildArrowNums() {
  const box = $('#s2-nums');
  const commit = (fn, key) => {
    if (!sel || !doc) return;
    fn(sel); delete sel.recheck;
    if (viewer) { viewer.setLinks(links()); viewer.setSelected(sel); viewer.setDraggable(sel); }
    changed(key); updateViewUi();
  };
  const arr = () => arriveOf(sel);
  const mk = (name, label, aria, get, fn, ph = '') => numField({ name, label, aria, placeholder: ph, onCommit: (v) => commit((l) => fn(l, v), 'arrn') });
  arrNums = {
    yaw: mk('yaw', '矢印の左右（yaw）', '選んだ矢印の左右の向き（yaw）', null, (l, v) => { l.yaw = v; }),
    pitch: mk('pitch', '矢印の上下（pitch）', '選んだ矢印の上下の向き（pitch）', null, (l, v) => { l.pitch = v; }),
    ay: mk('yaw', '着いたとき 左右（yaw）', '着いたときの左右の向き（yaw）', null, (l, v) => { const a = arriveOf(l); l.arrive = { yaw: a ? a.yaw : 0, pitch: a ? a.pitch : 0, how: 'pick', yaw: v }; }, 'そのまま'),
    ap: mk('pitch', '着いたとき 上下（pitch）', '着いたときの上下の向き（pitch）', null, (l, v) => { const a = arriveOf(l); l.arrive = { yaw: a ? a.yaw : 0, pitch: v, how: 'pick' }; }, 'そのまま'),
  };
  const use = el('button', { class: 'btn', type: 'button', onclick: () => {
    if (!viewer || !viewer.running) return;
    const v = viewer.getView();
    commit((l) => { l.yaw = wrapYaw(v.yaw); l.pitch = Math.max(-90, Math.min(90, v.pitch)); }, 'arrn');
  } }, 'この向きを使う');
  use.title = '矢印を、いま見えている向きに動かします';
  use.setAttribute('aria-label', '矢印を、いま見えている向きにする（この向きを使う）');
  box.replaceChildren(
    el('span', { class: 'st-numgrp' }, el('span', { class: 'st-arrows-lbl' }, '矢印の数値：'), arrNums.yaw, arrNums.pitch, use),
    el('span', { class: 'st-numgrp' }, arrNums.ay, arrNums.ap));   // 着いたときの向き（2つを離さない）
}
function refreshArrowNums() {
  if (!arrNums || !sel) return;
  arrNums.yaw.set(sel.yaw); arrNums.pitch.set(sel.pitch);
  const a = arriveOf(sel);
  arrNums.ay.set(a ? a.yaw : null); arrNums.ap.set(a ? a.pitch : null);
}

// ---- ① 地図に置く画面：選んでいる写真の位置（x・y）を打って直す ----
let planPosF = null;
function buildPlanPos() {
  const box = $('#plan-pos');
  const commit = (k) => (v) => {
    const ph = photos().find((p) => p.assetId === planSel), q = ph && posOf(ph);
    if (!ph || !q) return;
    setPos(doc.tour, ph.assetId, k === 'x' ? v : q.x, k === 'y' ? v : q.y);
    changed('pos:' + ph.assetId); renderPlan();
  };
  planPosF = { x: numField({ name: 'x', label: '横の位置（x）', aria: '選んだ写真の横の位置（x、0〜1）', onCommit: commit('x') }), y: numField({ name: 'y', label: '縦の位置（y）', aria: '選んだ写真の縦の位置（y、0〜1）', onCommit: commit('y') }) };
  box.replaceChildren(el('span', { class: 'st-arrows-lbl' }, '地図の位置：'), planPosF.x, planPosF.y);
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
  if ($('#dlg-preview').open) $('#dlg-preview').close();
  walkMode = false; doc = null; walkLinkDoc = null;
  histReset();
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
  ui = { ...defaultUi(), back: ui.back, coached: ui.coached, planCoached: ui.planCoached, nums: ui.nums, ...uiState };
  sel = null; askedMissingKey = '';
  planSel = null; planMoving = false; planDrag = null; planNote = ''; mmSig = ''; planFitSig = '';
  closeViewer();
  histReset();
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
  const fromLink = !!walkLinkDoc;   // リンクで開いた作品をコピーして直すとき
  if (fromLink) d = JSON.parse(JSON.stringify(walkLinkDoc));
  else {
    try { d = await loadSampleDoc(); } catch (_) {
      const m = '見本を読みこめませんでした。先生が用意したURLから開いてね。';
      if (!$('#screen-start').hidden) $('#start-msg').textContent = m; else guide('見本を開けませんでした', m);
      return;
    }
  }
  if (!(await okToReplaceAutosave(fromLink ? 'このリンクの作品をコピーして直す' : '見本のコピーで始める'))) return;
  const t = new Date();
  if (!fromLink) {
    d.title = `見本のコピー ${t.getMonth() + 1}月${t.getDate()}日 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    d.author = '';
  }
  d.createdAt = d.updatedAt = nowIso();
  walkFromStart = false;
  walkLinkDoc = null;
  history.replaceState(null, '', location.pathname);   // 自分のコピーになったので、リンクの # は外す
  openDoc(d, { step: 1, sampleCopy: !fromLink });
  scheduleSave(); saveUi();
}

/** リンクで開いた作品を、歩くだけの画面で開く（つくる機能なし・自動保存なし） */
function startWalkLink(d) {
  walkLinkDoc = d;
  startWalk(false, d);
}

/** 見本（またはリンクで開いた作品 linkDoc）を歩くだけの画面（つくる機能なし・自動保存なし） */
async function startWalk(fromStart, linkDoc = null) {
  try {
    const d = linkDoc || await loadSampleDoc();
    if (!linkDoc) walkLinkDoc = null;
    walkMode = true; walkFromStart = !!fromStart;
    doc = d;
    ui = { ...defaultUi(), back: ui.back, coached: ui.coached, nums: ui.nums, step: 3 };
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
  // トップ（index.html）のデモから来たとき（?walk=sample）は、トップへもどる
  $('#st-home').textContent = (walkMode && (!SV_EDIT || !walkFromStart)) ? '← トップにもどる' : '← はじめの画面';
  $('#s3-fix').hidden = walkMode;
  $('.st-hist').hidden = walkMode;
  $('#s3-main').hidden = walkMode;
  $('#s3-copy').hidden = !(walkMode && SV_EDIT && !window.__SINGLE_FILE && walkLinkDoc);   // 見本を歩くときは出さない（本人 11/30）。リンクで開いた作品のときだけ
  $('#s3-copy').textContent = walkLinkDoc ? 'このリンクの作品をコピーして直す' : 'この見本をコピーして直す';
  $('#st-copylink').hidden = !SV_EDIT || !!window.__SINGLE_FILE || walkMode;   // 体験用・1枚版・見本を歩くときは出さない
  $('#s3-copyphoto').hidden = walkMode;
}

async function goHome() {
  if (walkMode) {
    if (!SV_EDIT || !walkFromStart) { location.href = 'index.html'; return; }   // トップのデモから来たときはトップへ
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
  if (pick) { const k = photos().findIndex((p) => p.assetId === pick.link.to); return `${k + 1}枚目に着いたとき、最初に見せたい方向に向けよう`; }
  if (ui.step === 1 && photos().length > 0 && ui.s1mode === 'plan') return planTodo();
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
  document.body.classList.toggle('plan-on', ui.step === 1 && ui.s1mode === 'plan' && photos().length > 0);   // 「取り消す」のお知らせを、地図の上の帯にかぶせないため
  const lead1 = ui.step === 1 && photos().length > 0;
  $('#st-todo-label').hidden = lead1;   // ①は、文だけを最初の1行にする
  $('#st-todo').classList.toggle('lead1', lead1);
  updateHistButtons();
}

/** 文書を変えたときに呼ぶ（「進む向き」を計算しなおす・やり直し用の写しをとる・自動保存を予約・「ファイルに残した」を取り消す）。
 *  key を渡すと、同じ key の変更が 1.5 秒以内に続くとき（文字を打っている間など）は、写しを1つにまとめる */
function changed(key) {
  if (!doc) return;
  refreshForwardArrives(doc.tour);
  histRecord(key);
  ui.exported = false;
  if (walkMode) return;
  scheduleSave();
  refreshChrome();
}

// ---- 取り消し・やり直し（何回でも：文書の写しを 20 回分。assets は入れない） ----
const HIST_MAX = 20;
let hist = { undo: [], redo: [], cur: '', lastKey: '', lastAt: 0 };
const stash = new Map();   // 自動保存で整理された（使われなくなった）写真。「はずす」を取り消したとき、もどすため
const docSnap = () => JSON.stringify({ tour: doc.tour, title: doc.title, author: doc.author });
function histReset() {
  hist = { undo: [], redo: [], cur: doc ? docSnap() : '', lastKey: '', lastAt: 0 };
  stash.clear();
  updateHistButtons();
}
function histRecord(key) {
  if (!doc) return;
  const now = docSnap();
  if (now === hist.cur) return;
  const t = performance.now();
  const merge = !!key && key === hist.lastKey && t - hist.lastAt < 1500;
  if (!merge) { hist.undo.push(hist.cur); if (hist.undo.length > HIST_MAX) hist.undo.shift(); }
  hist.redo = []; hist.cur = now; hist.lastKey = key || ''; hist.lastAt = t;
  updateHistButtons();
}
function updateHistButtons() {
  const u = $('#st-undo'), r = $('#st-redo');
  if (!u || !r) return;
  u.disabled = !hist.undo.length || !!pick;
  r.disabled = !hist.redo.length || !!pick;
}
/** 自動保存のとき、使われていない写真を整理する。整理した写真は stash に取っておく（取り消しでもどせるように） */
function stashAndPrune(d) {
  const before = { ...d.assets };
  pruneAssets(d);
  for (const id of Object.keys(before)) if (!d.assets[id]) stash.set(id, before[id]);
}
function histApply(str) {
  const s = JSON.parse(str);
  const t = doc.tour;
  for (const k of Object.keys(t)) if (!(k in s.tour)) delete t[k];
  for (const [k, v] of Object.entries(s.tour)) {
    if ((k === 'photos' || k === 'links') && Array.isArray(t[k])) t[k].splice(0, t[k].length, ...v); else t[k] = v;   // 画面と同じ配列を使い続ける
  }
  doc.title = s.title; doc.author = s.author;
  for (const [id, a] of stash) if (!doc.assets[id] && str.includes(JSON.stringify(id))) doc.assets[id] = a;
}
function histMove(from, to, text) {
  if (!doc || pick || !from.length) return;
  autoStop();
  const target = from.pop();
  to.push(hist.cur);
  hist.cur = target; hist.lastKey = '';
  histApply(target);
  ui.exported = false;
  sel = null;
  scheduleSave();
  updateHistButtons();
  if (ui.step === 1) renderStep1();
  else if (ui.step === 4) renderStep4();
  else enterViewer();
  refreshChrome();
  toast(text);
}
const undo = () => histMove(hist.undo, hist.redo, '1つもどしました');
const redo = () => histMove(hist.redo, hist.undo, 'やり直しました');

/** 文書の「tour」を、まるごと写しにする／写しからもどす（配列は同じものを使い続ける）。「取り消す」のお知らせ用 */
const snapTour = () => clone(doc.tour);
function restoreTour(snap) {
  const t = doc.tour, s = clone(snap);
  for (const k of Object.keys(t)) if (!(k in s)) delete t[k];
  for (const [k, v] of Object.entries(s)) {
    if ((k === 'photos' || k === 'links') && Array.isArray(t[k])) t[k].splice(0, t[k].length, ...v); else t[k] = v;
  }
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
  if (n === 1) planFitSig = '';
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
  const planMode = n > 0 && ui.s1mode === 'plan';
  $('#s1-more').parentElement.hidden = n < 2 || planMode;   // 2枚未満は主ボタンが「写真をふやす」なので、小さいほうは出さない。地図の画面は場所をあけるため出さない
  $('#s1-mode').hidden = n === 0;
  $('#s1-mode-list').setAttribute('aria-pressed', String(!planMode));
  $('#s1-mode-plan').setAttribute('aria-pressed', String(planMode));
  $('#s1-plan').hidden = !planMode;
  if (planMode) $('#s1-scroll').hidden = true;
  else { planMoving = false; $('#plan-bar').hidden = true; }
  if (planMode) renderPlan();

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

/** 1枚の行：つかみ（≡）・番号・サムネイル（タップで大きく）・名前・↑↓・差しかえ・はずす */
function photoCard(p, i, n) {
  const id = p.assetId;
  const url = assetUrl(id);
  const thumb = url ? el('img', { alt: '', draggable: 'false' }) : el('div', { class: 'photo-missing' }, '写真が読めません');
  if (url) setThumb(thumb, id);
  const flags = [];
  if (hasPhotoView(doc.tour, id)) flags.push('向き✓');
  if (typeof p.north === 'number' && isFinite(p.north)) flags.push('北合わせ✓');
  if (p.flags && p.flags.person === true) flags.push('人が写っている');
  const open = openDetail.has(id);
  const toggleDetail = () => { if (openDetail.has(id)) openDetail.delete(id); else openDetail.add(id); renderStep1(); };
  return el('li', { class: 'photo-card' + (url ? '' : ' missing') + (open ? ' open' : ''), 'data-asset-id': id, 'data-index': String(i) },
    el('button', { class: 'photo-grip', type: 'button', 'aria-label': `${i + 1}枚目をつかんで動かす` }, '≡'),
    el('div', { class: 'photo-head' },
      el('span', { class: 'photo-no' }, String(i + 1)),
      i === 0 ? el('span', { class: 'badge' }, 'スタート') : null),
    el('button', { class: 'photo-thumb', type: 'button', disabled: !url, 'aria-label': `${i + 1}枚目を大きく見る`, onclick: () => openPreview(i) }, thumb),
    el('div', { class: 'photo-main' },
      el('div', { class: 'photo-namerow' },   // 名前の右に「この写真の設定をコピー」（行の高さを増やさないため、同じ段に置く）
        el('button', { class: 'btn photo-name', type: 'button', disabled: !url, onclick: () => renamePhoto(i) },
          p.name ? p.name : el('span', { class: 'muted' }, '名前をつける'), ' ✎'),
        el('button', { class: 'btn photo-copy', type: 'button', 'aria-label': `${i + 1}枚目の設定をコピー`, onclick: () => copyPhoto(i) }, 'この写真の設定をコピー')),
      flags.length ? el('span', { class: 'photo-flags' }, flags.join('　')) : null),
    el('div', { class: 'photo-btns' },
      el('button', { class: 'btn', type: 'button', disabled: i === 0 || !url, 'aria-label': `${i + 1}枚目を前へ`, onclick: () => moveBy(i, -1) }, '↑'),
      el('button', { class: 'btn', type: 'button', disabled: i === n - 1 || !url, 'aria-label': `${i + 1}枚目を後ろへ`, onclick: () => moveBy(i, 1) }, '↓'),
      el('button', { class: 'btn', type: 'button', 'aria-label': `${i + 1}枚目を別の写真に差しかえる`, onclick: () => startReplace(i) }, '差しかえ'),
      el('button', { class: 'btn danger', type: 'button', onclick: () => removeAt(i) }, 'はずす'),
      el('button', { class: 'btn photo-more', type: 'button', 'aria-expanded': String(open), 'aria-label': `${i + 1}枚目の設定をくわしく見る`, onclick: toggleDetail }, open ? 'くわしく ▲' : 'くわしく ▼')),
    open ? photoDetail(p, i) : null);
}

function moveBy(i, d) {
  if (movePhoto(doc.tour, i, i + d)) { changed(); renderStep1(); }
}

function removeAt(i) {
  const p = photos()[i];
  if (!p) return;
  const snap = snapTour();
  const asset = doc.assets[p.assetId];
  const r = removePhoto(doc, p.assetId);
  if (!r) return;
  changed(); renderStep1();
  toast(`${i + 1}枚目をはずしました${r.removedLinks ? `（この写真の矢印 ${r.removedLinks}こ も消しました）` : ''}`, {
    undo: () => {
      restoreTour(snap);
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
  if ($('#dlg-preview').open) renderPreviewChrome();
}

// ============================================================
// ① 地図に置く（平面図の上に、写真を撮った場所を置く。地図は無くても作れる）
// ============================================================
const plan = () => (doc ? planOf(doc.tour) : null);
const planUrl = () => { const p = plan(); return p ? assetUrl(p.assetId) : null; };
/** 平面図の大きさ（画素）。向きの計算（northOf）に使う。地図が読めていればその大きさ、まだなら asset の width・height */
function planPx(map) {
  if (map && map.w) return { w: map.w, h: map.h };
  const p = plan(), a = p && doc.assets[p.assetId];
  return a && a.width && a.height ? { w: a.width, h: a.height } : { w: 1, h: 1 };
}
function planSay(text) {
  planNote = text;
  clearTimeout(planNoteTimer);
  planNoteTimer = setTimeout(() => { planNote = ''; refreshChrome(); }, 4000);
  refreshChrome();
}
function planTodo() {
  if (planNote) return planNote;
  if (!plan()) return '平面図を選ぼう。地図は無くても、ストリートビューは作れます';
  if (planMoving) return '動かしたい場所を、地図でタップしてね';
  const ph = photos().find((p) => p.assetId === planSel);
  if (ph && !posOf(ph)) return `${photos().indexOf(ph) + 1}枚目${ph.name ? `（${ph.name}）` : ''}を置く場所を、地図でタップしよう`;
  const pr = planProgress(doc.tour);
  if (pr.placed >= pr.total) return '丸をなぞると、場所を直せます。つぎは矢印をおこう';
  return '丸をなぞると、場所を直せます。置いていない写真は、一覧から選んでね';
}
function setS1Mode(mode) {
  ui.s1mode = mode; saveUi();
  planMoving = false; planFitSig = '';
  renderStep1(); refreshChrome();
}
function ensurePlanMap() {
  if (!planMap) planMap = new MapView($('#plan-stage'), { canMoveSpots: true, onSpotTap: planSpotTap, onMapTap: planMapTap, onSpotMove: planSpotMove });
  return planMap;
}
function renderPlan() {
  const p = plan();
  $('#plan-empty').hidden = !!p;
  $('#plan-body').hidden = !p;
  $('#plan-act').hidden = !p;
  $('#plan-bar').hidden = !p;
  if (!p) { planMoving = false; refreshChrome(); return; }
  const all = photos();
  if (!all.some((x) => x.assetId === planSel)) planSel = nextUnplaced(doc.tour) || (all[0] && all[0].assetId) || null;
  $('#plan-name').textContent = `地図：${p.name || '平面図'}`;
  $('#plan-pick').textContent = '平面図を選びなおす';
  $('#plan-linemode').textContent = ui.planLines === 'arrows' ? '線：矢印のつながり' : '線：番号の順';
  $('#plan-linemode').setAttribute('aria-pressed', String(ui.planLines === 'arrows'));
  const m = ensurePlanMap();
  const url = planUrl();
  $('#plan-broken').hidden = !!url;
  m.setImage(url);
  const spots = [];
  all.forEach((ph, i) => {
    const q = posOf(ph);
    if (q) spots.push({ id: ph.assetId, x: q.x, y: q.y, no: i + 1, label: ph.assetId === planSel ? (ph.name || '') : '', aria: `${i + 1}枚目${ph.name ? ` ${ph.name}` : ''}` });
  });
  m.setSpots(spots, planSel, () => true);   // 名前の札は、選んでいる丸だけ
  if (planFitSig !== p.assetId) {   // 地図を開いたとき・図を変えたとき：2枚以上置いてあれば、置いた丸が大きく見える範囲にする（丸が重ならないように）
    planFitSig = p.assetId;
    if (spots.length >= 2) m.fitTo(spots.map((s) => ({ x: s.x, y: s.y })), 0.3);
  }
  m.setLines(planLines(doc.tour, ui.planLines));
  $('#plan-list').replaceChildren(...all.map((ph, i) => {
    const placed = !!posOf(ph);
    const img = el('img', { alt: '', draggable: 'false' });
    if (assetUrl(ph.assetId)) setThumb(img, ph.assetId);
    return el('li', {}, el('button', {
      class: 'btn st-plan-item', type: 'button', 'data-id': ph.assetId, 'aria-pressed': String(ph.assetId === planSel),
      'aria-label': `${i + 1}枚目${ph.name ? ` ${ph.name}` : ''}（${placed ? '置いた' : 'まだ'}）`,
      onclick: () => planSelect(ph.assetId, true),
    }, el('span', { class: 'st-plan-no' }, String(i + 1)), img,
    el('span', {}, el('span', { class: 'st-plan-state ' + (placed ? 'done' : 'not') }, placed ? '置いた' : 'まだ'))));
  }));
  const act = $('.st-plan-item[aria-pressed="true"]', $('#plan-list'));
  if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const pr = planProgress(doc.tour);
  $('#plan-progress').textContent = pr.total > 0 && pr.placed === pr.total ? '全部の写真を地図に置きました' : `地図に置いた写真 ${pr.placed} / ${pr.total} 枚`;
  const cur = all.find((x) => x.assetId === planSel);
  const placedSel = !!(cur && posOf(cur));
  $('#plan-preview').hidden = !(cur && assetUrl(cur.assetId));
  $('#plan-move').hidden = !placedSel;
  $('#plan-unplace').hidden = !placedSel;
  $('#plan-pos').hidden = !placedSel;
  if (placedSel && planPosF) { const q = posOf(cur); planPosF.x.set(q.x); planPosF.y.set(q.y); }
  $('#plan-move').textContent = planMoving ? '動かすのをやめる' : 'この場所を動かす';
  $('#plan-move').setAttribute('aria-pressed', String(planMoving));
  $('#plan-coach').hidden = !!ui.planCoached || pr.placed > 0;
  refreshChrome();
}
function dismissPlanCoach() {
  if (ui.planCoached) return;
  ui.planCoached = true; saveUi();
  $('#plan-coach').hidden = true;
}
/** 写真を選ぶ。center が true で置いてあるときは、地図をその丸へ動かして見せる */
function planSelect(id, center) {
  planSel = id; planMoving = false; planNote = '';
  renderPlan();
  const ph = photos().find((p) => p.assetId === id), q = ph && posOf(ph);
  if (center && q && planMap && !planMap.isInView(q.x, q.y, 40)) planMap.centerOn(q.x, q.y);
}
function planSpotTap(id) {
  dismissPlanCoach();
  planSelect(id, false);
}
function planMapTap(x, y) {
  dismissPlanCoach();
  const ph = photos().find((p) => p.assetId === planSel);
  if (!ph) return;
  const k = photos().indexOf(ph);
  const snap = snapTour();
  const undoTo = (id) => () => { restoreTour(snap); planSel = id; changed(); renderPlan(); };
  if (planMoving) {   // 「この場所を動かす」のあと：タップした所へ
    setPos(doc.tour, ph.assetId, x, y);
    planMoving = false;
    changed(); renderPlan();
    toast(`${k + 1}枚目の場所を動かしました`, { undo: undoTo(ph.assetId) });
  } else if (!posOf(ph)) {   // まだ置いていない写真：置いて、つぎの「まだ」の写真へ
    setPos(doc.tour, ph.assetId, x, y);
    planSel = nextUnplaced(doc.tour, ph.assetId) || ph.assetId;
    changed(); renderPlan();
    toast(`${k + 1}枚目を置きました`, { undo: undoTo(ph.assetId) });
  } else {   // もう置いてある写真：うっかり動かさない
    planSay('動かすときは、丸をなぞるか『この場所を動かす』を押してね');
  }
}
/** 丸をなぞっている間（final=false）は位置と線だけ動かす。離したら（final=true）保存して、取り消せるようにする */
function planSpotMove(id, x, y, final) {
  if (!planDrag) planDrag = { id, snap: snapTour() };
  setPos(doc.tour, id, x, y);
  if (planMap) planMap.setLines(planLines(doc.tour, ui.planLines));
  if (!final) return;
  const d = planDrag; planDrag = null;
  const k = photos().findIndex((p) => p.assetId === id);
  planSel = id; planMoving = false;
  changed(); renderPlan();
  toast(`${k + 1}枚目の場所を動かしました`, { undo: () => { restoreTour(d.snap); planSel = id; changed(); renderPlan(); } });
}
function planUnplace() {
  const ph = photos().find((p) => p.assetId === planSel);
  if (!ph || !posOf(ph)) return;
  const k = photos().indexOf(ph);
  const snap = snapTour();
  delete ph.pos;
  planMoving = false;
  changed(); renderPlan();
  toast(`${k + 1}枚目を地図からはずしました`, { undo: () => { restoreTour(snap); planSel = ph.assetId; changed(); renderPlan(); } });
}

// ---- 平面図を選ぶ窓 ----
function openPlanDialog() {
  if (!doc || !SV_EDIT) return;
  const cur = plan();
  $('#pl-samples').replaceChildren(...PLAN_SAMPLES.map((s) => el('button', {
    class: 'btn pl-card', type: 'button', 'data-src': s.src, 'aria-current': cur && cur.assetId === planAssetId(s.src) ? 'true' : false,
    onclick: () => choosePlanSample(s),
  }, el('img', { src: s.src, alt: '', loading: 'lazy' }), s.name, s.note ? el('small', { class: 'pl-note' }, s.note) : null)));
  $('#pl-samples').previousElementSibling.hidden = PLAN_SAMPLES.length === 0;
  $('#pl-progress').textContent = '';
  $('#pl-remove').hidden = !cur;
  $('#dlg-plan').showModal();
}
function choosePlanSample(s) {
  let id = planAssetId(s.src);
  const have = doc.assets[id];
  if (have && have.src !== s.src) id = uid('a-plan-');
  const asset = { kind: 'image', mime: /\.png$/i.test(s.src) ? 'image/png' : 'image/jpeg', name: s.src.split('/').pop(), width: s.width, height: s.height, src: s.src };
  return applyPlan(id, s.name, asset);
}
/** 平面図を決める。もう写真を置いてあるのに図を変えるときは、先に聞く。取り消せる */
async function applyPlan(id, name, asset) {
  const cur = plan();
  if (cur && cur.assetId === id) { if ($('#dlg-plan').open) $('#dlg-plan').close(); return true; }
  const placed = planProgress(doc.tour).placed;
  let clear = false;
  if (cur && placed > 0) {
    const r = await askChoice('平面図を変えますか？', `いま ${placed} 枚の写真が、この図の上に置いてあります。`, [
      { label: '置いた場所をはずして、図を変える', value: 'clear' },
      { label: '置いた場所はそのままで、図を変える', value: 'keep' },
      { label: 'やめる（いまの図のまま）', value: 'cancel' },
    ]);
    if (!r || r === 'cancel') return false;
    clear = r === 'clear';
  }
  if (!doc) return false;
  const snap = snapTour();
  const oldId = cur && cur.assetId, oldAsset = oldId ? doc.assets[oldId] : null;
  if (!doc.assets[id]) doc.assets[id] = asset;
  doc.tour.plan = { assetId: id, name };
  if (clear) for (const ph of photos()) delete ph.pos;
  ui.s1mode = 'plan'; planMoving = false; planSel = null; mmSig = ''; planFitSig = '';
  changed(); saveUi();
  if ($('#dlg-plan').open) $('#dlg-plan').close();
  if (ui.step === 1) renderStep1();
  toast(`平面図を「${name}」にしました`, {
    undo: () => {
      restoreTour(snap);
      if (oldId && oldAsset) doc.assets[oldId] = oldAsset;   // 自動保存が使われない図を先に消してしまうので、手元の図をもどす
      planSel = null; mmSig = '';
      changed(); if (ui.step === 1) renderStep1();
    },
  });
  return true;
}
async function importPlanFile(file) {
  const out = $('#pl-progress');
  try {
    out.textContent = '平面図を読みこんでいます…';
    const { asset } = await importImageFile(file, 'floor', { ask: askChoice, onStatus: (m) => { out.textContent = m; } });
    if (!doc) return;
    const name = (file.name || '平面図').replace(/\.[^.]+$/, '').slice(0, 30) || '平面図';
    out.textContent = '';
    await applyPlan(uid('a-plan-'), name, asset);
  } catch (e) {
    out.textContent = `画像を読めませんでした：${e && e.message ? e.message : '不明なエラー'}`;
  }
}
function removePlan() {
  const cur = plan();
  if (!cur) return;
  const snap = snapTour(), oldAsset = doc.assets[cur.assetId];
  delete doc.tour.plan;   // pos は残す（取り消しと、図を選びなおしたとき用）
  planMoving = false; mmSig = '';
  changed();
  $('#dlg-plan').close();
  renderStep1();
  toast('平面図をはずしました（写真の置いた場所は、残してあります）', {
    undo: () => { restoreTour(snap); if (oldAsset) doc.assets[cur.assetId] = oldAsset; changed(); renderStep1(); },
  });
}
function bindPlan() {
  $('#s1-mode-list').onclick = () => setS1Mode('list');
  $('#s1-mode-plan').onclick = () => setS1Mode('plan');
  $('#plan-pick').onclick = openPlanDialog;
  $('#plan-empty-pick').onclick = openPlanDialog;
  $('#plan-empty-back').onclick = () => setS1Mode('list');
  $('#plan-linemode').onclick = () => { ui.planLines = ui.planLines === 'arrows' ? 'order' : 'arrows'; saveUi(); renderPlan(); };
  $('#plan-preview').onclick = () => { const k = photos().findIndex((p) => p.assetId === planSel); if (k >= 0) openPreview(k); };
  $('#plan-move').onclick = () => { planMoving = !planMoving; planNote = ''; renderPlan(); };
  $('#plan-unplace').onclick = planUnplace;
  $('#pl-cancel').onclick = () => $('#dlg-plan').close();
  $('#pl-choose').onclick = () => { const i = $('#file-plan'); i.value = ''; i.click(); };
  $('#file-plan').onchange = (e) => { const f = e.target.files && e.target.files[0]; if (f) importPlanFile(f); };
  $('#pl-remove').onclick = removePlan;
}

// ============================================================
// ① 写真を大きく見る窓（360度。③と同じ見え方・同じ指の操作。矢印は出さない）
// ============================================================
let pvIndex = 0;                 // 窓で見ている写真の、usableIds() の中の番号
let pvNoteTimer = null;
async function openPreview(i) {
  const p = photos()[i];
  if (!doc || !p || !assetUrl(p.assetId)) return;
  const dlg = $('#dlg-preview');
  const ids = usableIds();
  pvIndex = Math.max(0, ids.indexOf(p.assetId));
  $('#pv-error').hidden = true; $('#pv-note').hidden = true;
  $('#pv-hint').hidden = false; $('#pv-hint').classList.remove('fade');
  dlg.showModal();
  clearTimeout(pvNoteTimer);
  setTimeout(() => { $('#pv-hint').classList.add('fade'); }, 3000);
  renderPreviewChrome();
  try {
    if (!previewViewer) {
      const { PanoViewer } = await import('./viewer.js');
      if (!dlg.open) return;
      previewViewer = new PanoViewer($('#pv-host'));
    }
    await previewViewer.open(ids.map(assetUrl), photoViewOf(doc.tour, ids[pvIndex]) || { yaw: 0, pitch: 0, fov: 75 }, { ids, links: [], startIndex: pvIndex });
  } catch (e) {
    if (dlg.open) $('#pv-error').hidden = false;
  }
  if (dlg.open) renderPreviewChrome();
}
function closePreview() {
  const dlg = $('#dlg-preview');
  if (dlg.open) dlg.close();
}
// ---- 向きを合わせる（北合わせ）：写真のまんなかに見えている方向 ＝ 地図の上の扇の向き。north = いまの yaw − 扇の bearing ----
let pvNorth = null;              // 合わせている最中：{ id, bearing }
let pvMap = null;
const hasNorth = (ph) => !!(ph && typeof ph.north === 'number' && isFinite(ph.north));
function pvPhoto() { return photos().find((x) => x.assetId === usableIds()[pvIndex]); }
function pvSetFan() {
  const q = pvNorth && posOf(photos().find((x) => x.assetId === pvNorth.id));
  if (pvMap && q) pvMap.setMarker({ x: q.x, y: q.y, bearing: pvNorth.bearing });
}
function startNorth() {
  const ph = pvPhoto(), q = ph && posOf(ph);
  if (!q || !plan() || !planUrl() || !previewViewer || !previewViewer.running) return;
  if (!pvMap) {
    pvMap = new MapView($('#pv-map-stage'), { canMoveSpots: false });
    pvMap.setLocked(true);   // 地図は動かさない。なぞると扇が向きを変える
    const st = $('#pv-map-stage');
    const aim = (e) => {
      if (!pvNorth || (e.type === 'pointermove' && !(e.buttons & 1) && e.pointerType === 'mouse')) return;
      const p0 = posOf(photos().find((x) => x.assetId === pvNorth.id));
      if (!p0) return;
      const r = st.getBoundingClientRect();
      const dx = e.clientX - (r.left + pvMap.tx + p0.x * pvMap.w * pvMap.s), dy = e.clientY - (r.top + pvMap.ty + p0.y * pvMap.h * pvMap.s);
      if (Math.hypot(dx, dy) < 8) return;
      pvNorth.bearing = Math.round(Math.atan2(dx, -dy) * 1800 / Math.PI) / 10;
      pvSetFan();
    };
    st.addEventListener('pointerdown', aim);
    st.addEventListener('pointermove', aim);
  }
  pvNorth = { id: ph.assetId, bearing: 0 };
  $('#pv-map').hidden = false;
  $('.pv-stage').classList.add('split');
  pvMap.setImage(planUrl());
  const spots = [];
  const ids = usableIds();
  for (const id of ids) {
    const p2 = photos().find((x) => x.assetId === id), q2 = posOf(p2);
    if (q2) spots.push({ id, x: q2.x, y: q2.y, no: photos().indexOf(p2) + 1, cls: id === ph.assetId ? 'current' : '' });
  }
  pvMap.setSpots(spots, null, () => true);
  const n = northOf(doc.tour, ph.assetId, planPx(pvMap));   // 前に合わせた向き（無ければ矢印と地図の位置から求めた向き）があれば、扇の初めの向きにする
  const b = n == null ? null : fanBearing(previewViewer.getView().yaw, n);
  pvNorth.bearing = b == null ? 0 : b;
  const near = [q, ...links().filter((l) => linkValid(l) && l.from === ph.assetId).map((l) => posOf(photos().find((x) => x.assetId === l.to))).filter(Boolean)];
  pvMap.fitTo(near, 0.8);
  pvSetFan();
  $('#pv-north-clear').hidden = !hasNorth(ph);
}
function endNorth() {
  pvNorth = null;
  if (pvMap) pvMap.setMarker(null);
  $('#pv-map').hidden = true;
  const st = $('.pv-stage');
  if (st) st.classList.remove('split');
}
function finishNorth(mode) {
  const ph = pvNorth && photos().find((x) => x.assetId === pvNorth.id);
  if (!ph) { endNorth(); return; }
  const k = photos().indexOf(ph);
  const snap = snapTour();
  if (mode === 'ok') {
    if (!previewViewer || !previewViewer.running) return;
    ph.north = wrapYaw(previewViewer.getView().yaw - pvNorth.bearing);
  } else if (mode === 'clear') delete ph.north;
  if (mode !== 'cancel') {
    changed();
    previewNote(mode === 'ok' ? `${k + 1}枚目の向きを合わせました（地図の上が写真の ${ph.north} 度）` : `${k + 1}枚目の合わせた向きを消しました`, () => { restoreTour(snap); changed(); renderPreviewChrome(); });
  }
  endNorth();
  renderPreviewChrome();
}

function onPreviewClosed() {
  endNorth();
  if (previewViewer) previewViewer.close();   // 写真（テクスチャ）を捨てる
  if (doc && ui.step === 1) renderStep1();    // 名前・向き✓・人の印が変わったかもしれない
}
function renderPreviewChrome() {
  if (!doc) return;
  const ids = usableIds();
  const id = ids[pvIndex];
  const all = photos();
  const no = all.findIndex((p) => p.assetId === id) + 1;
  const p = all.find((x) => x.assetId === id);
  $('#pv-title').textContent = `${no} / ${all.length}${p && p.name ? `　${p.name}` : ''}`;
  $('#pv-prev').disabled = pvIndex <= 0;
  $('#pv-next').disabled = pvIndex >= ids.length - 1;
  $('#pv-prev').setAttribute('aria-label', pvIndex > 0 ? `${all.findIndex((x) => x.assetId === ids[pvIndex - 1]) + 1}枚目を見る` : 'まえの写真はありません');
  $('#pv-next').setAttribute('aria-label', pvIndex < ids.length - 1 ? `${all.findIndex((x) => x.assetId === ids[pvIndex + 1]) + 1}枚目を見る` : 'つぎの写真はありません');
  $('#pv-person').checked = !!(p && p.flags && p.flags.person === true);
  $('#pv-north').hidden = !(plan() && planUrl() && posOf(p));   // 地図に置いてある写真だけ
}
async function previewGo(d) {
  const ids = usableIds();
  const j = pvIndex + d;
  if (!previewViewer || j < 0 || j >= ids.length) return;
  endNorth();
  try {
    await previewViewer.go(d, photoViewOf(doc.tour, ids[j]));
    pvIndex = j;
    $('#pv-error').hidden = true;
  } catch (_) { $('#pv-error').hidden = false; }
  renderPreviewChrome();
}
function previewNote(text, undoFn) {
  $('#pv-note-text').textContent = text;
  $('#pv-note-undo').hidden = !undoFn;
  $('#pv-note-undo').onclick = () => { $('#pv-note').hidden = true; if (undoFn) undoFn(); };
  $('#pv-note').hidden = false;
  clearTimeout(pvNoteTimer);
  pvNoteTimer = setTimeout(() => { $('#pv-note').hidden = true; }, 6000);
}
function bindPreview() {
  const dlg = $('#dlg-preview');
  $('#pv-close').onclick = closePreview;
  dlg.addEventListener('close', onPreviewClosed);
  $('#pv-prev').onclick = () => previewGo(-1);
  $('#pv-next').onclick = () => previewGo(1);
  $('#pv-rename').onclick = () => { const k = photos().findIndex((p) => p.assetId === usableIds()[pvIndex]); if (k >= 0) renamePhoto(k); };
  $('#pv-setview').onclick = () => {
    if (!previewViewer || !previewViewer.running) return;
    const id = usableIds()[pvIndex];
    const k = photos().findIndex((p) => p.assetId === id);
    const snap = snapTour();
    if (!setPhotoView(doc.tour, id, previewViewer.getView())) return;
    changed();
    previewNote(`${k + 1}枚目を開いたときの向きを決めました${k === 0 ? '（スタートの向き）' : ''}`, () => { restoreTour(snap); changed(); });
  };
  $('#pv-north').onclick = startNorth;
  $('#pv-north-ok').onclick = () => finishNorth('ok');
  $('#pv-north-clear').onclick = () => finishNorth('clear');
  $('#pv-north-cancel').onclick = () => finishNorth('cancel');
  $('#pv-person').onchange = (e) => {
    const p = photos().find((x) => x.assetId === usableIds()[pvIndex]);
    if (!p) return;
    const snap = snapTour();
    if (e.target.checked) p.flags = { ...(p.flags || {}), person: true };
    else if (p.flags) { delete p.flags.person; if (!Object.keys(p.flags).length) delete p.flags; }
    changed();
    previewNote(e.target.checked ? '「人が写っている」の印をつけました。公開する前に見直そう' : '印をはずしました', () => { restoreTour(snap); changed(); renderPreviewChrome(); });
  };
}

// ---- つかみ（≡）を押した瞬間から動かせる並べかえ（Pointer Events。↑↓でも並べかえられる）----
// 浮いた行（.photo-drag-ghost）が指についてくる／元の場所は点線の空き（.lifted）／入る場所はだいだい色の線（.drop-before・.drop-after）
const GRIP_MOVE_MIN = 8;        // これ未満しか動かさずに離したら、何もしない
const EDGE_ZONE = 64, EDGE_MAX = 14;   // 一覧の上下の端から 64px 以内で自動スクロール（最大 14px/フレーム）
const CANCEL_OUT = 80;          // 一覧の左右にこれ以上はみ出して離したら、やめる
function bindReorder() {
  const list = $('#photo-list');
  const scroller = $('#s1-scroll');
  let st = null;
  const block = (e) => { if (st && st.moved) e.preventDefault(); };
  const clearMarks = () => { for (const x of $$('.drop-before, .drop-after', list)) { x.classList.remove('drop-before', 'drop-after'); x.removeAttribute('data-drop-label'); } };
  const clear = () => {
    if (!st) return;
    cancelAnimationFrame(st.raf);
    st.li.classList.remove('lifted');
    if (st.ghost) st.ghost.remove();
    clearMarks();
    document.removeEventListener('touchmove', block);
    try { st.grip.releasePointerCapture(st.id); } catch (_) { /* 無視 */ }
    st = null;
  };
  /** 指の高さ y で入る場所（行の前／後ろ）。行と行のすきま・一覧の外は、いちばん近い行で決める */
  const targetAt = (y) => {
    const cards = $$('.photo-card', list);
    if (!cards.length) return null;
    let best = null;
    for (const li of cards) {
      const r = li.getBoundingClientRect();
      const d = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      if (!best || d < best.d) best = { d, li, r };
    }
    return { li: best.li, after: y > best.r.top + best.r.height / 2 };   // 行の上半分なら、その行の前。下半分なら後ろ
  };
  const dropIndex = () => {   // 入れる場所（自分を抜いたあとの番号）
    const t = targetAt(st.y);
    if (!t) return null;
    let to = Number(t.li.dataset.index) + (t.after ? 1 : 0);
    if (st.from < to) to -= 1;
    return { to, t };
  };
  const update = () => {
    if (!st || !st.moved) return;
    st.ghost.style.top = `${st.y - st.grabY}px`;
    clearMarks();
    const d = dropIndex();
    st.to = d ? d.to : null;
    if (d) {
      d.t.li.classList.add(d.t.after ? 'drop-after' : 'drop-before');
      d.t.li.setAttribute('data-drop-label', `ここに入ります（${d.to + 1}枚目）`);
    }
  };
  const tick = () => {
    if (!st) return;
    const r = scroller.getBoundingClientRect();
    let v = 0;
    if (st.y < r.top + EDGE_ZONE) v = -Math.min(EDGE_MAX, Math.max(2, EDGE_MAX * (r.top + EDGE_ZONE - st.y) / EDGE_ZONE));
    else if (st.y > r.bottom - EDGE_ZONE) v = Math.min(EDGE_MAX, Math.max(2, EDGE_MAX * (st.y - (r.bottom - EDGE_ZONE)) / EDGE_ZONE));
    if (st.moved && v) { scroller.scrollTop += v; update(); }
    st.raf = requestAnimationFrame(tick);
  };
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest ? e.target.closest('.photo-grip') : null;
    if (st && (!grip || e.pointerId !== st.id)) { clear(); return; }   // 2本目の指が触れた：やめる
    if (!grip || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const li = grip.closest('.photo-card');
    e.preventDefault();   // 文字の選択・ページのスクロールを始めさせない
    try { grip.setPointerCapture(e.pointerId); } catch (_) { /* 無視 */ }
    const r = li.getBoundingClientRect();
    st = { li, grip, id: e.pointerId, x: e.clientX, y: e.clientY, sy: e.clientY, sx: e.clientX, from: Number(li.dataset.index), moved: false, to: null, ghost: null, grabY: e.clientY - r.top, raf: 0 };
    document.addEventListener('touchmove', block, { passive: false });   // つかんでいる間は、画面のスクロールを止める
    st.raf = requestAnimationFrame(tick);
  });
  list.addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.id) return;
    st.x = e.clientX; st.y = e.clientY;
    if (!st.moved) {
      if (Math.hypot(e.clientX - st.sx, e.clientY - st.sy) < GRIP_MOVE_MIN) return;
      st.moved = true;
      const r = st.li.getBoundingClientRect();
      const g = st.li.cloneNode(true);
      g.classList.remove('photo-card'); g.classList.add('photo-drag-ghost');
      g.removeAttribute('data-asset-id'); g.removeAttribute('data-index');
      g.setAttribute('aria-hidden', 'true');
      for (const b of $$('button', g)) b.tabIndex = -1;
      g.style.left = `${r.left}px`; g.style.width = `${r.width}px`; g.style.height = `${r.height}px`;
      document.body.append(g);
      st.ghost = g;
      st.li.classList.add('lifted');
    }
    e.preventDefault();
    update();
  });
  const end = (e) => {
    if (!st || e.pointerId !== st.id) return;
    const s = st;
    const lr = list.getBoundingClientRect();
    const outside = e.clientX < lr.left - CANCEL_OUT || e.clientX > lr.right + CANCEL_OUT;   // 一覧の外で離した：やめる
    let drop = null;
    if (s.moved && e.type === 'pointerup' && !outside) { s.x = e.clientX; s.y = e.clientY; const d = dropIndex(); drop = d ? d.to : null; }
    const ghostTop = s.ghost ? s.ghost.getBoundingClientRect().top : 0;
    const movedId = s.li.dataset.assetId;
    clear();
    if (drop == null || drop === s.from) return;
    const snap = snapTour();
    if (!movePhoto(doc.tour, s.from, drop)) return;
    changed(); renderStep1();
    // 行が新しい場所へ 150ms で動いて見える（動きを減らす設定のときは動かさない）
    const li = $$('.photo-card', list).find((x) => x.dataset.assetId === movedId);
    if (li && li.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const dy = ghostTop - li.getBoundingClientRect().top;
      li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 150, easing: 'ease-out' });
    }
    toast(`${s.from + 1}枚目を${drop + 1}枚目に動かしました${drop === 0 ? '。スタート（1枚目）になりました' : ''}`, {
      undo: () => { restoreTour(snap); changed(); renderStep1(); },
    });
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  list.addEventListener('lostpointercapture', (e) => { if (st && e.pointerId === st.id && !st.moved) clear(); });
}

// ============================================================
// 写真を選ぶ窓（見本から選ぶ／この iPad の写真・ファイル）
// ============================================================
let phSel = [];          // 選んだ見本の src（タップした順）
let importing = false, importStop = false;

const srcPos = (src) => photos().findIndex((p) => doc.assets[p.assetId] && doc.assets[p.assetId].src === src);

let replaceId = null;    // 「差しかえ」で開いたとき、差しかえる写真の assetId（ふつうの「写真を足す」では null）
function startReplace(i) {
  const p = photos()[i];
  if (p) openPhotoDialog('sample', p.assetId);
}
/** 写真を差しかえる：その写真に出入りする矢印・名前・最初の向きは残り、矢印には「向きを確かめてね」の印が付く */
function doReplace(oldId, newId) {
  const i = photos().findIndex((p) => p.assetId === oldId);
  if (i < 0) return false;
  const snap = snapTour();
  const oldAsset = doc.assets[oldId];
  const r = replacePhoto(doc, oldId, newId);
  if (!r) { toast('その写真は、もう入っています。別の写真を選んでね。'); return false; }
  changed(); renderStep1();
  toast(`${i + 1}枚目を差しかえました${r.links ? `。この写真の矢印 ${r.links}こ は、②で向きを確かめてね` : ''}`, {
    undo: () => { restoreTour(snap); if (oldAsset) doc.assets[oldId] = oldAsset; changed(); renderStep1(); },
  });
  return true;
}

function openPhotoDialog(tab = 'sample', replace = null) {
  if (!doc) return;
  phSel = [];
  replaceId = replace;
  $('#ph-title').textContent = replace ? 'この写真を差しかえる' : '写真を足す';
  $('#ph-todo').firstElementChild.textContent = replace ? '新しい写真を1枚、タップしよう（矢印・名前・場所は残ります）' : '足したい写真を、歩く順にタップしよう';
  $('#file-photos').multiple = !replace;
  $('#ph-progress').replaceChildren();
  $('#ph-stop').hidden = true;
  setPhotoTab(tab);
  renderSamplePane();
  updatePhotoFoot();
  $('#dlg-photos').showModal();
  $('#ph-sample').scrollTop = 0;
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
      replaceId ? null : el('button', { class: 'btn', type: 'button', onclick: () => selectGroup(items) }, 'この見出しをぜんぶ選ぶ')));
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
        replaceId ? null : el('button', { class: 'btn', type: 'button', onclick: () => selectGroup(items) }, 'この見出しをぜんぶ選ぶ')));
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
    onclick: () => {
      const k = phSel.indexOf(s.src);
      if (replaceId) phSel = k >= 0 ? [] : [s.src];   // 差しかえは1枚だけ
      else if (k >= 0) phSel.splice(k, 1); else phSel.push(s.src);
      refreshSamplePane();
    },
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
  $('#ph-count').textContent = replaceId ? `えらんだ写真：${n}枚` : `えらんだ写真：${n}枚（タップした順に、最後に入ります）`;
  $('#ph-add').textContent = replaceId ? 'この写真に差しかえる' : `えらんだ ${n} 枚を足す`;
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
    photos().push(newPhoto(id));
    n++;
  }
  if (n) { changed(); renderStep1(); toast(`写真を ${n} 枚、足しました。`); }
  return n;
}
/** 新しい写真の行。④の「なまえ（班など）」が入っていれば、撮った人（by）として覚える */
const newPhoto = (id) => ({ assetId: id, name: '', ...(doc.author ? { by: doc.author } : {}) });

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
      if (!replaceId) {   // 同じ名前・同じ大きさの取り込み済みの写真があれば、2回入れてよいか聞く（B17）
        const dup = photos().some((p) => { const a = doc.assets[p.assetId]; return a && a.data && a.name === asset.name && a.width === asset.width && a.height === asset.height; });
        if (dup) {
          const r = await askChoice('同じ写真かもしれません', `「${asset.name}」と同じ名前・同じ大きさの写真が、もう入っています。`, [
            { label: '入れない', value: 'skip' }, { label: 'それでも入れる', value: 'add' }]);
          if (r !== 'add') { say('入れませんでした（同じ写真）'); continue; }
        }
      }
      const id = uid('a-');
      doc.assets[id] = asset;
      if (replaceId) {   // 差しかえ：1枚目の写真で入れかえて、取り込みを終える
        const ok = doReplace(replaceId, id);
        if (ok) { replaceId = null; added++; say('済（差しかえました）'); $('#dlg-photos').close(); }
        else say('差しかえられませんでした');
        break;
      }
      photos().push(newPhoto(id));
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
  dlg.addEventListener('close', () => { replaceId = null; });
  $('#ph-tab-sample').onclick = () => setPhotoTab('sample');
  $('#ph-tab-file').onclick = () => setPhotoTab('file');
  $('#ph-add').onclick = () => {
    if (replaceId) {
      const s = PANO_SAMPLES.find((x) => x.src === phSel[0]);
      if (s) doReplace(replaceId, ensureSampleAsset(s));
      replaceId = null;
    } else addSamples(phSel);
    dlg.close();
  };
  $('#ph-choose').onclick = () => { const i = $('#file-photos'); i.value = ''; i.click(); };
  $('#file-photos').onchange = (e) => runImport([...(e.target.files || [])].slice(0, replaceId ? 1 : undefined));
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
  endPick();
  autoStop();
  hideEnd();
  stopFan();
  if ($('#minimap')) { $('#minimap').hidden = true; $('#mm-show').hidden = true; }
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
  endPick();   // ②の「向きをえらぶ」の途中で画面が変わったら、「やめる」と同じ
  autoStop(); hideEnd();
  $('#s2-bottom').hidden = step !== 2;
  $('#s2-pickbar').hidden = true;
  $('#st-frame').hidden = true;
  $('#s3-bottom').hidden = step !== 3;
  $('#s2-arrows-row').hidden = step !== 2;
  $('#s2-progress').hidden = step !== 2;
  $('#chk-back').checked = !!ui.back;
  panoUi.setGyroButton(false);
  $('#s3-setview').hidden = true;
  updateSizeButtons();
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
  v.setArrowScale(ARROW_SCALE[arrowSize()]);
  updateViewUi();
}

function onViewerIndex(i) {
  ui.index = i; saveUi();
  const ids = usableIds();
  if (!pick && sel && sel.from !== ids[i]) select(null);
  updateViewUi();
}
function onViewerLoading(on) {
  $('#st-loading').hidden = !on;
  if (on) return;
  updateViewUi();
  if (ui.step === 3 && viewer && viewer.running && !autoTimer) showEndIfLast();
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
  updateMinimap();   // ③だけ出る。②・向きをえらぶ中は隠れる
  renderHuds();
  if (pick) {   // 向きをえらぶ：いま見ているのは、行き先の写真に着いたときの見え方
    $('#s2-counter').textContent = `${i + 1} / ${n} に着いたときの見え方（プレビュー）${name ? `　${name}` : ''}`;
    refreshChrome();
    return;
  }
  $('#s2-counter').textContent = `${i + 1} / ${n}${name ? `　${name}` : ''}`;
  if (ui.step === 2) updateStep2Ui(ids, i);
  else {
    $('#s3-prev').disabled = i <= 0;
    $('#s3-next').disabled = i >= n - 1;
    $('#s3-setview').hidden = walkMode;   // 全部の写真で出す（1枚目は initialView、ほかは photos[].view に入る）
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
    const cnt = arrowCount(ids[j], ids);
    const has = cnt > 0;
    const vw = hasPhotoView(doc.tour, ids[j]);
    $('.st-thumb-mark', b).textContent = (cnt > 1 ? `矢印${cnt}` : (has ? '✓' : 'なし')) + (vw ? ' 向き✓' : '');   // 分かれ道（矢印が2本以上）は数を出す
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
    const how = arriveHow(sel);
    for (const [bid, h] of [['arr-keep', 'keep'], ['arr-forward', 'forward'], ['arr-pick', 'pick']]) $(`#${bid}`).setAttribute('aria-pressed', String(how === h));
    $('#arr-keep').textContent = how === 'keep' ? 'そのまま ✓' : 'そのまま';
    $('#arr-forward').textContent = how === 'forward' ? '進む向き（おすすめ） ✓' : '進む向き（おすすめ）';
    $('#arr-pick').textContent = how === 'pick' ? 'えらんだ向き ✓（えらびなおす）' : '向きをえらぶ…';
    $('#s2-recheck').hidden = sel.recheck !== true;
    refreshArrowNums();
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
  autoStop();
  hideEnd();
  // 向きの優先順：①矢印の「着いたときの向き」 ②その写真の「最初に見る向き」（この向きで始める） ③今の向きのまま
  viewer.goToId(link.to, arriveOf(link) || photoViewOf(doc.tour, link.to)).then(() => {
    if (!ui.walked) { ui.walked = true; saveUi(); refreshChrome(); }
  }).catch(() => stageMsg('写真を読みこめませんでした。もう一度、矢印をタップしてみてね。', 4000));
}
/** 写真の矢印のない所をタップ：選んでいなければ矢印を置く／選んでいれば選ぶのをやめるだけ */
function onStageTap(cx, cy) {
  if (ui.step !== 2 || walkMode || !viewer || pick) return;
  if (sel) { select(null); return; }
  const q = viewer.screenToYawPitch(cx, cy);
  if (q) placeArrow(q.yaw, q.pitch);
}
function onArrowMove(link, final) {
  link.yaw = wrapYaw(link.yaw);
  link.pitch = clampPitch(link.pitch);
  if (final) { delete link.recheck; changed(); updateViewUi(); }   // なぞって直した＝向きを確かめた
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
  // 新しい矢印は、初めから「進む向き」で着く（値は changed() の中で計算される）
  const link = putLink(links(), { from: ids[i], to: ids[dest], yaw: wrapYaw(yaw), pitch: clampPitch(pitch), label: defaultLabel(i, dest), labelAuto: true, arrive: { yaw: 0, pitch: 0, how: 'forward' } });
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
  autoStop(); hideEnd();
  try { await viewer.go(0 - viewer.index, doc.tour.initialView); } catch (_) { stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000); return; }
  viewer.setView(doc.tour.initialView);
}

/** ③「まえの写真」「つぎの写真」：その写真の最初の向き（1枚目は initialView、ほかは photos[].view）で着く。無ければ今の向きのまま */
function walkStep(d) {
  if (!viewer || !viewer.running) return;
  autoStop(); hideEnd();
  const ids = usableIds();
  const j = viewer.index + d;
  if (j < 0 || j >= ids.length) return;
  viewer.go(d, photoViewOf(doc.tour, ids[j])).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000));
}

/** ③「いまの向きを、この写真の最初の向きにする」（全部の写真で出す） */
function setPhotoViewHere() {
  if (!viewer || !viewer.running || walkMode) return;
  const ids = usableIds();
  const id = ids[viewer.index];
  const k = photos().findIndex((p) => p.assetId === id);
  const snap = snapTour();
  if (!setPhotoView(doc.tour, id, viewer.getView())) return;
  changed(); updateViewUi();
  toast(k === 0 ? 'この向きで始まるようにしました。' : `${k + 1}枚目を開いたときの向きを決めました。`, {
    undo: () => { restoreTour(snap); changed(); updateViewUi(); },
  });
}

// ---- ③ ミニマップ（平面図があるとき。いまの写真＝だいだいの大きい丸・扇＝いま見ている向き・丸をタップするとその写真へ） ----
function stopFan() { clearInterval(fanTimer); fanTimer = null; }
function ensureMiniMap() {
  if (!mm) { mm = new MapView($('#mm-stage'), { canMoveSpots: false, nearestSpot: true, onSpotTap: mmTap }); mm.setLocked(!mmBig); }
  return mm;
}
function mmTap(id) {
  if (!viewer || !viewer.running || ui.step !== 3) return;
  const ids = usableIds();
  const j = ids.indexOf(id);
  if (j < 0 || j === viewer.index) return;
  autoStop(); hideEnd();
  viewer.goToId(id, photoViewOf(doc.tour, id)).catch(() => stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000));
}
/** ミニマップを、いまの写真に合わせて作りなおす（③だけ。平面図が無い・読めないときは出さない） */
function updateMinimap() {
  const box = $('#minimap'), showBtn = $('#mm-show');
  if (!box) return;
  const p = plan();
  const has = !!(doc && ui.step === 3 && p && planUrl() && viewer && viewer.running && !$('#view-panel').hidden);
  if (!has) { box.hidden = true; showBtn.hidden = true; stopFan(); return; }
  const want = ui.minimap !== 'hidden';
  box.hidden = !want; showBtn.hidden = want;
  if (!want) { stopFan(); mmSig = ''; return; }
  const m = ensureMiniMap();
  m.setImage(planUrl());
  const ids = usableIds();
  const cur = ids[Math.max(0, Math.min(viewer.index, ids.length - 1))];
  const spots = [];
  for (const id of ids) {
    const ph = photos().find((x) => x.assetId === id), q = posOf(ph);
    if (q) spots.push({ id, x: q.x, y: q.y, no: photos().indexOf(ph) + 1, cls: id === cur ? 'current' : '', aria: `${photos().indexOf(ph) + 1}枚目${ph.name ? ` ${ph.name}` : ''}に移る` });
  }
  m.setSpots(spots, null, () => true);
  m.setLines([]);
  const here = posOf(photos().find((x) => x.assetId === cur));
  $('#mm-note').hidden = !!here;
  const sig = `${p.assetId}|${spots.map((s) => s.id).join(',')}|${mmBig ? 'B' : 'S'}`;
  if (sig !== mmSig) { mmSig = sig; m.fitTo(spots.map((s) => ({ x: s.x, y: s.y })), 0.15); }   // 置いた丸ぜんぶが入るように
  else if (here && !m.isInView(here.x, here.y, 24)) m.centerOn(here.x, here.y);   // いまの丸が外に出たら、まんなかへ
  if (!fanTimer) fanTimer = setInterval(updateFan, 100);
  updateFan();
}
/** 扇：いまの丸から、いま見ている向き（bearing = 見ている yaw − その写真の「地図の上」の yaw）に60°開く。向きが分からない写真では出さない */
function updateFan() {
  if (!mm || !doc || ui.step !== 3 || $('#minimap').hidden || !viewer || !viewer.running) { if (ui.step !== 3 || !viewer || !viewer.running) stopFan(); return; }
  const ids = usableIds();
  const id = ids[Math.max(0, Math.min(viewer.index, ids.length - 1))];
  const here = posOf(photos().find((x) => x.assetId === id));
  if (!here) { mm.setMarker(null); return; }
  const b = fanBearing(viewer.getView().yaw, northOf(doc.tour, id, planPx(mm)));
  mm.setMarker(b == null ? null : { x: here.x, y: here.y, bearing: b });
}
function setMinimapBig(big) {
  mmBig = big;
  $('#minimap').classList.toggle('big', big);
  $('#mm-size').textContent = big ? '地図を小さく' : '地図を大きく';
  $('#mm-size').setAttribute('aria-pressed', String(big));
  if (mm) mm.setLocked(!big);   // 小さいときは、なぞっても動かない（写真の見回しとの取りあいを防ぐ）
  mmSig = '';
  updateMinimap();
}
function setMinimapShown(shown) {
  ui.minimap = shown ? 'show' : 'hidden'; saveUi();
  mmSig = '';
  updateMinimap();
}

// ---- ③ 最後の写真に着いたとき ----
function hideEnd() { clearTimeout(endTimer); $('#st-end').hidden = true; }
function showEndIfLast() {
  const n = usableIds().length;
  if (n >= 2 && viewer && viewer.index === n - 1) {
    $('#st-end').hidden = false;
    clearTimeout(endTimer);
    endTimer = setTimeout(() => { $('#st-end').hidden = true; }, 4000);
  } else hideEnd();
}

// ---- ③ 自動で歩く（学校説明会で流しっぱなしにする）：1枚目から番号の順に 5秒ずつ。画面にふれると止まる ----
const AUTO_MS = 5000;
function autoStop() {
  if (autoTimer == null) return;
  clearTimeout(autoTimer); autoTimer = null;
  const b = $('#s3-auto');
  if (b) { b.setAttribute('aria-pressed', 'false'); b.textContent = '自動で歩く'; }
}
async function autoStart() {
  if (!viewer || !viewer.running || autoTimer != null) return;
  hideEnd();
  const b = $('#s3-auto');
  b.setAttribute('aria-pressed', 'true'); b.textContent = '自動で歩くのをやめる';
  const ids = usableIds();
  const step = async () => {
    autoTimer = setTimeout(async () => {
      if (!viewer || !viewer.running) { autoStop(); return; }
      const i = viewer.index;
      if (i >= ids.length - 1) { autoStop(); stageMsg('ここが最後の写真です。', 4000); return; }
      const link = arrowsFrom(links(), ids[i], ids).find((l) => l.to === ids[i + 1]);
      const view = (link && arriveOf(link)) || photoViewOf(doc.tour, ids[i + 1]);
      try { await viewer.go(1, view); } catch (_) { autoStop(); return; }
      if (autoTimer != null) step();
    }, AUTO_MS);
  };
  try { await viewer.go(0 - viewer.index, doc.tour.initialView); } catch (_) { autoStop(); return; }
  viewer.setView(doc.tour.initialView);
  step();
}

// ---- ② 着いたときの向きを決める ----
function setArrive(how) {
  if (!sel || pick) return;
  const snap = snapTour();
  const link = sel;
  if (how === 'keep') delete link.arrive;
  else link.arrive = forwardArrive(doc.tour, link);
  delete link.recheck;
  changed(); updateViewUi();
  toast(how === 'keep' ? '着いたときの向きを「そのまま」にしました' : '着いたときの向きを「進む向き」にしました', {
    undo: () => { restoreTour(snap); sel = links().find((l) => l.from === link.from && l.to === link.to) || null; changed(); if (viewer) { viewer.setLinks(links()); viewer.setSelected(sel); } updateViewUi(); },
  });
}

async function startPick() {
  if (!sel || !viewer || !viewer.running || pick || ui.step !== 2) return;
  const link = sel;
  pick = { link, fromIndex: viewer.index, before: clone(link.arrive) };
  updateHistButtons();
  viewer.setSelected(null); viewer.setDraggable(null);
  viewer.setLinks([]);   // 行き先の写真の矢印は出さない
  $('#s2-bottom').hidden = true;
  $('#s2-arrows-row').hidden = true;
  $('#s2-pickbar').hidden = false;
  $('#st-frame').hidden = false;
  dismissCoach(); $('#st-coach').hidden = true;
  stageMsg('');
  refreshChrome();
  try {
    await viewer.goToId(link.to, arriveOf(link) || forwardArrive(doc.tour, link));
  } catch (_) {
    stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000);
    await finishPick(false);
    return;
  }
  updateViewUi();
}

/** 向きを決めるモードを終える（見た目をもどす）。もとの写真へもどる動きは finishPick が行う */
function endPick() {
  if (!pick) return;
  ui.index = pick.fromIndex;   // もとの写真にもどる
  pick = null;
  $('#s2-pickbar').hidden = true;
  $('#st-frame').hidden = true;
  if (ui.step === 2) { $('#s2-bottom').hidden = false; $('#s2-arrows-row').hidden = false; }
  updateHistButtons();
}
async function finishPick(ok) {
  if (!pick) return;
  const p = pick;
  const snap = ok ? snapTour() : null;
  if (ok) {
    p.link.arrive = { ...viewer.getView(), how: 'pick' };
    delete p.link.recheck;
  }
  pick = null;
  $('#s2-pickbar').hidden = true;
  $('#st-frame').hidden = true;
  $('#s2-bottom').hidden = false;
  $('#s2-arrows-row').hidden = false;
  updateHistButtons();
  if (ok) changed();
  if (!viewer || !viewer.running) return;
  viewer.setLinks(links());
  try { await viewer.goToId(p.link.from); } catch (_) { stageMsg('写真を読みこめませんでした。もう一度ボタンを押してみてね。', 4000); }
  viewer.lookAtLink(p.link);
  select(p.link);
  if (ok) toast('着いたときの向きを決めました', { undo: () => { restoreTour(snap); sel = links().find((l) => l.from === p.link.from && l.to === p.link.to) || null; changed(); if (viewer) { viewer.setLinks(links()); viewer.setSelected(sel); } updateViewUi(); } });
}

// ---- ② 矢印の大きさ（小・中・大。tour.style.arrowSize） ----
const arrowSize = () => { const s = doc && doc.tour.style && doc.tour.style.arrowSize; return ARROW_SCALE[s] ? s : 'medium'; };
function updateSizeButtons() {
  if (!doc) return;
  for (const b of $$('.st-size .btn')) b.setAttribute('aria-pressed', String(b.dataset.size === arrowSize()));
}
function setArrowSize(size) {
  if (!ARROW_SCALE[size] || size === arrowSize()) return;
  doc.tour.style = { ...(doc.tour.style || {}), arrowSize: size };
  changed();
  if (viewer) viewer.setArrowScale(ARROW_SCALE[size]);
  updateSizeButtons();
}

// ============================================================
// ステップ④ 保存する
// ============================================================
function renderStep4() {
  if (!$('#jx-view').hidden) jxShowText();   // 開いたままなら、いまの中身に更新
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
  const pl = plan(), pr = planProgress(doc.tour);
  $('#s4-sum4').hidden = !pl;   // 地図（平面図）があるときだけ
  $('#s4-sum4').textContent = pl ? `地図：${pl.name || '平面図'}（地図に置いた写真 ${pr.placed} / ${pr.total} 枚）` : '';
  const np = ids.filter((id) => { const p = photos().find((x) => x.assetId === id); return p && p.flags && p.flags.person === true; }).length;
  $('#s4-sum3').hidden = np === 0;
  $('#s4-sum3').textContent = `人が写っている写真が${np}枚あります。公開する前に、見直してね`;
  renderInspect();
  // 写真ごとにコピー（1枚目〜N枚目、それぞれ「コピー」）
  $('#s4-photo-list').replaceChildren(...photos().map((p, i) => el('li', { class: 'st-photocopy-row' },
    el('span', {}, `${i + 1}枚目`, p.name ? el('small', {}, `　${p.name}`) : null),
    el('button', { class: 'btn', type: 'button', 'aria-label': `${i + 1}枚目の設定をコピー`, onclick: () => copyPhoto(i) }, 'コピー'))));
  $('#s4-photos').hidden = photos().length === 0;
}

/** ④の点検：行き止まり・行けない写真・帰りの矢印・名前・着いたときの向き・人が写っている写真。各行に「直しに行く」 */
function renderInspect() {
  const ids = usableIds();
  const r = inspectTour(doc.tour, ids);
  const no = (id) => photos().findIndex((p) => p.assetId === id) + 1;
  const nums = (arr) => arr.map((id) => `${no(id)}枚目`).join('・');
  const goStep2 = (id) => { ui.index = Math.max(0, ids.indexOf(id)); showStep(2); };
  const rows = [];
  const row = (text, label, fn) => rows.push(el('li', { class: 'st-inspect-row' }, el('span', {}, text), label ? el('button', { class: 'btn', type: 'button', onclick: fn }, label) : null));
  if (r.deadEnd.length) row(`行き止まり（矢印が出ていない）：${nums(r.deadEnd)}`, `${no(r.deadEnd[0])}枚目の矢印を直しに行く`, () => goStep2(r.deadEnd[0]));
  if (r.isolated.length) {
    const first = r.isolated[0];
    row(`スタートから行けない写真：${nums(r.isolated)}`, '矢印を直しに行く', () => goStep2(ids[Math.max(0, ids.indexOf(first) - 1)]));
  }
  if (r.oneWay.length) {
    const l = r.oneWay[0];
    row(`帰りの矢印が無い矢印：${r.oneWay.length}こ（例：${no(l.from)}枚目 → ${no(l.to)}枚目）`, '直しに行く', () => goStep2(l.to));
  }
  if (r.recheck.length) {
    const l = r.recheck[0];
    row(`差しかえた写真につながる矢印で、向きの確認がまだのもの：${r.recheck.length}こ`, '直しに行く', () => goStep2(l.from));
  }
  if (r.unplaced.length) row(`地図に置いていない写真：${nums(r.unplaced)}`, '①で地図に置く', () => { ui.s1mode = 'plan'; showStep(1); });
  if (r.noName.length) row(`名前が無い写真：${nums(r.noName)}`, '①で名前をつける', () => showStep(1));
  if (r.person.length) row(`人が写っている印の写真：${nums(r.person)}（公開する前に見直そう）`, '①で見直す', () => showStep(1));
  if (r.keepArrive.length) row(`着いたときの向きが「そのまま」の矢印：${r.keepArrive.length}こ`, null, null);
  $('#s4-inspect-list').replaceChildren(...rows);
  $('#s4-inspect-ok').hidden = rows.length > 0;
  const b = $('#s4-all-forward');
  b.hidden = r.keepArrive.length === 0;
  b.textContent = `全部の矢印を「進む向き」にする（${r.keepArrive.length}こ）`;
  b.onclick = () => {
    const snap = snapTour();
    const targets = links().filter((l) => linkValid(l) && !arriveOf(l));
    for (const l of targets) l.arrive = forwardArrive(doc.tour, l);
    changed(); renderStep4();
    toast(`${targets.length}この矢印を「進む向き」にしました`, { undo: () => { restoreTour(snap); changed(); renderStep4(); } });
  };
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
      openDoc(d, { step: clampStep(u.step), index: u.index | 0, back: u.back !== false, coached: !!u.coached, walked: !!u.walked, exported: !!u.exported,
        s1mode: u.s1mode === 'plan' ? 'plan' : 'list', minimap: u.minimap === 'hidden' ? 'hidden' : 'show', planLines: u.planLines === 'arrows' ? 'arrows' : 'order', planCoached: !!u.planCoached, nums: u.nums === 'show' ? 'show' : 'hidden' });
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
  $('#s1-title').oninput = (e) => { doc.title = e.target.value; changed('title'); };
  $('#s1-main').onclick = () => { if (photos().length < 2) openPhotoDialog('sample'); else requestStep(2); };
  $('#s1-more').onclick = () => openPhotoDialog('sample');
  bindReorder();
  bindPhotoDialog();
  bindPreview();
  bindPlan();
  $('#mm-size').onclick = () => setMinimapBig(!mmBig);
  $('#mm-hide').onclick = () => setMinimapShown(false);
  $('#mm-show').onclick = () => setMinimapShown(true);

  // やり直し（上の帯）
  $('#st-undo').onclick = undo;
  $('#st-redo').onclick = redo;
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || !doc || $('#screen-edit').hidden) return;
    if (/^(INPUT|TEXTAREA)$/.test((e.target && e.target.tagName) || '') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
  });

  // ②：着いたときの向き・矢印の大きさ
  $('#arr-keep').onclick = () => setArrive('keep');
  $('#arr-forward').onclick = () => setArrive('forward');
  $('#arr-pick').onclick = startPick;
  $('#arr-ok').onclick = () => finishPick(true);
  $('#arr-cancel').onclick = () => finishPick(false);
  $('#arr-checked').onclick = () => { if (sel) { delete sel.recheck; changed(); updateViewUi(); } };
  for (const b of $$('.st-size .btn')) b.onclick = () => setArrowSize(b.dataset.size);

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
  $('#s3-setview').onclick = setPhotoViewHere;
  $('#s3-copyphoto').onclick = copyCurrentPhoto;
  $('#s2-copyphoto').onclick = copyCurrentPhoto;
  $('#pv-copyphoto').onclick = () => { const k = photos().findIndex((p) => p.assetId === usableIds()[pvIndex]); if (k >= 0) copyPhoto(k); };
  buildArrowNums();
  buildPlanPos();
  bindPaste();
  $('#s3-prev').onclick = () => walkStep(-1);
  $('#s3-next').onclick = () => walkStep(1);
  $('#s3-auto').onclick = () => { if (autoTimer != null) autoStop(); else autoStart(); };
  $('#st-end-start').onclick = walkToStart;
  $('#st-host').addEventListener('pointerdown', () => { autoStop(); });   // 画面にふれたら、自動で歩くのを止める
  $('#s3-main').onclick = () => requestStep(4);

  // ④
  $('#doc-title').oninput = (e) => { doc.title = e.target.value; changed('title'); renderStep4Warn(); };
  $('#doc-author').oninput = (e) => { doc.author = e.target.value; changed('author'); renderStep4Warn(); };
  $('#s4-main').onclick = exportDoc;
  $('#st-copylink').onclick = copyLink;
  wireJx();
}
function renderStep4Warn() { $('#s4-warn').hidden = !!ui.exported; }

async function init() {
  panoUi = createPanoUi({
    root: $('#screen-edit'), host: $('#st-host'), xBtn: $('#st-x'), hintEl: $('#st-hint'), gyroBtn: $('#s3-gyro'),
    getViewer: () => viewer, onMessage: stageMsg,
  });
  bindStart();
  bindEdit();
  initHuds();
  // テスト用の窓口：URL に ?debug=1 が付いたときだけ。viewer が実際に向いている向きを読む（ふつうの URL では出さない）
  if (PARAMS.get('debug') === '1') window.__svDebug = {
    getView: () => (viewer && viewer.running ? viewer.getView() : null),
    get index() { return viewer && viewer.running ? viewer.index : -1; },
    get id() { return viewer && viewer.running ? viewer.ids[viewer.index] : null; },
    get walkMode() { return walkMode; },
    get title() { return doc ? doc.title : null; },
  };
  if (TEST) window.__sv = { doc: () => doc, viewer: () => viewer, ui: () => ui, previewViewer: () => previewViewer, minimap: () => mm, planMap: () => planMap, planSel: () => planSel, pick: () => pick, hist: () => ({ undo: hist.undo.length, redo: hist.redo.length }) };   // 試験のためだけ（ふつうの URL では出さない）

  // 1枚版（ひとつの HTML）では、地図ツールのページへのリンクが切れるので出さない
  if (window.__SINGLE_FILE) $('#link-map').parentElement.hidden = true;
  // 見本をコピーして直す：つくる用ページだけ。1枚版（写真3枚）・体験用では出さない
  $('#btn-copy-sample').hidden = !SV_EDIT || !!window.__SINGLE_FILE;

  const linked = await readLinkDoc();   // URL に #w= か #j= があるか（あれば、見る＝歩く画面で開く）
  if (linked && linked.doc) {
    startWalkLink(linked.doc);
  } else if (!SV_EDIT || PARAMS.get('walk') === 'sample') {
    // 数値の帯を「出す」にした人は、見本を歩くときも出したまま（自動保存の ui の nums だけ引きつぐ）
    try { const u = (AUTOSAVE && SV_EDIT) ? await idbGet('ui') : null; if (u && u.nums === 'show') ui = { ...ui, nums: 'show' }; } catch (_) { /* 無視 */ }
    startWalk(false);   // 体験用ページ：はじめの画面を出さずに、見本をすぐ歩けるようにする
  } else {
    // 端末の空きが少ないとき、ブラウザが自動保存を消さないよう頼む（許可されなくても動く）
    try { if (AUTOSAVE && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) { /* 無視 */ }
    // 「帰りの矢印」「最初の案内を出したか」は、前に使ったときの状態を引きつぐ
    try {
      const u = AUTOSAVE ? await idbGet('ui') : null;
      if (u) ui = { ...ui, back: u.back !== false, coached: !!u.coached, planCoached: !!u.planCoached, nums: u.nums === 'show' ? 'show' : 'hidden' };
    } catch (_) { /* 無視 */ }
    showStart();
  }
  if (linked && linked.error) {
    // 壊れたリンク：やさしい案内を出す（はじめの画面・体験用では見本が開く）
    $('#start-msg').textContent = linked.error;
    guide('リンクを開けませんでした', linked.error);
  }
  window.addEventListener('hashchange', async () => {
    const l = await readLinkDoc();
    if (l && l.doc) startWalkLink(l.doc); else if (l && l.error) guide('リンクを開けませんでした', l.error);
  });

  // オフライン用（https か localhost のときだけ）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
