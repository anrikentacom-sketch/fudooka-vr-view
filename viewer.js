// viewer.js：360度ビュー（three.js コアのみ）。
// ドラッグ／ピンチ、端末の傾き（iOS は requestPermission）、左右2画面（ゴーグル）。
// 傾きの計算は、three.js の旧 DeviceOrientationControls（MIT License）の考え方を自前で小さく書き直したもの。
import * as THREE from 'three';

const DEG = Math.PI / 180;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Q_FIX = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // 端末の「上」を -Z 向きにそろえる

// ---- ストリートビューの矢印（pano.links）の絵と大きさ ----
const ARROW_R = 400;                  // 矢印を置く球の半径（写真の球は 500）
const ARROW_W = 64, ARROW_H = 90;     // 矢印の札の大きさ（円の直径 64、下にラベル）。canvas 256x360 を 1/4 にした大きさ
const ARROW_CIRCLE_R = 32;            // 円の半径（上の大きさと同じ単位）

/** 矢印の絵を canvas に描く。白地に濃い縁・半透明。下に名前の札。selected なら黄色の輪を足す */
function drawArrowCanvas(label, selected) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 360;
  const g = c.getContext('2d');
  if (selected) {
    g.beginPath(); g.arc(128, 128, 116, 0, Math.PI * 2);
    g.lineWidth = 20; g.strokeStyle = '#ffd23f'; g.stroke();
  }
  g.beginPath(); g.arc(128, 128, 108, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.82)'; g.fill();
  g.lineWidth = 12; g.strokeStyle = 'rgba(28,36,48,0.92)'; g.stroke();
  g.lineWidth = 22; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = 'rgba(28,36,48,0.92)';
  for (const dy of [0, 44]) {
    g.beginPath(); g.moveTo(74, 136 + dy); g.lineTo(128, 82 + dy); g.lineTo(182, 136 + dy); g.stroke();
  }
  const text = String(label || '').trim();
  if (text) {
    let size = 60, shown = text;
    const font = (s) => `700 ${s}px -apple-system, "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif`;
    g.font = font(size);
    while (size > 36 && g.measureText(shown).width > 212) { size -= 4; g.font = font(size); }
    while (shown.length > 1 && g.measureText(shown).width > 212) shown = shown.slice(0, -1);
    if (shown !== text) shown += '…';
    const w = Math.min(248, g.measureText(shown).width + 40);
    const x = 128 - w / 2, y = 256, h = 96, r = 28;
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    g.fillStyle = 'rgba(255,255,255,0.92)'; g.fill();
    g.lineWidth = 6; g.strokeStyle = 'rgba(28,36,48,0.92)'; g.stroke();
    g.fillStyle = '#1c2430'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(shown, 128, y + h / 2 + 2);
  }
  return c;
}

