// panoui.js：傾きで見る・没入表示（画面の部品を全部消して、右上の × だけにする）・全画面・右／左タップ。
// app.js の 360度ビュー（bindPanoButtons・enterImmersive・bindImmersiveTaps）と同じ動き・同じ言葉を、
// 要素を引数で受けとる形にしたもの。第1段階では streetview.js だけが使う（app.js は変えない）。

export function gyroResultMessage(r) {
  if (r === 'denied') return '傾きが許可されませんでした。Safari を閉じて開きなおすと、もう一度たずねられることがあります。ドラッグでも見回せます。';
  if (r === 'noevents') return 'この端末では傾きが読みとれませんでした（https のページでないと使えないことがあります）。ドラッグで見回せます。';
  if (r === 'unsupported') return 'この端末は傾きに対応していません。ドラッグで見回せます。';
  return '';
}

function requestFs(elm) {
  try {
    if (elm.requestFullscreen) elm.requestFullscreen().catch(() => {});
    else if (elm.webkitRequestFullscreen) elm.webkitRequestFullscreen();
  } catch (_) { /* iPhone の Safari では使えない */ }
}
function exitFullscreenSafe() {
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement && document.webkitExitFullscreen) document.webkitExitFullscreen();
}

/**
 * @param {{root:HTMLElement, host:HTMLElement, xBtn:HTMLElement, hintEl:HTMLElement, gyroBtn?:HTMLElement,
 *   getViewer:()=>any, onMessage?:(text:string, ms?:number)=>void, fsTarget?:HTMLElement}} o
 *   root に 'immersive' が付くと、CSS が画面の部品を消して × を出す。
 */
export function createPanoUi(o) {
  let hintTimer = null;
  const say = (t, ms) => { if (o.onMessage) o.onMessage(t, ms); };

  function setGyroButton(on) {
    if (!o.gyroBtn) return;
    o.gyroBtn.setAttribute('aria-pressed', String(on));
    o.gyroBtn.textContent = on ? '傾きをやめる（指で見る）' : '傾きで見る';
  }
  function showHint(text, ms = 4500) {
    const h = o.hintEl;
    clearTimeout(hintTimer);
    h.textContent = text; h.classList.remove('fade'); h.hidden = false;
    hintTimer = setTimeout(() => { h.classList.add('fade'); setTimeout(() => { h.hidden = true; }, 700); }, ms);
  }
  function hideHint() {
    clearTimeout(hintTimer);
    o.hintEl.hidden = true; o.hintEl.classList.remove('fade');
  }
  function enter() {
    o.root.classList.add('immersive');
    const v = o.getViewer();
    const n = v && v.urls ? v.urls.length : 1;
    const hasArrow = !!(v && v.arrows && v.arrows.length);
    showHint(n >= 2
      ? `${hasArrow ? '写真の中の矢印をタップでも進めます。' : ''}画面の右をタップで「つぎの写真」、左で「まえの写真」。右上の × で終わります。`
      : '端末を動かして見回そう。右上の × で終わります。');
  }
  function leave() {
    o.root.classList.remove('immersive');
    hideHint();
  }
  const isImmersive = () => o.root.classList.contains('immersive');

  /** 傾きで見る（ボタンを押した処理の中で呼ぶこと。iOS の許可ダイアログのため、先に await を置かない） */
  function toggleGyro() {
    const v = o.getViewer();
    if (!v) return Promise.resolve();
    const turningOn = !v.gyro;
    // 先に傾きの許可をたずねる（iOS は、押した直後でないと許可ダイアログが出ない。全画面を先に頼むと許可が取れなくなる）
    const p = v.setGyro(turningOn);
    // iPhone・iPad（許可が要る端末）では全画面を頼まない。没入表示で部品は消える
    if (turningOn && !(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function')) requestFs(o.fsTarget || o.root);
    return p.then((r) => {
      setGyroButton(r === 'on');
      if (r === 'on') { enter(); return; }
      exitFullscreenSafe();
      const m = gyroResultMessage(r);
      if (m) say(m, 7000);
    });
  }

  /** 没入表示を終える（傾きもやめる）。× を押したとき・画面を切りかえるときに呼ぶ */
  function exit() {
    const v = o.getViewer();
    if (v && v.gyro) v.setGyro(false);
    setGyroButton(false);
    leave();
    exitFullscreenSafe();
  }

  // 没入表示のとき、画面の右がわ・左がわをタップ（なぞらずに軽く触れる）すると、写真を進める・もどす
  let down = null;
  o.host.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  o.host.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (e.svArrow) return;   // 矢印をタップしたときは、矢印のほうを優先（右・左タップの移動はしない）
    const v = o.getViewer();
    if (!d || !isImmersive() || !v) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || performance.now() - d.t > 450) return;
    const r = e.clientX / window.innerWidth;
    const step = r > 0.7 ? 1 : (r < 0.3 ? -1 : 0);
    if (step) v.go(step).catch(() => showHint('写真を読みこめませんでした。もう一度、軽くタップしてみてね。', 3500));
  });
  o.xBtn.addEventListener('click', exit);

  return { enter, leave, exit, toggleGyro, isImmersive, setGyroButton, showHint };
}
