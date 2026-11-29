// spottypes.js：スポットの「種類」ごとの設定画面と表示をまとめた関数テーブル。
//
// 【3学期に種類を増やすとき】
//  1. 下の SPOT_TYPES に、新しい type 名（例：'video'）のエントリを1つ足す。
//  2. エントリには次の5つを書く：
//       label                     … 画面に出す種類名
//       create(spot)              … その種類に必要な欄を spot に作る（すでにあれば残す）
//       isReady(spot, ctx)        … 中身がそろっていれば true（false だと地図で灰色）
//       settings(spot, ctx)       … 「つくる」画面の設定パネルに入れる DOM を返す
//       open(spot, ctx)           … 「見る」画面でタップされたときの表示
//  3. データの形（JSON）の version を上げるときは app.js の migrate() に変換を足す。
//  知らない type のスポットは消さずに残し、「未対応のスポット」として表示する。
//
// ctx（app.js が渡す道具）：
//   ctx.assetUrl(id)         … 写真の assetId から表示用URLを得る（無ければ null）
//   ctx.chooseImage(kind)    … 写真を選ぶ窓を開く。assetId か null を返す（kind: 'pano'|'photo'）
//   ctx.changed()            … 変更を知らせる（自動保存・地図の再描画）
//   ctx.openPano({url,urls,ids,links,title,note,view,onSetView}) … 360度ビューを開く（urls は連続写真のURLの並び。省略なら url の1枚。
//                              ids は urls と同じ順の assetId、links は pano.links。あると写真の中に矢印が出る）
//   ctx.openStreetView({title,ids,links,onDone}) … 「ストリートビューをつくる」画面を開く。「できた」で onDone(新しい links) が呼ばれる
//   ctx.openMedia(title, node) … 写真・3D用の簡易表示を開く
//   ctx.guide(title, msg)    … お知らせ窓を出す
//   ctx.isEditing()          … 「つくる」画面かどうか

/** 小さな DOM 作成関数 */
export function el(tag, attrs = {}, ...kids) {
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

const DEFAULT_VIEW = () => ({ yaw: 0, pitch: 0, fov: 75 });

/** 設定パネルの1項目（見出し＋中身） */
function field(label, ...body) {
  return el('div', { class: 'field' }, el('span', { class: 'lbl' }, label), ...body);
}

const USDZ_PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="100%" height="100%" fill="#444"/>' +
  '<text x="50%" y="50%" fill="#fff" font-size="24" text-anchor="middle" dominant-baseline="middle">3Dを見る</text></svg>');

/**
 * 連続写真の assetId の並び（歩く順番）。pano.series が無い・空なら [assetId]。
 * 先頭は常に pano.assetId（データが食い違っていたら assetId を優先）。写真が無ければ []。
 */
function seriesIds(spot) {
  const p = spot.pano || {};
  const head = p.assetId || null;
  const rest = Array.isArray(p.series) ? p.series.filter((x) => typeof x === 'string') : [];
  if (!rest.length) return head ? [head] : [];
  if (!head) return rest;
  return rest[0] === head ? rest : [head, ...rest.slice(1)];
}
/** 連続写真のうち、写真のファイルがあるものだけ { id, url } の並びにする（矢印は id で結ぶので、url と id をいっしょに持つ） */
function seriesPairs(spot, ctx) {
  return seriesIds(spot).map((id) => ({ id, url: ctx.assetUrl(id) })).filter((p) => p.url);
}
/** pano.links のうち、いまの連続写真に入っている写真どうしを結ぶ矢印の数 */
function linkCount(spot) {
  const p = spot.pano || {};
  if (!Array.isArray(p.links)) return 0;
  const set = new Set(seriesIds(spot));
  return p.links.filter((l) => l && typeof l === 'object' && set.has(l.from) && set.has(l.to)).length;
}
/**
 * 連続写真から外れた写真を指す links を消す（並べ替えでは呼ばない：assetId で結ぶので順番は関係ない）。
 * from・to が文字列の矢印だけを調べる。ほかの形のもの・知らない欄は、そのまま残す。
 */
