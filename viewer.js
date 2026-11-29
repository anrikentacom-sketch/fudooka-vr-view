// viewer.js：360度ビュー（three.js コアのみ）。
// ドラッグ／ピンチ、端末の傾き（iOS は requestPermission）、左右2画面（ゴーグル）。
// 傾きの計算は、three.js の旧 DeviceOrientationControls（MIT License）の考え方を自前で小さく書き直したもの。
import * as THREE from 'three';

const DEG = Math.PI / 180;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Q_FIX = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // 端末の「上」を -Z 向きにそろえる

export class PanoViewer {
  /**
   * @param {HTMLElement} host canvas を入れる箱（大きさを持っていること）
   * @param {{onTap?:()=>void}} opts
   */
  constructor(host, opts = {}) {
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
   * @param {{onIndex?:(i:number,n:number)=>void, onLoading?:(on:boolean)=>void}} hooks
   */
  async open(urls, view, hooks = {}) {
    this._clearAll();
    this.urls = Array.isArray(urls) ? urls.slice() : [urls];
    this.onIndex = hooks.onIndex || (() => {});
    this.onLoading = hooks.onLoading || (() => {});
    const v = view || {};
    this.yaw = (v.yaw || 0) * DEG; this.pitch = (v.pitch || 0) * DEG; this.fov = v.fov || 75;
    this.gyro = false; this.stereo = false;
    await this._goTo(0);   // 読めなければ例外（呼び出し側がお知らせを出す）
    if (!this.urls.length) return;   // 読みこみ中に閉じられた
    this._resize();
    this.start();
  }

  /** 連続写真を delta 枚ぶん動く（-1 = まえ、+1 = つぎ）。向き（yaw/pitch/fov）はそのまま。読めなければ例外 */
  go(delta) {
    const i = this.index + delta;
    if (i < 0 || i >= this.urls.length || i === this.index) return Promise.resolve();
    return this._goTo(i);
  }

  // ---- 写真（テクスチャ）のキャッシュ：いま表示中＋前後1枚ずつまで。それ以外は dispose ----
  _clearAll() {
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
  async _goTo(i) {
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
    this.texture = tex;
    this.mat.map = tex; this.mat.color.set(0xffffff); this.mat.needsUpdate = true;
    this.shownIndex = i;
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
    const orient = ((screen.orientation && screen.orientation.angle != null)
      ? screen.orientation.angle : (window.orientation || 0)) * DEG;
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
      if (g && g.type === 'drag' && !g.moved && performance.now() - p.t < 400 && e.type === 'pointerup') this.onTap();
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
