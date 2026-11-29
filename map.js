// map.js：平面図（地図）の表示。ドラッグで移動・ピンチで拡大・スポットの表示と操作。
// 座標はすべて「地図の左上を(0,0)、右下を(1,1)」とした割合で扱う。
import { el } from './spottypes.js';

export class MapView {
  /**
   * @param {HTMLElement} stage 地図を入れる箱
   * @param {{onSpotTap?:(id:string)=>void, onMapTap?:(x:number,y:number)=>void,
   *          onSpotMove?:(id:string,x:number,y:number,final:boolean)=>void, canMoveSpots?:boolean}} opts
   */
  constructor(stage, opts = {}) {
    this.stage = stage;
    this.opts = opts;
    this.url = null;
    this.w = 0; this.h = 0;     // 画像の元の大きさ（px）
    this.s = 1; this.fitS = 1;  // 今の倍率／全体が見える倍率
    this.tx = 0; this.ty = 0;
    this.ptrs = new Map();
    this.gesture = null;

    this.img = el('img', { class: 'map-img', alt: '校舎の地図', draggable: 'false' });
    this.layer = el('div', { class: 'map-spots' });
    this.world = el('div', { class: 'map-world' }, this.img, this.layer);
    this.world.hidden = true;
    stage.append(this.world);

    stage.addEventListener('pointerdown', (e) => this._down(e));
    stage.addEventListener('pointermove', (e) => this._move(e));
    stage.addEventListener('pointerup', (e) => this._up(e));
    stage.addEventListener('pointercancel', (e) => this._up(e, true));
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._zoomAt(e.clientX, e.clientY, this.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
    new ResizeObserver(() => this._fit(false)).observe(stage);
  }

  setImage(url) {
    if (url === this.url) return;
    this.url = url;
    if (!url) { this.world.hidden = true; return; }
    this.img.onload = () => {
      this.w = this.img.naturalWidth; this.h = this.img.naturalHeight;
      this.world.style.width = this.w + 'px';
      this.world.style.height = this.h + 'px';
      this.world.hidden = false;
      this._fit(true);
    };
    this.img.src = url;
  }

  /** スポットを描き直す。isReady(spot) が false なら灰色（写真が未設定）で表示 */
  setSpots(spots, selectedId, isReady, isKnown) {
    this.layer.replaceChildren();
    spots.forEach((sp, i) => {
      const cls = ['spot'];
      if (isKnown && !isKnown(sp)) cls.push('unknown');
      else cls.push(isReady(sp) ? 'ready' : 'empty');
      if (sp.id === selectedId) cls.push('selected');
      const b = el('button', {
        class: cls.join(' '), type: 'button', 'data-id': sp.id,
        'aria-label': `${i + 1}番 ${sp.label || '名前なし'}`,
      }, el('span', { class: 'dot' }, String(i + 1)), el('span', { class: 'chip' }, sp.label || ''));
      b.style.left = sp.x * 100 + '%';
      b.style.top = sp.y * 100 + '%';
      this.layer.append(b);
    });
    this._layoutChips();
  }

  /** 名前の札（chip）が、ほかの丸や札と重ならないように、右・左・下・上から置き場所を選ぶ（拡大・縮小のたびに選びなおす） */
  _layoutChips() {
    if (this._lc) cancelAnimationFrame(this._lc);
    this._lc = requestAnimationFrame(() => { this._lc = 0; this._doLayoutChips(); });
  }
  _doLayoutChips() {
    if (!this.w || this.world.hidden) return;
    const info = [...this.layer.querySelectorAll('.spot')].map((b) => ({
      b, chip: b.querySelector('.chip'),
      x: this.tx + parseFloat(b.style.left) / 100 * this.w * this.s,
      y: this.ty + parseFloat(b.style.top) / 100 * this.h * this.s,
    }));
    const R = 25;   // 丸の半径（余白つき）
    const dots = info.map((i) => ({ l: i.x - R, r: i.x + R, t: i.y - R, b: i.y + R }));
    const sw = this.stage.clientWidth, sh = this.stage.clientHeight;
    const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    const placed = [];
    info.forEach((i, idx) => {
      const c = i.chip;
      if (!c || !c.textContent) return;
      c.style.left = ''; c.style.top = ''; c.style.transform = ''; c.style.margin = '';
      const cw = c.offsetWidth, ch = c.offsetHeight;
      const cands = [
        { l: i.x + 28, t: i.y - ch / 2 },          // 右
        { l: i.x - 28 - cw, t: i.y - ch / 2 },     // 左
        { l: i.x - cw / 2, t: i.y + 27 },          // 下
        { l: i.x - cw / 2, t: i.y - 27 - ch },     // 上
        { l: i.x + 20, t: i.y + 22 },              // 右下
        { l: i.x - 20 - cw, t: i.y + 22 },         // 左下
        { l: i.x + 20, t: i.y - 22 - ch },         // 右上
        { l: i.x - 20 - cw, t: i.y - 22 - ch },    // 左上
      ];
      let best = null;
      for (const k of cands) {
        const r = { l: k.l, t: k.t, r: k.l + cw, b: k.t + ch };
        let score = 0;
        dots.forEach((d, j) => { if (j !== idx) score += overlap(r, d) * 4; else score += overlap(r, d) * 10; });
        placed.forEach((q) => { score += overlap(r, q) * 6; });
        // 画面の外にはみ出す分
        score += (Math.max(0, -r.l) + Math.max(0, r.r - sw) + Math.max(0, -r.t) + Math.max(0, r.b - sh)) * ch * 3;
        if (!best || score < best.score) best = { score, r, k };
      }
      placed.push(best.r);
      c.style.margin = '0'; c.style.transform = 'none';
      c.style.left = (best.k.l - (i.x - 22)) + 'px';
      c.style.top = (best.k.t - (i.y - 22)) + 'px';
    });
  }

  // ---- 表示位置 ----
  _fit(reset) {
    if (!this.w) return;
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight;
    if (!cw || !ch) return;
    const wasFit = Math.abs(this.s - this.fitS) < 1e-6;
    this.fitS = Math.min(cw / this.w, ch / this.h);
    if (reset || wasFit || this.s < this.fitS) this.s = this.fitS;
    if (reset || wasFit) {
      this.tx = (cw - this.w * this.s) / 2;
      this.ty = (ch - this.h * this.s) / 2;
    }
    this._apply();
  }
  _apply() {
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight;
    const ww = this.w * this.s, wh = this.h * this.s;
    this.tx = ww <= cw ? (cw - ww) / 2 : Math.min(0, Math.max(cw - ww, this.tx));
    this.ty = wh <= ch ? (ch - wh) / 2 : Math.min(0, Math.max(ch - wh, this.ty));
    this.world.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.s})`;
    this.world.style.setProperty('--inv', String(1 / this.s));
    this._layoutChips();
  }
  _zoomAt(cx, cy, ns) {
    const r = this.stage.getBoundingClientRect();
    ns = Math.min(this.fitS * 8, Math.max(this.fitS, ns));
    const px = cx - r.left, py = cy - r.top;
    const wx = (px - this.tx) / this.s, wy = (py - this.ty) / this.s;
    this.s = ns;
    this.tx = px - wx * ns; this.ty = py - wy * ns;
    this._apply();
  }
  _toRatio(cx, cy) {
    const r = this.stage.getBoundingClientRect();
    return {
      x: (cx - r.left - this.tx) / this.s / this.w,
      y: (cy - r.top - this.ty) / this.s / this.h,
    };
  }

  // ---- 指の操作 ----
  _down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { this.stage.setPointerCapture(e.pointerId); } catch (_) { /* 無視 */ }
    const spotEl = e.target.closest ? e.target.closest('.spot') : null;
    this.ptrs.set(e.pointerId, {
      x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), spotEl, timer: null,
    });
    if (this.ptrs.size === 1) {
      const p = this.ptrs.get(e.pointerId);
      this.gesture = { type: 'pan', moved: false };
      // 長押しでスポットを動かせる（編集画面のみ）
      if (spotEl && this.opts.canMoveSpots) {
        p.timer = setTimeout(() => {
          if (this.gesture && this.gesture.type === 'pan' && !this.gesture.moved) {
            this.gesture = { type: 'drag', id: spotEl.dataset.id, el: spotEl, moved: true };
            spotEl.classList.add('dragging');
            if (navigator.vibrate) navigator.vibrate(10);
          }
        }, 450);
      }
    } else if (this.ptrs.size === 2) {
      for (const p of this.ptrs.values()) clearTimeout(p.timer);
      const [a, b] = [...this.ptrs.values()];
      this.gesture = { type: 'pinch', moved: true, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.s };
    }
  }
  _move(e) {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    const g = this.gesture;
    if (!g) return;
    if (g.type === 'pinch' && this.ptrs.size >= 2) {
      const [a, b] = [...this.ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      this._zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, g.s0 * d / g.d0);
    } else if (g.type === 'drag') {
      const r = this._toRatio(e.clientX, e.clientY);
      g.x = Math.min(1, Math.max(0, r.x)); g.y = Math.min(1, Math.max(0, r.y));
      g.el.style.left = g.x * 100 + '%'; g.el.style.top = g.y * 100 + '%';
      if (this.opts.onSpotMove) this.opts.onSpotMove(g.id, g.x, g.y, false);
    } else if (g.type === 'pan') {
      if (!g.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 8) {
        clearTimeout(p.timer);
        // スポットの上から指を動かしたら、長押しを待たずに、その場でスポットを動かす（編集画面のみ）
        if (p.spotEl && this.opts.canMoveSpots) {
          this.gesture = { type: 'drag', id: p.spotEl.dataset.id, el: p.spotEl, moved: true };
          p.spotEl.classList.add('dragging');
          const r0 = this._toRatio(e.clientX, e.clientY);
          const g2 = this.gesture;
          g2.x = Math.min(1, Math.max(0, r0.x)); g2.y = Math.min(1, Math.max(0, r0.y));
          g2.el.style.left = g2.x * 100 + '%'; g2.el.style.top = g2.y * 100 + '%';
          if (this.opts.onSpotMove) this.opts.onSpotMove(g2.id, g2.x, g2.y, false);
          return;
        }
        g.moved = true;
      }
      if (g.moved) { this.tx += dx; this.ty += dy; this._apply(); }
    }
  }
  _up(e, cancelled) {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    clearTimeout(p.timer);
    this.ptrs.delete(e.pointerId);
    const g = this.gesture;
    if (g && g.type === 'drag') {
      g.el.classList.remove('dragging');
      if (g.x !== undefined && this.opts.onSpotMove) this.opts.onSpotMove(g.id, g.x, g.y, true);
    } else if (g && g.type === 'pan' && !g.moved && !cancelled && performance.now() - p.t < 600) {
      if (p.spotEl) {
        if (this.opts.onSpotTap) this.opts.onSpotTap(p.spotEl.dataset.id);
      } else if (this.opts.onMapTap) {
        const r = this._toRatio(e.clientX, e.clientY);
        if (r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1) this.opts.onMapTap(r.x, r.y);
      }
    }
    if (this.ptrs.size === 0) this.gesture = null;
    else if (g && g.type === 'pinch') this.gesture = { type: 'pan', moved: true }; // 指が1本残ったら移動に戻す
  }
}
