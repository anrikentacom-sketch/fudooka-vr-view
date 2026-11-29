// imageimport.js：画像の取り込み。
//  - 大きすぎる画像は縮小する（iPad のメモリ対策）
//  - 360度写真は、「魚眼2枚（左右に丸い画像が並ぶ）」か「ふつうの360度（equirectangular）」かを自動判定し、
//    魚眼なら equirectangular（4096×2048）に変換する。
//    変換の基準： ffmpeg v360=input=dfisheye:output=equirect:ih_fov=200:iv_fov=200
//    （左右の円は画像の左半分・右半分の中央、視野200°。左の円を正面、右の円を背面として扱う）

const MAX_LONG = { pano: 4096, photo: 2048, floor: 2400 };
const FISHEYE_FOV = 200;       // 度
const PANO_W = 4096;           // 出力の幅（高さは半分）
const SRC_MAX_W = 5120;        // 魚眼の読み取り幅の上限（メモリ対策）

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const tick = () => new Promise((r) => setTimeout(r, 0));

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch (e) {
    throw new Error('この画像は読みこめませんでした。JPEG か PNG にして、もう一度選んでね。');
  } finally {
    // decode 済みなので解放してよい
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/** 魚眼2枚かどうかを判定する。'fisheye' | 'equirect' | 'unsure' */
export function detectFisheye(img) {
  const ratio = img.naturalWidth / img.naturalHeight;
  if (ratio < 1.8 || ratio > 2.2) return 'equirect'; // 2:1 でなければ魚眼2枚ではない
  const W = 256, H = 128;
  const c = makeCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const R = H / 2;
  let minOutDark = 1, minInMean = 255;
  for (let half = 0; half < 2; half++) {
    const cx = W * (0.25 + 0.5 * half), cy = H / 2;
    let outN = 0, outDark = 0, inN = 0, inSum = 0;
    for (let y = 0; y < H; y++) {
      for (let x = half * (W / 2); x < (half + 1) * (W / 2); x++) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const i = (y * W + x) * 4;
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (dist > R * 1.03) { outN++; if (lum < 40) outDark++; }
        else if (dist < R * 0.8) { inN++; inSum += lum; }
      }
    }
    minOutDark = Math.min(minOutDark, outDark / outN);
    minInMean = Math.min(minInMean, inSum / inN);
  }
  if (minOutDark >= 0.92 && minInMean >= 20) return 'fisheye';
  if (minOutDark < 0.5) return 'equirect';
  return 'unsure';
}

