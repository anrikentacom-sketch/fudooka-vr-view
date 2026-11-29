// sharelink.js：「リンクで持ち帰る」の共通部品（地図ツール app.js とストリートビュー streetview.js の両方が使う）。
// 作品の JSON（取り込み写真の data は外したもの）を、圧縮して base64url にし、URL の「#w=…」に入れる。
// 「#」より後ろはサーバーに送られない。圧縮できない古い Safari では、圧縮せず「#j=…」にする。
// このファイルは import / export が「export function」「export const」の形だけになるよう書く（build_single.py が束ねるため）。

export const LINK_MAX = 8000;   // これを超えたら「長すぎてメモに入らないかもしれません」（目安）
export const BAD_LINK = 'リンクが短すぎるか、壊れています。もう一度リンクをコピーして、開きなおしてね。';

function toB64Url(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64Url(str) {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) throw new Error('bad');
  let b = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipeBytes(bytes, stream) {
  const rs = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(rs).arrayBuffer());
}

/** 文字（JSON）→ { param: 'w' | 'j', str } 。CompressionStream があれば圧縮（w）、無ければ圧縮なし（j） */
export async function packText(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'function') {
    try { return { param: 'w', str: toB64Url(await pipeBytes(bytes, new CompressionStream('deflate-raw'))) }; } catch (_) { /* 圧縮できなければ下へ */ }
  }
  return { param: 'j', str: toB64Url(bytes) };
}

/** リンク（URL の文字列）にする */
export async function buildLink(text) {
  const { param, str } = await packText(text);
  const base = (location.origin && location.origin !== 'null') ? location.origin + location.pathname : location.href.split('#')[0].split('?')[0];
  const url = `${base}#${param}=${str}`;
  return { url, length: url.length, param };
}

/** location.hash が「#w=」か「#j=」で始まっていれば { param, str }、そうでなければ null */
export function readHashParam(hash = location.hash) {
  const m = /^#([wj])=(.*)$/s.exec(hash || '');
  return m ? { param: m[1], str: m[2] } : null;
}

/** { param, str } → 元の JSON（オブジェクト）。壊れていれば BAD_LINK の文の Error を投げる */
export async function unpackParam(p) {
  try {
    if (!p.str || p.str.length < 8) throw new Error('short');
    const bytes = fromB64Url(p.str);
    let raw = bytes;
    if (p.param === 'w') {
      if (typeof DecompressionStream !== 'function') throw new Error('nodecomp');
      raw = await pipeBytes(bytes, new DecompressionStream('deflate-raw'));
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch (e) {
    if (e && e.message === 'nodecomp') throw new Error('この Safari では、このリンクを開けません。iPadOS を新しくするか、「ファイルにも残す」で渡してね。');
    throw new Error(BAD_LINK);
  }
}

/** 取り込んだ写真（data を持つ写真）の数。out.assets は pruneAssets 済みのもの */
export function countImported(assets) {
  let n = 0;
  for (const a of Object.values(assets || {})) if (a && typeof a === 'object' && typeof a.data === 'string') n++;
  return n;
}

function selectAll(ta) { ta.focus(); ta.select(); try { ta.setSelectionRange(0, ta.value.length); } catch (_) { /* 無視 */ } }

/**
 * 「リンクをコピー」の流れ。どちらのページでも同じ。
 *   makeText()  … 配置だけの JSON 文字（取り込み写真の data を外したもの）
 *   imported    … 取り込み写真の枚数（あるときは先に確かめる）
 *   askChoice   … そのページの選択窓（title, msg, [{label,value}]）
 *   notify(t)   … 短いお知らせ（toast）
 * 画面に #dlg-link（#link-title #link-msg #link-text #link-copy2 #link-close）が要る。
 */
export async function copyLinkFlow({ makeText, imported, askChoice, notify }) {
  if (imported > 0) {
    const go = await askChoice(`自分で取り込んだ写真（${imported}枚）は、リンクに入りません`,
      `自分で取り込んだ写真（${imported}枚）はリンクに入りません。その場所は灰色になります。写真ごと残すときは「ファイルにも残す」を使ってね。`,
      [{ label: 'それでもリンクをつくる', value: true }, { label: 'やめる', value: null }]);
    if (!go) return null;
  }
  const { url, length } = await buildLink(makeText());
  const long = length > LINK_MAX;
  const dlg = document.getElementById('dlg-link');
  const ta = document.getElementById('link-text');
  const msg = document.getElementById('link-msg');
  let copied = false;
  const tryCopy = async () => {
    copied = false;
    try { await navigator.clipboard.writeText(url); copied = true; } catch (_) { /* 下で別の方法をためす */ }
    if (!copied) {   // Safari は、押してから時間がたつと writeText を断ることがある。ClipboardItem なら通ることがある
      try {
        if (typeof ClipboardItem === 'function') {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([url], { type: 'text/plain' }) })]);
          copied = true;
        }
      } catch (_) { copied = false; }
    }
    return copied;
  };
  await tryCopy();
  const longText = long ? `リンクが長すぎます（約 ${length} 文字）。長すぎてメモに入らないかもしれません。写真のスポットを減らすか、「ファイルにも残す」で渡してね。` : '';
  if (copied && !long) {
    notify('リンクをコピーしました。メモやチャットに貼って、渡してね。');
    return { url, length, copied };
  }
  document.getElementById('link-title').textContent = copied ? 'リンクをコピーしました' : 'リンクを出しました';
  msg.textContent = (copied ? 'コピーしました。' : 'コピーできませんでした。下の文字を長押ししてコピーしてね。') + (longText ? ' ' + longText : '');
  ta.value = url;
  document.getElementById('link-copy2').onclick = async () => {
    const ok = await tryCopy();
    msg.textContent = ok ? 'コピーしました。メモやチャットに貼って、渡してね。' : 'コピーできませんでした。下の文字を長押ししてコピーしてね。';
    selectAll(ta);
  };
  document.getElementById('link-close').onclick = () => dlg.close();
  ta.onclick = () => selectAll(ta);
  dlg.showModal();
  selectAll(ta);
  return { url, length, copied };
}
