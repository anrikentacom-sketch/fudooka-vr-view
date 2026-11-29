// 3Dマップ（試作）：生徒が作った校舎の3Dモデルの上に、スポットの丸を置き、タップで360度を開く。
// データは見本（samples/sample.json）と同じ。3Dの場所は samples/3d/pos3d.json（スポットの id → [x,y,z]）。
import * as THREE from 'three';
import { GLTFLoader } from './lib/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from './lib/jsm/controls/OrbitControls.js';
import { PanoViewer } from './viewer.js';

const $ = (s) => document.querySelector(s);
const stage = $('#stage');
const markersEl = $('#markers');

// ---- シーン ----
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
stage.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb9cde0);
scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7a88, 1.7));
const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(1, 2, 1.2); scene.add(sun);
const camera = new THREE.PerspectiveCamera(45, 1, 1, 3000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.12;
controls.maxPolarAngle = Math.PI * 0.49;   // 地面の下には回りこまない
controls.minDistance = 60; controls.maxDistance = 700;
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); layoutDirty = true;
}
window.addEventListener('resize', resize);

// ---- データ ----
let doc = null, pos3d = {}, model = null;
const markers = [];   // { spot, el, pos: Vector3, behind }
let selected = null, editing = false, layoutDirty = true;

function assetUrl(id) { const a = doc.assets && doc.assets[id]; return a ? (a.src || a.data || '') : ''; }
function seriesOf(sp) {
  const p = sp.pano || {};
  const ids = (p.series && p.series.length) ? p.series : (p.assetId ? [p.assetId] : []);
  return ids.map(assetUrl).filter(Boolean);
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids); return e;
}

function buildMarkers() {
  markers.forEach((m) => m.el.remove()); markers.length = 0;
  const spots = doc.floors[0].spots;
  spots.forEach((sp, i) => {
    const p = pos3d[sp.id];
    if (!p) return;   // 3Dの場所が決まっていないスポットは、3Dマップには出さない
    const ready = seriesOf(sp).length > 0;
    const b = el('button', { class: 'spot ' + (ready ? 'ready' : 'empty'), type: 'button', 'data-id': sp.id, 'aria-label': `${i + 1}番 ${sp.label}` },
      el('span', { class: 'dot' }, String(i + 1)), el('span', { class: 'chip' }, sp.label || ''));
    b.style.setProperty('--inv', '1');
    b.addEventListener('click', () => onMarker(sp));
    markersEl.append(b);
    markers.push({ spot: sp, el: b, pos: new THREE.Vector3(...p), behind: false });
  });
  layoutDirty = true;
}

function onMarker(sp) {
  if (editing) {
    selected = sp.id;
    markers.forEach((m) => m.el.classList.toggle('selected', m.spot.id === selected));
    showPos();
    return;
  }
  const urls = seriesOf(sp);
  if (!urls.length) { toast('ここには、まだ360度写真がつながっていません。'); return; }
  openPano(sp, urls);
}

// ---- 丸を画面に出す（毎フレーム）。校舎のかげになる丸はうすくする ----
const v = new THREE.Vector3();
const ray = new THREE.Raycaster();
let frame = 0;
function updateMarkers() {
  const w = window.innerWidth, h = window.innerHeight;
  frame++;
  for (const m of markers) {
    v.copy(m.pos).project(camera);
    const visible = v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15;
    m.sx = (v.x * 0.5 + 0.5) * w; m.sy = (-v.y * 0.5 + 0.5) * h;
    m.el.style.display = visible ? '' : 'none';
    m.el.style.left = m.sx + 'px'; m.el.style.top = m.sy + 'px';
    if (visible && model && frame % 6 === 0) {
      const dir = m.pos.clone().sub(camera.position); const dist = dir.length();
      ray.set(camera.position, dir.normalize()); ray.far = dist - 2;
      const hit = ray.intersectObject(model, true)[0];
      const behind = !!hit;
      if (behind !== m.behind) { m.behind = behind; m.el.classList.toggle('behind', behind); }
    }
  }
  if (layoutDirty) { layoutChips(); layoutDirty = false; }
}

