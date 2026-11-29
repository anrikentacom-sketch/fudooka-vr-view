// sw.js：オフライン用。https（または localhost）のときだけ app.js・streetview.js が登録する。
// 方針：キャッシュにあればそれを返し、裏で最新を取りに行く（次に開いたときに新しくなる）。
const CACHE = 'tsunagu-map360-view-v8';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'map.js', 'viewer.js', 'spottypes.js', 'imageimport.js',
  'streetview.html', 'streetview.css', 'streetview.js', 'svcore.js', 'photobank.js', 'panoui.js', 'samples/sv-sample.json',
  'manifest.webmanifest', 'lib/three.module.min.js', 'lib/three.core.min.js',
  'samples/sample.json', 'map3d.html', 'map3d.js', 'lib/jsm/loaders/GLTFLoader.js', 'lib/jsm/controls/OrbitControls.js', 'lib/jsm/utils/BufferGeometryUtils.js', 'samples/floor-campus.jpg', 
  'samples/plans/kyoka-3f.png', 
  'samples/pano/pano-068.jpg',
  'samples/pano/pano-071.jpg',
  'samples/pano/pano-073.jpg',
  'samples/pano/pano-076.jpg',
  'samples/pano/pano-077.jpg',
  'samples/pano/pano-080.jpg',
  'samples/pano/pano-083.jpg',
  'samples/pano/pano-086.jpg',
  'samples/pano/pano-087.jpg',
  'samples/pano/pano-088.jpg',
  'samples/pano/pano-089.jpg',
  'samples/pano/pano-091.jpg',
  'samples/pano/pano-092.jpg',
  'samples/pano/pano-093.jpg',
  'samples/pano/pano-094.jpg',
  'samples/pano/pano-095.jpg',
];

self.addEventListener('install', (e) => {
  // 1つ取れなくても全体を失敗させない（three.core.min.js は版によって無いため）
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(FILES.map((f) => c.add(f)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || new Response('オフラインで、まだ保存されていないファイルです。', { status: 503 });
  }));
});