export class PanoViewer {
  /**
   * @param {HTMLElement} host canvas を入れる箱（大きさを持っていること）
   * @param {{onTap?:()=>void}} opts
   */
  constructor(host, opts = {}) {
    this.arrows = [];   // 画面の中の矢印（スプライト）
    this.host = host;
    this.onTap = opts.onTap || (() => {});
    this.yaw = 0; this.pitch = 0; this.fov = 75; // yaw は右向きが正（度ではなくラジアン）
    this.gyro = false; this.stereo = false; this.running = false;
    this.devQ = new THREE.Quaternion();
    this.gyroOffset = 0; this.needAlign = false; this.gotOri = false;
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this.tmpQ = new THREE.Quaternion(); this.tmpQ2 = new THREE.Quaternion();
    this.ptrs = new Map(); this.gesture = null;

    this.renderer = new THREE.WebGLRenderer({ antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.canvas = this.renderer.domElement;
    host.append(this.canvas);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.fov, 1, 0.1, 1100);
    const geo = new THREE.SphereGeometry(500, 64, 32);
    geo.scale(-1, 1, 1); // 内側から見る
    this.mat = new THREE.MeshBasicMaterial({ color: 0x222222 });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.rotation.y = -Math.PI / 2; // 画像の中央が、最初に見える正面になるように回す
    this.scene.add(this.mesh);
    this.texture = null;
    this.token = 0;
    this._clearAll();
    this.onIndex = () => {}; this.onLoading = () => {};

    this._bindPointer();
    this._onOri = (e) => this._handleOrientation(e);
    this._onVis = () => {};
    new ResizeObserver(() => this._resize()).observe(host);
    this._resize();
    this._loop = this._loop.bind(this);
  }

  /**
   * 写真を読み込んで表示を始める。
   * @param {string|string[]} urls 写真のURL。配列なら連続写真（歩く順番）
   * @param {{yaw?:number,pitch?:number,fov?:number}} view 最初の向き（度）
   * @param {{onIndex?:(i:number,n:number)=>void, onLoading?:(on:boolean)=>void,
   *   ids?:string[], links?:object[], onArrow?:(link:object)=>void, onError?:()=>void, startIndex?:number}} hooks
   *   ids = urls と同じ順の assetId。links = pano.links（from が今の写真のものを矢印で出す）。
   *   onArrow を渡さなければ、矢印のタップは to の写真へ進む。
   */
  async open(urls, view, hooks = {}) {
    this._clearAll();
    this.urls = Array.isArray(urls) ? urls.slice() : [urls];
    this.ids = Array.isArray(hooks.ids) ? hooks.ids.slice() : [];
    this.links = Array.isArray(hooks.links) ? hooks.links : [];
    this.onArrow = hooks.onArrow || null;
    this.onArrowMove = hooks.onArrowMove || null;   // 動かせる矢印（setDraggable）をなぞったとき onArrowMove(link, final)
    this.onError = hooks.onError || (() => {});
    this.onIndex = hooks.onIndex || (() => {});
    this.onLoading = hooks.onLoading || (() => {});
    const v = view || {};
    this.yaw = (v.yaw || 0) * DEG; this.pitch = (v.pitch || 0) * DEG; this.fov = v.fov || 75;
    this.gyro = false; this.stereo = false;
    const start = Math.min(Math.max(0, hooks.startIndex | 0), this.urls.length - 1);
    await this._goTo(start);   // 読めなければ例外（呼び出し側がお知らせを出す）
    if (!this.urls.length) return;   // 読みこみ中に閉じられた
    this._resize();
    this.start();
  }

  /** 連続写真を delta 枚ぶん動く（-1 = まえ、+1 = つぎ）。view（{yaw,pitch,fov?}）を渡したときだけ、新しい写真を出す瞬間にその向きにする（渡さなければ今の向きのまま）。読めなければ例外 */
  go(delta, view) {
    const i = this.index + delta;
    if (i < 0 || i >= this.urls.length || i === this.index) return Promise.resolve();
    return this._goTo(i, view);
  }

  /** assetId の写真へ進む（ids に無ければ何もしない）。view は go と同じ。読めなければ例外 */
  goToId(id, view) {
    const i = this.ids.indexOf(id);
    if (i < 0 || i === this.index) return Promise.resolve();
    return this._goTo(i, view);
  }

  /** 矢印の大きさの倍率（既定 1。つくる画面の「矢印の大きさ」）。いまの矢印にもすぐ効く */
  setArrowScale(s) {
    this.arrowScale = (typeof s === 'number' && s > 0.2 && s < 4) ? s : 1;
    for (const a of this.arrows) a.scale.set(ARROW_W * this.arrowScale, ARROW_H * this.arrowScale, 1);
  }

  // ---- ストリートビューの矢印 ----
  /** links を差しかえて、矢印を描きなおす（つくる画面で、置いた矢印をすぐ見せるため） */
  setLinks(links) {
    this.links = Array.isArray(links) ? links : [];
    this._rebuildArrows();
  }
  /** 選んでいる矢印（黄色の輪が付く）。null で選ばない */
  setSelected(link) {
    this.selectedLink = link || null;
    this._rebuildArrows();
  }
  /** いまの写真から出ている（見える）矢印の links の並び */
  visibleLinks() { return this.arrows.map((a) => a.userData.link); }
  /** 矢印の絵（スプライト）を、link の yaw/pitch の位置に置く */
  _placeArrow(sp, l) {
    const y = l.yaw * DEG, p = Math.max(-89, Math.min(89, l.pitch)) * DEG;
    sp.position.set(Math.cos(p) * Math.sin(y), Math.sin(p), -Math.cos(p) * Math.cos(y)).multiplyScalar(ARROW_R);
  }
  /** カメラの向き・画角・縦横比を、いまの canvas の大きさに合わせる（画面の点と向きを行き来する計算の前に呼ぶ） */
  _syncCamera(rect) {
    this._applyCamera();
    this.camera.fov = this.fov; this.camera.aspect = rect.width / rect.height;
    this.camera.updateProjectionMatrix(); this.camera.updateMatrixWorld(true);
  }

  // ---- つくる画面で使う足し算（今の呼び出し方は変えない） ----
  /** 画面の点（clientX/Y）→ 向き { yaw, pitch }（度。右が正・上が正。getView() と同じ）。canvas が見えていなければ null */
  screenToYawPitch(cx, cy) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this._syncCamera(rect);
    const nx = ((cx - rect.left) / rect.width) * 2 - 1, ny = -(((cy - rect.top) / rect.height) * 2 - 1);
    const d = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
    // 矢印を置く式 x = cos p·sin y, z = −cos p·cos y の逆
    const pitch = Math.asin(Math.max(-1, Math.min(1, d.y))) / DEG;
    let yaw = Math.atan2(d.x, -d.z) / DEG;
    yaw = Math.round(yaw * 10) / 10;
    return { yaw, pitch: Math.max(-85, Math.min(85, Math.round(pitch * 10) / 10)) };
  }
  /** link の矢印が、いま画面のどこにあるか { x, y（clientX/Y）, front（前にあるか） }。いまの写真に無ければ null */
  linkToScreen(link) {
    const sp = this.arrows.find((a) => a.userData.link === link);
    const rect = this.canvas.getBoundingClientRect();
    if (!sp || !rect.width || !rect.height) return null;
    this._syncCamera(rect);
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const v = sp.position.clone().project(this.camera);
    return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height, front: dir.dot(sp.position) > 0 };
  }
  /** 見る向きを変える（傾き中は何もしない） */
  setView({ yaw, pitch, fov } = {}) {
    if (this.gyro) return;
    if (typeof yaw === 'number') this.yaw = yaw * DEG;
    if (typeof pitch === 'number') this.pitch = Math.max(-85, Math.min(85, pitch)) * DEG;
    if (typeof fov === 'number') this.fov = Math.min(100, Math.max(30, fov));
  }
  /** 矢印のほうへ向きを変える（矢印の下の名前の札も見えるよう、上下は矢印の半分だけ） */
  lookAtLink(link) {
    if (!link) return;
    this.setView({ yaw: link.yaw, pitch: (typeof link.pitch === 'number' ? link.pitch : 0) / 2 });
  }
  /** 画面の点にある矢印の link（無ければ null）。_hitArrow を外から呼べるようにしたもの */
  hitArrowAt(cx, cy) { return this._hitArrow(cx, cy); }
  /** なぞって動かしてよい矢印を決める（null で、動かせる矢印なし）。動かしている間は hooks.onArrowMove(link, final) が呼ばれる */
  setDraggable(link) { this.dragLink = link || null; }
  _disposeArrows() {
    for (const a of this.arrows) {
      this.scene.remove(a);
      if (a.material.map) a.material.map.dispose();
      a.material.dispose();
    }
    this.arrows = [];
  }
  _rebuildArrows() {
    this._disposeArrows();
    const here = this.ids[this.shownIndex];
    if (!here) return;
    for (const l of this.links) {
      if (!l || typeof l !== 'object' || l.from !== here) continue;
      const to = this.ids.indexOf(l.to);
      if (to < 0 || to === this.shownIndex) continue;                    // 行き先の写真が無い・自分自身
      if (typeof l.yaw !== 'number' || typeof l.pitch !== 'number' || !isFinite(l.yaw + l.pitch)) continue;
      const tex = new THREE.CanvasTexture(drawArrowCanvas(l.label, l === this.selectedLink));
      tex.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
      this._placeArrow(sp, l);
      sp.scale.set(ARROW_W * (this.arrowScale || 1), ARROW_H * (this.arrowScale || 1), 1);
      sp.center.set(0.5, 1 - 128 / 360);   // 円の中心を、指定の向きに合わせる
      sp.renderOrder = 10;
      sp.userData.link = l;
      this.scene.add(sp);
      this.arrows.push(sp);
    }
  }
  /** 画面の座標（clientX/Y）にある矢印の link。無ければ null。円と下のラベルを含み、44px 以上の広さを確保 */
  _hitArrow(cx, cy) {
    if (this.stereo || !this.arrows.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this._applyCamera();
    this.camera.fov = this.fov; this.camera.aspect = rect.width / rect.height;
    this.camera.updateProjectionMatrix(); this.camera.updateMatrixWorld(true);
    const ppu = (rect.height / 2) / (Math.tan(this.fov * DEG / 2) * ARROW_R);   // 1単位あたりの画面px
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const v = new THREE.Vector3();
    let best = null;
    for (const sp of this.arrows) {
      if (dir.dot(sp.position) <= 0) continue;   // うしろ向き
      v.copy(sp.position).project(this.camera);
      const sx = rect.left + (v.x + 1) / 2 * rect.width, sy = rect.top + (1 - v.y) / 2 * rect.height;
      const dx = cx - sx, dy = cy - sy;
      const sc = this.arrowScale || 1;
      const half = Math.max(ARROW_CIRCLE_R * sc * ppu * 1.2, 26);
      const down = Math.max((ARROW_H - ARROW_W + ARROW_CIRCLE_R) * sc * ppu * 1.1, 26);
      if (Math.abs(dx) <= half && dy >= -half && dy <= down) {
        const d = Math.hypot(dx, dy);
        if (!best || d < best.d) best = { d, link: sp.userData.link };
      }
    }
    return best ? best.link : null;
  }
  _arrowTapped(link) {
    if (this.onArrow) { this.onArrow(link); return; }
    // 「着いたときの向き」（link.arrive）があれば、その向きで着く。無い・形が悪いときは今までどおり向きを変えない
    const a = link.arrive;
    const ok = a && typeof a === 'object' && typeof a.yaw === 'number' && typeof a.pitch === 'number' && isFinite(a.yaw + a.pitch);
    this.goToId(link.to, ok ? a : null).catch(() => this.onError());
  }

  // ---- 写真（テクスチャ）のキャッシュ：いま表示中＋前後1枚ずつまで。それ以外は dispose ----
  _clearAll() {
    this._disposeArrows();
    this.ids = []; this.links = []; this.selectedLink = null; this.dragLink = null;
    this.token = (this.token || 0) + 1;   // 読みこみ中の古い要求を無効にする
    this.keep = new Set();
    for (const t of (this.cache || new Map()).values()) t.dispose();
    this.cache = new Map(); this.pending = new Map();
    this.texture = null; this.urls = []; this.index = 0; this.shownIndex = -1;
  }
  _prune() {
    for (const [u, t] of this.cache) if (!this.keep.has(u)) { t.dispose(); this.cache.delete(u); }
  }
  _getTex(url) {
    const hit = this.cache.get(url);
    if (hit) return Promise.resolve(hit);
    const waiting = this.pending.get(url);
    if (waiting) return waiting;
    const p = new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(url, resolve, undefined, () => reject(new Error('写真を読みこめませんでした')));
    }).then((tex) => {
      this.pending.delete(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
      if (!this.keep.has(url)) { tex.dispose(); return tex; }   // 読みこみ中に、いらなくなった（閉じた・遠くへ進んだ）
      this.cache.set(url, tex);
      return tex;
    }, (e) => { this.pending.delete(url); throw e; });
    this.pending.set(url, p);
    return p;
  }
  async _goTo(i, view) {
    const token = ++this.token;
    const prevShown = this.shownIndex;
    this.index = i;
    this.keep = new Set([i - 1, i, i + 1].filter((k) => k >= 0 && k < this.urls.length).map((k) => this.urls[k]));
    this._prune();
    this.onIndex(i, this.urls.length);
    this.onLoading(true);
    let tex;
    try {
      tex = await this._getTex(this.urls[i]);
    } catch (e) {
      if (token === this.token) {
        this.onLoading(false);
        this.index = prevShown >= 0 ? prevShown : 0;   // 表示は前の写真のまま
        this.keep = new Set([this.index - 1, this.index, this.index + 1].filter((k) => k >= 0 && k < this.urls.length).map((k) => this.urls[k]));
        this.onIndex(this.index, this.urls.length);
      }
      throw e;
    }
    if (token !== this.token) return;   // もっと新しい切りかえが始まっている
    if (!this.cache.has(this.urls[i])) { throw new Error('写真を読みこめませんでした'); }
    if (view && typeof view === 'object') this.setView(view);   // 新しい写真を出す直前に向きを変える（回転のアニメーションはしない）
    this.texture = tex;
    this.mat.map = tex; this.mat.color.set(0xffffff); this.mat.needsUpdate = true;
    this.shownIndex = i;
    this._rebuildArrows();   // この写真から出る矢印に入れかえる
    this.onLoading(false);
    // 前後1枚を先読み（失敗しても無視）
    for (const k of [i + 1, i - 1]) if (k >= 0 && k < this.urls.length) this._getTex(this.urls[k]).catch(() => {});
  }

  start() {
    if (this.running) return;
    this.running = true;
    requestAnimationFrame(this._loop);
  }

  /** 閉じる：描画を止め、写真（テクスチャ）を捨てる */
  close() {
    this.running = false;
    this.setStereo(false);
    this._stopGyro();
    this.mat.map = null; this.mat.color.set(0x222222); this.mat.needsUpdate = true;
    this._clearAll();   // キャッシュしていた写真もすべて dispose
  }

  /** いまの向き（度）。「この向きで始める」で保存する値 */
  getView() {
    if (this.gyro && this.gotOri) this._syncAnglesFromCamera();
    return {
      yaw: Math.round(this.yaw / DEG * 10) / 10,
      pitch: Math.round(this.pitch / DEG * 10) / 10,
      fov: Math.round(this.fov),
    };
  }

  /**
   * 傾きで見る ON/OFF。iOS は許可ダイアログが出る。
   * ※ iOS の許可は「ボタンを押した処理の中」で呼ぶ必要があるので、呼び出し側は await の前に呼ぶこと。
   * @returns {Promise<'on'|'off'|'denied'|'unsupported'|'noevents'>}
   */
  async setGyro(on) {
    if (!on) { this._stopGyro(); return 'off'; }
    if (typeof DeviceOrientationEvent === 'undefined') return 'unsupported';
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      let r;
      try { r = await DeviceOrientationEvent.requestPermission(); } catch (e) { return 'denied'; }
      if (r !== 'granted') return 'denied';
    }
    this.gotOri = false; this.needAlign = true;
    window.addEventListener('deviceorientation', this._onOri);
    this.gyro = true;
    await new Promise((r) => setTimeout(r, 1200));
    if (!this.gotOri) { this._stopGyro(); return 'noevents'; }
    return 'on';
  }

  setStereo(on) {
    this.stereo = on;
    if (!on) this.renderer.setScissorTest(false);
    this._resize();
  }

  _stopGyro() {
    if (this.gyro && this.gotOri) this._syncAnglesFromCamera();
    this.gyro = false;
    window.removeEventListener('deviceorientation', this._onOri);
  }

  // ---- 傾き ----
  _handleOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    this.gotOri = true;
    // 画面の向き：iPhone・iPad（Safari）は window.orientation（0・90・-90・180）を優先する。
    // iPad では screen.orientation.angle が、端末の傾き（alpha・beta・gamma）の基準と合わず、画面が90度回って見えることがあったため（11/30 本人の実機）
    const orient = ((typeof window.orientation === 'number') ? window.orientation
      : ((screen.orientation && screen.orientation.angle != null) ? screen.orientation.angle : 0)) * DEG;
    this.euler.set(e.beta * DEG, e.alpha * DEG, -e.gamma * DEG, 'YXZ');
    this.devQ.setFromEuler(this.euler);
    this.devQ.multiply(Q_FIX);
    this.devQ.multiply(this.tmpQ.setFromAxisAngle(Z_AXIS, -orient));
    if (this.needAlign) {
      // 傾きを入れた瞬間の「見ていた向き」を保つように、左右の差を覚える
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.devQ);
      this.gyroOffset = Math.atan2(f.x, -f.z) - this.yaw;
      this.needAlign = false;
    }
  }
  _syncAnglesFromCamera() {
    this._applyCamera();
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, f.y)));
    this.yaw = Math.atan2(f.x, -f.z);
  }
  _applyCamera() {
    if (this.gyro && this.gotOri) {
      this.tmpQ2.setFromAxisAngle(Y_AXIS, this.gyroOffset);
      this.camera.quaternion.copy(this.tmpQ2).multiply(this.devQ);
    } else {
      this.euler.set(this.pitch, -this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(this.euler);
    }
  }

  // ---- 指の操作（1本でドラッグ、2本でピンチ） ----
  _bindPointer() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('pointerdown', (e) => {
      try { c.setPointerCapture(e.pointerId); } catch (_) { /* 無視 */ }
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
      if (this.ptrs.size === 2) {
        const [a, b] = [...this.ptrs.values()];
        this.gesture = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, fov0: this.fov };
      } else if (this.ptrs.size === 1) {
        this.gesture = { type: 'drag', moved: false };
        // 動かしてよい矢印（setDraggable）の上から始めたときだけ、見回しではなく「矢印を動かす」にする
        if (this.dragLink && this.onArrowMove && this._hitArrow(e.clientX, e.clientY) === this.dragLink) {
          const q = this.screenToYawPitch(e.clientX, e.clientY);
          if (q) {
            let dy = this.dragLink.yaw - q.yaw;
            dy = ((dy + 540) % 360) - 180;   // -180〜180 に
            this.gesture = { type: 'arrow', moved: false, link: this.dragLink, dyaw: dy, dpitch: this.dragLink.pitch - q.pitch };
          }
        }
      }
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.ptrs.get(e.pointerId);
      if (!p || !this.gesture) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (this.gesture.type === 'pinch' && this.ptrs.size >= 2) {
        const [a, b] = [...this.ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        this.fov = Math.min(100, Math.max(30, this.gesture.fov0 * this.gesture.d0 / d));
      } else if (this.gesture.type === 'arrow') {
        if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 6) this.gesture.moved = true;
        if (this.gesture.moved) {
          const g = this.gesture, q = this.screenToYawPitch(e.clientX, e.clientY);
          if (q) {
            let yaw = q.yaw + g.dyaw;
            yaw = ((yaw + 540) % 360) - 180;
            g.link.yaw = Math.round(yaw * 10) / 10;
            g.link.pitch = Math.max(-85, Math.min(85, Math.round((q.pitch + g.dpitch) * 10) / 10));
            const sp = this.arrows.find((a) => a.userData.link === g.link);
            if (sp) this._placeArrow(sp, g.link);   // 絵の位置だけ動かす（毎回作りなおさない）
            if (this.onArrowMove) this.onArrowMove(g.link, false);
          }
        }
      } else if (this.gesture.type === 'drag') {
        if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 6) this.gesture.moved = true;
        const k = (this.fov * DEG) / Math.max(1, this.host.clientHeight); // 1px あたりの角度
        if (this.gyro && this.gotOri) {
          this.gyroOffset += dx * k;            // 傾き中は左右だけずらせる
        } else {
          this.yaw -= dx * k;                   // つかんで引っぱる向き
          this.pitch = Math.max(-85 * DEG, Math.min(85 * DEG, this.pitch + dy * k));
        }
      }
    });
    const end = (e) => {
      const p = this.ptrs.get(e.pointerId);
      if (!p) return;
      this.ptrs.delete(e.pointerId);
      const g = this.gesture;
      if (g && g.type === 'arrow') {
        if (g.moved) { if (this.onArrowMove) this.onArrowMove(g.link, e.type === 'pointerup'); }
        else if (performance.now() - p.t < 400 && e.type === 'pointerup') { e.svArrow = true; this._arrowTapped(g.link); }
      } else if (g && g.type === 'drag' && !g.moved && performance.now() - p.t < 400 && e.type === 'pointerup') {
        // なぞらずに軽く触れたときだけ、矢印を押したことにする。矢印があたったら、画面の右・左タップなどより優先
        const hit = this._hitArrow(e.clientX, e.clientY);
        if (hit) { e.svArrow = true; this._arrowTapped(hit); } else this.onTap(e.clientX, e.clientY);
      }
      this.gesture = this.ptrs.size === 1 ? { type: 'drag', moved: true } : null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.fov = Math.min(100, Math.max(30, this.fov * (e.deltaY > 0 ? 1.08 : 1 / 1.08)));
    }, { passive: false });
  }

  // ---- 描画 ----
  _resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = (this.stereo ? w / 2 : w) / h;
    this.camera.updateProjectionMatrix();
  }
  _loop() {
    if (!this.running) return;
    requestAnimationFrame(this._loop);
    if (document.hidden) return; // 見えていないときは描かない
    this._applyCamera();
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const r = this.renderer;
    if (this.stereo) {
      this.camera.fov = 80; // 左右2画面のときは固定
      this.camera.aspect = (w / 2) / h;
      this.camera.updateProjectionMatrix();
      r.setScissorTest(true);
      r.setViewport(0, 0, w / 2, h); r.setScissor(0, 0, w / 2, h); r.render(this.scene, this.camera);
      r.setViewport(w / 2, 0, w / 2, h); r.setScissor(w / 2, 0, w / 2, h); r.render(this.scene, this.camera);
      r.setScissorTest(false);
    } else {
      this.camera.fov = this.fov;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      r.setViewport(0, 0, w, h);
      r.render(this.scene, this.camera);
    }
  }
}