// 名前の札が、ほかの丸・札と重ならないように置く（2Dの地図と同じ考え方）
function layoutChips() {
  const R = 25, sw = window.innerWidth, sh = window.innerHeight;
  const vis = markers.filter((m) => m.el.style.display !== 'none');
  const dots = vis.map((m) => ({ l: m.sx - R, r: m.sx + R, t: m.sy - R, b: m.sy + R }));
  const ov = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  const placed = [];
  vis.forEach((m, idx) => {
    const c = m.el.querySelector('.chip'); if (!c) return;
    c.style.left = ''; c.style.top = ''; c.style.transform = ''; c.style.margin = '';
    const cw = c.offsetWidth, ch = c.offsetHeight, x = m.sx, y = m.sy;
    const cands = [{ l: x + 28, t: y - ch / 2 }, { l: x - 28 - cw, t: y - ch / 2 }, { l: x - cw / 2, t: y + 27 }, { l: x - cw / 2, t: y - 27 - ch },
      { l: x + 20, t: y + 22 }, { l: x - 20 - cw, t: y + 22 }, { l: x + 20, t: y - 22 - ch }, { l: x - 20 - cw, t: y - 22 - ch }];
    let best = null;
    for (const k of cands) {
      const r = { l: k.l, t: k.t, r: k.l + cw, b: k.t + ch };
      let s = 0;
      dots.forEach((d, j) => { s += ov(r, d) * (j === idx ? 10 : 4); });
      placed.forEach((q) => { s += ov(r, q) * 6; });
      s += (Math.max(0, -r.l) + Math.max(0, r.r - sw) + Math.max(0, -r.t) + Math.max(0, r.b - sh)) * ch * 3;
      if (!best || s < best.s) best = { s, r, k };
    }
    placed.push(best.r);
    c.style.margin = '0'; c.style.transform = 'none';
    c.style.left = (best.k.l - (x - 22)) + 'px'; c.style.top = (best.k.t - (y - 22)) + 'px';
  });
}

controls.addEventListener('change', () => { layoutDirty = true; });

// ---- 丸の場所を直す（校舎をタップして、選んだ丸を動かす）----
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  const d = down; down = null;
  if (!editing || !selected || !d || !model) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 500) return;
  const ndc = new THREE.Vector2(e.clientX / window.innerWidth * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, camera);
  const hit = rc.intersectObject(model, true)[0];
  if (!hit) return;
  const m = markers.find((k) => k.spot.id === selected); if (!m) return;
  m.pos.copy(hit.point); m.pos.y += 8;   // 屋根や床の少し上に浮かせる
  pos3d[selected] = m.pos.toArray().map((q) => Math.round(q * 10) / 10);
  layoutDirty = true; showPos();
});
function showPos() {
  const m = markers.find((k) => k.spot.id === selected);
  $('#pos-out').textContent = m ? `${m.spot.label}： ${JSON.stringify(pos3d[selected])}` : '丸を1つ選んで、校舎の上をタップ';
}
$('#btn-edit3d').onclick = () => {
  editing = !editing; selected = null;
  $('#btn-edit3d').setAttribute('aria-pressed', String(editing));
  $('#btn-edit3d').textContent = editing ? '直すのをやめる' : '丸の場所を直す';
  $('#edit3d').hidden = !editing;
  $('#hint3d').textContent = editing ? '直したい丸をタップして、校舎のその場所をタップ。丸の場所は、あとでコピーして残せます。' : '指でなぞると回せます。2本の指で、広げると拡大・動かすと移動。丸をタップすると、その場所の360度が見られます。';
  markers.forEach((m) => m.el.classList.remove('selected')); showPos();
};
$('#btn-copy3d').onclick = async () => {
  const t = JSON.stringify(pos3d, null, 1);
  try { await navigator.clipboard.writeText(t); toast('場所をコピーしました。'); } catch (_) { toast('コピーできませんでした。'); }
};