/** 魚眼2枚 → equirectangular。onProgress(0〜1) で進み具合を知らせる */
export async function fisheyeToEquirect(img, onProgress) {
  const sw = Math.min(img.naturalWidth, SRC_MAX_W);
  const sh = Math.round(sw * img.naturalHeight / img.naturalWidth);
  const sc = makeCanvas(sw, sh);
  const sg = sc.getContext('2d', { willReadFrequently: true });
  sg.drawImage(img, 0, 0, sw, sh);
  const src = sg.getImageData(0, 0, sw, sh).data;

  const outW = PANO_W, outH = PANO_W / 2;
  const out = new ImageData(outW, outH);
  const dst = out.data;

  const R = Math.min(sw / 4, sh / 2);       // 円の半径（px）
  const cy = sh / 2;
  const cxF = sw / 4, cxB = (3 * sw) / 4;   // 左の円＝正面、右の円＝背面
  const halfFov = (FISHEYE_FOV / 2) * Math.PI / 180;
  const blendFrom = 80 * Math.PI / 180, blendTo = 100 * Math.PI / 180;

  // 経度ごとの sin / cos を先に計算
  const sinL = new Float32Array(outW), cosL = new Float32Array(outW);
  for (let x = 0; x < outW; x++) {
    const lon = ((x + 0.5) / outW - 0.5) * 2 * Math.PI;
    sinL[x] = Math.sin(lon); cosL[x] = Math.cos(lon);
  }

  const tmp = [0, 0, 0];
  // バイリニアで src から色を取る
  const sample = (fx, fy) => {
    if (fx < 0) fx = 0; else if (fx > sw - 1) fx = sw - 1;
    if (fy < 0) fy = 0; else if (fy > sh - 1) fy = sh - 1;
    const x0 = fx | 0, y0 = fy | 0;
    const x1 = Math.min(x0 + 1, sw - 1), y1 = Math.min(y0 + 1, sh - 1);
    const ax = fx - x0, ay = fy - y0;
    const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
    const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
    for (let k = 0; k < 3; k++) {
      const top = src[i00 + k] * (1 - ax) + src[i10 + k] * ax;
      const bot = src[i01 + k] * (1 - ax) + src[i11 + k] * ax;
      tmp[k] = top * (1 - ay) + bot * ay;
    }
  };

  const CHUNK = 128;
  for (let y0 = 0; y0 < outH; y0 += CHUNK) {
    const y1 = Math.min(outH, y0 + CHUNK);
    for (let y = y0; y < y1; y++) {
      const lat = (0.5 - (y + 0.5) / outH) * Math.PI;
      const sinP = Math.sin(lat), cosP = Math.cos(lat);
      for (let x = 0; x < outW; x++) {
        const dx = cosP * sinL[x], dy = sinP, dz = cosP * cosL[x];
        const thF = Math.acos(Math.max(-1, Math.min(1, dz)));
        const thB = Math.PI - thF;
        const rho = Math.hypot(dx, dy) || 1e-9;
        // 背面は左右が反転する（背面レンズから見た「右」は世界の -x）
        let wB = (thF - blendFrom) / (blendTo - blendFrom);
        wB = wB < 0 ? 0 : wB > 1 ? 1 : wB;
        let r = 0, g = 0, b = 0;
        if (wB < 1) {
          const rr = Math.min(thF, halfFov) / halfFov * R;
          sample(cxF + rr * dx / rho, cy - rr * dy / rho);
          r += tmp[0] * (1 - wB); g += tmp[1] * (1 - wB); b += tmp[2] * (1 - wB);
        }
        if (wB > 0) {
          const rr = Math.min(thB, halfFov) / halfFov * R;
          sample(cxB + rr * (-dx) / rho, cy - rr * dy / rho);
          r += tmp[0] * wB; g += tmp[1] * wB; b += tmp[2] * wB;
        }
        const o = (y * outW + x) * 4;
        dst[o] = r; dst[o + 1] = g; dst[o + 2] = b; dst[o + 3] = 255;
      }
    }
    if (onProgress) onProgress(y1 / outH);
    await tick(); // 画面の「変換中」表示を更新させる
  }
  const oc = makeCanvas(outW, outH);
  oc.getContext('2d').putImageData(out, 0, 0);
  return oc;
}

/** ふつうの画像を、長辺 max に収まるよう縮小した canvas にする（2:1 の360度は 4096×2048） */
function shrinkToCanvas(img, max) {
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = makeCanvas(w, h);
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c;
}

/**
 * 画像ファイルを取り込んで、アセット（JSONに入れる形）を返す。
 * @param {File} file
 * @param {'pano'|'photo'|'floor'} kind
 * @param {{ask:Function, onStatus?:(msg:string)=>void}} io  ask(title,msg,choices) は選んだ value を返す
 * @returns {Promise<{asset:object, warning:string|null}>}
 */
export async function importImageFile(file, kind, io) {
  const say = (m) => io.onStatus && io.onStatus(m);
  say('画像を読みこんでいます…');
  await nextFrame();
  const img = await loadImage(file);
  let canvas, converted = null, warning = null;

  if (kind === 'pano') {
    let mode = detectFisheye(img);
    if (mode === 'unsure') {
      mode = await io.ask('魚眼2枚ですか？',
        '左右に丸い画像が2つ並んだ写真（Insta360 の .insp を JPEG にしたもの）ですか？',
        [
          { label: 'はい。魚眼2枚です（360度に変換する）', value: 'fisheye' },
          { label: 'いいえ。ふつうの360度写真です', value: 'equirect' },
        ]) || 'equirect';
    }
    if (mode === 'fisheye') {
      say('魚眼2枚を360度写真に変換しています…（数秒かかります）');
      await nextFrame();
      canvas = await fisheyeToEquirect(img, (p) => say(`360度写真に変換しています… ${Math.round(p * 100)}%`));
      converted = 'fisheye';
    } else {
      canvas = shrinkToCanvas(img, MAX_LONG.pano);
      const ratio = img.naturalWidth / img.naturalHeight;
      if (ratio < 1.9 || ratio > 2.1) warning = '360度写真ではないかもしれません（縦横比が 2:1 ではありません）。';
    }
  } else {
    canvas = shrinkToCanvas(img, MAX_LONG[kind] || 2048);
  }

  say('保存用に整えています…');
  await nextFrame();
  const data = canvas.toDataURL('image/jpeg', 0.85);
  const asset = {
    kind: 'image', mime: 'image/jpeg', name: file.name || 'image.jpg',
    width: canvas.width, height: canvas.height, data,
  };
  if (converted) asset.convertedFrom = converted;
  return { asset, warning };
}