function pruneLinks(spot) {
  const p = spot.pano;
  if (!p || !Array.isArray(p.links)) return;
  const set = new Set(seriesIds(spot));
  p.links = p.links.filter((l) => !(l && typeof l === 'object' && typeof l.from === 'string' && typeof l.to === 'string'
    && !(set.has(l.from) && set.has(l.to))));
}
/** series を書きかえる。先頭と pano.assetId をそろえる（1枚だけのときも series は残す＝古い読み手には影響なし） */
function setSeries(spot, ids) {
  spot.pano.series = ids;
  spot.pano.assetId = ids[0] || null;
}

export const SPOT_TYPES = {
  // ---------- 360度写真 ----------
  pano360: {
    label: '360度写真',
    create(spot) {
      spot.pano = spot.pano || {};
      if (!('assetId' in spot.pano)) spot.pano.assetId = null;
      if (!spot.pano.initialView) spot.pano.initialView = DEFAULT_VIEW();
      // series（連続写真）は、あれば残す。ここでは作らない（古いデータをそのまま保つ）
    },
    isReady(spot, ctx) { return !!ctx.assetUrl(spot.pano && spot.pano.assetId); },
    settings(spot, ctx) {
      this.create(spot);
      const url = ctx.assetUrl(spot.pano.assetId);
      const ids = seriesIds(spot);
      const pairs = seriesPairs(spot, ctx);
      const urls = pairs.map((p) => p.url);
      // 向きを決めるときは、最初の1枚だけを開く（矢印は出さない）
      const open = (setView) => ctx.openPano({
        url, urls: setView ? [url] : urls, ids: setView ? [] : pairs.map((p) => p.id), links: setView ? [] : spot.pano.links,
        title: spot.label, note: spot.note, view: spot.pano.initialView,
        onSetView: setView ? (v) => { spot.pano.initialView = v; ctx.changed(); } : null,
      });

      // ---- 連続写真の一覧（2枚以上のとき） ----
      const move = (i, d) => {
        const a = seriesIds(spot);
        const j = i + d;
        if (j < 0 || j >= a.length) return;
        [a[i], a[j]] = [a[j], a[i]];
        setSeries(spot, a); ctx.changed();
      };
      const remove = (i) => {
        const a = seriesIds(spot);
        if (a.length < 2) return;
        a.splice(i, 1);
        setSeries(spot, a); pruneLinks(spot);   // はずした写真につながる矢印も消す
        ctx.changed();
      };
      const seriesList = ids.length >= 2 ? el('ol', { class: 'series-list' }, ids.map((id, i) => el('li', {},
        el('span', { class: 'series-no' }, String(i + 1)),
        ctx.assetUrl(id) ? el('img', { class: 'series-thumb', src: ctx.assetUrl(id), alt: `${i + 1}枚目の写真` })
                         : el('span', { class: 'series-thumb missing' }, '写真なし'),
        el('button', { class: 'btn', type: 'button', disabled: i === 0, 'aria-label': `${i + 1}枚目を前へ`, onclick: () => move(i, -1) }, '↑'),
        el('button', { class: 'btn', type: 'button', disabled: i === ids.length - 1, 'aria-label': `${i + 1}枚目を後ろへ`, onclick: () => move(i, 1) }, '↓'),
        el('button', { class: 'btn danger', type: 'button', onclick: () => remove(i) }, 'はずす')))) : null;

      return field('360度写真',
        url ? el('img', { class: 'thumb', src: url, alt: 'つないだ360度写真の小さな見本' })
            : el('p', { class: 'hint' }, spot.pano.assetId ? '写真のファイルが入っていません。つなぎなおしてね。' : '写真は、まだつながっていません。'),
        el('div', { class: 'row' },
          el('button', {
            class: url ? 'btn' : 'btn primary', type: 'button',
            onclick: async () => {
              const id = await ctx.chooseImage('pano');
              if (!id) return;
              spot.pano.assetId = id;
              if (Array.isArray(spot.pano.series) && spot.pano.series.length) spot.pano.series[0] = id; // 連続写真の最初も入れかえる
              pruneLinks(spot);   // 入れかえで外れた写真につながる矢印は消す
              ctx.changed();
            },
          }, url ? '別の写真につなぎなおす' : 'この場所に写真をつなぐ'),
          url && el('button', { class: 'btn', type: 'button', onclick: () => open(false) }, ids.length >= 2 ? '写真をつづけて見る' : '360度で見る'),
          url && el('button', { class: 'btn', type: 'button', onclick: () => open(true) }, '最初に見る向きを決める')),
        url && el('div', { class: 'series-box' },
          el('p', { class: 'hint' }, '歩く順番に写真をならべると、「つぎの写真」で進めます。'),
          el('button', {
            class: 'btn accent', type: 'button',
            onclick: async () => {
              const id = await ctx.chooseImage('pano');
              if (!id) return;
              const a = seriesIds(spot);
              a.push(id);
              setSeries(spot, a); ctx.changed();
            },
          }, '写真を足す（歩く順番の最後に入る）'),
          pairs.length >= 2 && el('div', { class: 'sv-box' },
            el('button', {
              class: 'btn accent', type: 'button',
              onclick: () => ctx.openStreetView({
                title: spot.label, ids: pairs.map((p) => p.id), links: spot.pano.links,
                onDone: (links) => { spot.pano.links = links; ctx.changed(); },
              }),
            }, 'ストリートビューをつくる（矢印を置く）'),
            el('p', { class: 'hint' }, linkCount(spot)
              ? `いま置いてある矢印：${linkCount(spot)}こ。写真の中の矢印をタップして進めます。`
              : '写真の中に矢印を置くと、矢印をタップして、つぎの写真へ進めます。'),
            el('p', { class: 'hint' }, '写真を並べて矢印でつなぐなら、',
              el('a', { href: 'streetview.html' }, '「ストリートビューをつくる」の画面'), 'のほうがかんたんです。')),
          seriesList));
    },
    open(spot, ctx) {
      this.create(spot);
      const url = ctx.assetUrl(spot.pano.assetId);
      const pairs = seriesPairs(spot, ctx);
      const urls = pairs.map((p) => p.url);
      if (!url) {
        ctx.guide('ここに360度写真をつなごう',
          ctx.isEditing()
            ? '設定パネルの「この場所に写真をつなぐ」を押して、写真を選んでね。'
            : '「この地図を編集する」を押して、このスポットを選び、「この場所に写真をつなぐ」で写真を選ぼう。');
        return;
      }
      ctx.openPano({ url, urls, ids: pairs.map((p) => p.id), links: spot.pano.links,
        title: spot.label, note: spot.note, view: spot.pano.initialView, onSetView: null });
    },
  },

  // ---------- 通常の写真（簡易） ----------
  photo: {
    label: '写真',
    create(spot) {
      spot.photo = spot.photo || {};
      if (!('assetId' in spot.photo)) spot.photo.assetId = null;
      if (!('caption' in spot.photo)) spot.photo.caption = '';
    },
    isReady(spot, ctx) { return !!ctx.assetUrl(spot.photo && spot.photo.assetId); },
    settings(spot, ctx) {
      this.create(spot);
      const url = ctx.assetUrl(spot.photo.assetId);
      const cap = el('input', {
        type: 'text', value: spot.photo.caption, placeholder: '写真の説明（例：本が多い）',
        oninput: (e) => { spot.photo.caption = e.target.value; ctx.changed({ panel: false }); },
      });
      return field('写真',
        url ? el('img', { class: 'thumb', src: url, alt: 'つないだ写真' }) : el('p', { class: 'hint' }, '写真は、まだつながっていません。'),
        el('div', { class: 'row' },
          el('button', {
            class: url ? 'btn' : 'btn primary', type: 'button',
            onclick: async () => {
              const id = await ctx.chooseImage('photo');
              if (id) { spot.photo.assetId = id; ctx.changed(); }
            },
          }, url ? '別の写真につなぎなおす' : 'この場所に写真をつなぐ')),
        el('div', { style: 'margin-top:8px' }, cap));
    },
    open(spot, ctx) {
      this.create(spot);
      const url = ctx.assetUrl(spot.photo.assetId);
      if (!url) { ctx.guide('ここに写真をつなごう', '「この地図を編集する」から、このスポットに写真をつなげられます。'); return; }
      ctx.openMedia(spot.label, el('figure', { style: 'margin:0' },
        el('img', { src: url, alt: spot.photo.caption || spot.label }),
        el('figcaption', {}, spot.photo.caption || ''),
        spot.note ? el('p', {}, spot.note) : null));
    },
  },

  // ---------- 3Dモデル（USDZ。3学期に本実装する予定の最小版） ----------
  usdz: {
    label: '3Dモデル（USDZ）',
    create(spot) {
      spot.usdz = spot.usdz || {};
      if (!('src' in spot.usdz)) spot.usdz.src = '';
      if (!('previewAssetId' in spot.usdz)) spot.usdz.previewAssetId = null;
    },
    // ファイルの名前が入っていて、しかもサイトに置いてあるとき（app.js が確かめた結果が ctx.fileMissing）だけ「そろっている」
    isReady(spot, ctx) { return !!(spot.usdz && spot.usdz.src) && !(ctx && ctx.fileMissing && ctx.fileMissing(spot.usdz.src)); },
    settings(spot, ctx) {
      this.create(spot);
      const src = el('input', {
        type: 'text', value: spot.usdz.src, placeholder: 'models/emblem.usdz',
        oninput: (e) => { spot.usdz.src = e.target.value.trim(); ctx.changed({ panel: false }); },
      });
      return field('3Dモデルのファイル名',
        el('p', { class: 'hint' }, '3学期に使う予定の機能です。サイトの中のファイルの場所を書きます。'),
        src,
        spot.usdz.src && ctx.fileMissing && ctx.fileMissing(spot.usdz.src)
          ? el('p', { class: 'hint' }, 'このファイルは、まだサイトに置かれていません（準備中）。地図では灰色になります。') : null);
    },
    open(spot, ctx) {
      this.create(spot);
      if (!spot.usdz.src) { ctx.guide('ここに3Dモデルをつなごう', '3Dモデルは3学期に使う予定です。'); return; }
      if (ctx.fileMissing && ctx.fileMissing(spot.usdz.src)) {
        ctx.guide('ARは、いま準備中です', 'この3Dモデルのファイルは、まだ置かれていません。先生が用意すると見られるようになります。');
        return;
      }
      const prev = ctx.assetUrl(spot.usdz.previewAssetId) || USDZ_PLACEHOLDER;
      // AR Quick Look は rel="ar" と、子の img が必要
      ctx.openMedia(spot.label, el('div', {},
        el('a', { rel: 'ar', href: spot.usdz.src }, el('img', { src: prev, alt: '3Dモデルを見る' })),
        el('p', {}, 'この絵をタップすると、iPhone・iPadで3Dモデルを見られます。')));
    },
  },
};

/** 種類名から定義を得る。知らない種類は「未対応」の定義を返す（データは消さない） */
export function typeDef(type) {
  if (SPOT_TYPES[type]) return SPOT_TYPES[type];
  return {
    label: `未対応（${type}）`, unknown: true,
    create() {},
    isReady() { return false; },
    settings() {
      return field('このスポットについて',
        el('p', { class: 'hint' }, `種類「${type}」は、この版では編集できません。データは消さずに残しています。`));
    },
    open(spot, ctx) {
      ctx.guide('未対応のスポットです', `種類「${type}」は、この版のツールでは見られません。新しい版のツールで開いてね。`);
    },
  };
}