let toastT = null;
function toast(text) { const h = $('#hint3d'); const old = h.textContent; h.textContent = text; clearTimeout(toastT); toastT = setTimeout(() => { h.textContent = editing ? '直したい丸をタップして、校舎のその場所をタップ。' : '丸をタップすると、その場所の360度が見られます。'; }, 2600); }

// ---- 360度ビュー（index.html と同じ部品・同じ操作）----
let viewer = null, pano = null;
function setPanoMsg(t, ms = 0) { const p = $('#pano-msg'); p.textContent = t; p.hidden = !t; if (ms) setTimeout(() => { p.hidden = true; }, ms); }
function updateSeriesUi(i, n) {
  $('#pano-series').hidden = n < 2; $('#overlay-pano').classList.toggle('has-series', n >= 2);
  $('#pano-count').textContent = `${i + 1} / ${n}`; $('#pano-prev').disabled = i <= 0; $('#pano-next').disabled = i >= n - 1;
}
let hintT = null;
function showHint(text, ms = 4500) {
  const h = $('#pano-hint'); clearTimeout(hintT); h.textContent = text; h.classList.remove('fade'); h.hidden = false;
  hintT = setTimeout(() => { h.classList.add('fade'); setTimeout(() => { h.hidden = true; }, 700); }, ms);
}
async function openPano(sp, urls) {
  const ov = $('#overlay-pano'); ov.hidden = false; ov.classList.remove('immersive', 'has-series');
  updateSeriesUi(0, urls.length); $('#pano-name').textContent = sp.label || ''; setPanoMsg(sp.note || '', 6000);
  $('#pano-gyro').setAttribute('aria-pressed', 'false'); $('#pano-gyro').textContent = '傾きで見る';
  try {
    if (!viewer) viewer = new PanoViewer($('#pano-host'), { onTap: () => {} });
    await viewer.open(urls, (sp.pano && sp.pano.initialView) || {}, { onIndex: updateSeriesUi, onLoading: (on) => { $('#pano-loading').hidden = !on; } });
  } catch (e) { closePano(); toast('360度写真を読みこめませんでした。'); }
}
function closePano() {
  if (viewer) viewer.close();
  const ov = $('#overlay-pano'); ov.hidden = true; ov.classList.remove('immersive', 'has-series');
  clearTimeout(hintT); $('#pano-hint').hidden = true;
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
}
$('#pano-close').onclick = closePano; $('#pano-x').onclick = closePano;
$('#pano-prev').onclick = () => viewer && viewer.go(-1).catch(() => {});
$('#pano-next').onclick = () => viewer && viewer.go(1).catch(() => {});
$('#pano-gyro').onclick = () => {
  if (!viewer) return;
  const on = !viewer.gyro;
  const gyroP = viewer.setGyro(on);   // 先に傾きの許可（iOS は押した直後でないと出ない）
  if (on && !(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function')) { const o = $('#overlay-pano'); try { (o.requestFullscreen || o.webkitRequestFullscreen).call(o); } catch (_) { /* 使えない端末 */ } }
  gyroP.then((r) => {
    $('#pano-gyro').setAttribute('aria-pressed', String(r === 'on')); $('#pano-gyro').textContent = r === 'on' ? '傾きをやめる' : '傾きで見る';
    if (r === 'on') {
      $('#overlay-pano').classList.add('immersive');
      showHint(viewer.urls.length >= 2 ? '画面の右をタップで「つぎの写真」、左で「まえの写真」。右上の × で終わります。' : '端末を動かして見回そう。右上の × で終わります。');
    } else { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {}); setPanoMsg('傾きは使えませんでした。ドラッグで見回せます。', 5000); }
  });
};
// 没入表示のとき、画面の右がわ・左がわをタップで写真を進める・もどす
(() => {
  const host = $('#pano-host'); let d0 = null;
  host.addEventListener('pointerdown', (e) => { d0 = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  host.addEventListener('pointerup', (e) => {
    const d = d0; d0 = null;
    if (!d || !$('#overlay-pano').classList.contains('immersive') || !viewer) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || performance.now() - d.t > 450) return;
    const r = e.clientX / window.innerWidth; const s = r > 0.7 ? 1 : (r < 0.3 ? -1 : 0);
    if (s) viewer.go(s).catch(() => {});
  });
})();

// ---- 読みこみ ----
// 3Dモデルは samples/3d/school.glb。.glb を配れない置き場所（Claude の Artifact など）では、同じ中身を base64 の文字にした
// samples/3d/school.glb.b64.txt から読む。
async function loadModel() {
  const loader = new GLTFLoader();
  try {
    return await loader.loadAsync('samples/3d/school.glb');
  } catch (e) {
    const r = await fetch('samples/3d/school.glb.b64.txt');
    if (!r.ok) throw e;
    const bin = Uint8Array.from(atob((await r.text()).trim()), (c) => c.charCodeAt(0));
    return await loader.parseAsync(bin.buffer, '');
  }
}

async function main() {
  resize();
  const [d, p] = await Promise.all([
    fetch('samples/sample.json').then((r) => r.json()),
    fetch('samples/3d/pos3d.json').then((r) => r.json()).catch(() => ({})),
  ]);
  doc = d; pos3d = p;
  const gltf = await loadModel();
  model = gltf.scene; scene.add(model);
  const box = new THREE.Box3().setFromObject(model);
  const c = box.getCenter(new THREE.Vector3()); const sz = box.getSize(new THREE.Vector3());
  // 足もとの地面（うすい色の板）
  const ground = new THREE.Mesh(new THREE.CircleGeometry(Math.max(sz.x, sz.z) * 1.5, 48), new THREE.MeshLambertMaterial({ color: 0xa9bda0 }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(c.x, box.min.y - 0.6, c.z); scene.add(ground);
  controls.target.set(c.x, c.y * 0.6, c.z);
  const dist = Math.max(sz.x, sz.z) * 1.35;
  // はじめは「ほぼ真上から」（真上から約12度の傾き）。丸は空中に浮かせてあるので、斜めだと建物の上でずれて見える
  setViewNow(TOP_POLAR, dist, 0);
  controls.update();
  buildMarkers();
  $('#loading3d').remove();
  renderer.setAnimationLoop(() => { stepTween(); controls.update(); renderer.render(scene, camera); updateMarkers(); });
}
// ---- 見え方の切りかえ：上から（真上に近い）／斜めから ----
const TOP_POLAR = THREE.MathUtils.degToRad(12), TILT_POLAR = THREE.MathUtils.degToRad(56);
let tween = null;
function setViewNow(polar, dist, azim) {
  const t = controls.target;
  camera.position.set(t.x + dist * Math.sin(polar) * Math.sin(azim), t.y + dist * Math.cos(polar), t.z + dist * Math.sin(polar) * Math.cos(azim));
  camera.lookAt(t);
}
function goView(polar) {
  const off = camera.position.clone().sub(controls.target);
  const dist = off.length(), polar0 = Math.acos(THREE.MathUtils.clamp(off.y / dist, -1, 1)), azim = Math.atan2(off.x, off.z);
  tween = { t0: performance.now(), polar0, polar, dist, azim };
}
function stepTween() {
  if (!tween) return;
  const k = Math.min(1, (performance.now() - tween.t0) / 450), e = k * k * (3 - 2 * k);
  setViewNow(tween.polar0 + (tween.polar - tween.polar0) * e, tween.dist, tween.azim);
  if (k >= 1) tween = null;
  layoutDirty = true;
}
function syncViewButtons() {
  const off = camera.position.clone().sub(controls.target);
  const polar = Math.acos(THREE.MathUtils.clamp(off.y / off.length(), -1, 1));
  const top = polar < THREE.MathUtils.degToRad(30);
  $('#btn-view-top').setAttribute('aria-pressed', String(top)); $('#btn-view-tilt').setAttribute('aria-pressed', String(!top));
}
$('#btn-view-top').onclick = () => goView(TOP_POLAR);
$('#btn-view-tilt').onclick = () => goView(TILT_POLAR);
controls.addEventListener('start', () => { tween = null; });
controls.addEventListener('change', syncViewButtons);

main().catch((e) => { $('#loading3d').textContent = '3Dモデルを読みこめませんでした：' + (e && e.message || e); });
