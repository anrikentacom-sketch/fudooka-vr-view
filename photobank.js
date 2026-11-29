// photobank.js：見本の360度写真の一覧。
// 今は app.js の SAMPLES.pano と同じものを写している（第2段階で app.js もここから読むようにして、2か所に分かれた状態をなくす）。
// 場所（棟・階）は、本人が確かめたことだけ書く。

/** 「練習用の見本」にする見出し（この見出しの写真を、書いてある順に入れる。順番は仮：生徒が並べかえる前提） */
export const PRACTICE_GROUP = '3階の廊下（エレベーター〜情報学習室の前）';

export const PANO_SAMPLES = [
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-068.jpg', name: '情報学習室の中（写真068）', width: 2048, height: 1024 },
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-071.jpg', name: 'パソコンがたくさんある広い部屋（写真071）', width: 2048, height: 1024 },
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-073.jpg', name: '情報学習室の中（写真073）', width: 2048, height: 1024 },
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-076.jpg', name: '情報学習室の中（写真076）', width: 2048, height: 1024 },
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-077.jpg', name: 'パソコンの部屋（窓の前の柱）（写真077）', width: 2048, height: 1024 },
  { group: '情報学習室の中（教科研究棟3階）', src: 'samples/pano/pano-080.jpg', name: '情報学習室の中（写真080）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-087.jpg', name: '窓ぎわのソファがある廊下（写真087）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-088.jpg', name: '洗面所がある廊下（写真088）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-089.jpg', name: '赤いベンチがある廊下（写真089）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-091.jpg', name: '窓の外に校舎が見える廊下（写真091）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-092.jpg', name: '緑の黒板がある廊下（写真092）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-093.jpg', name: '廊下の奥に窓がある所（写真093）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-094.jpg', name: '扉が並ぶ廊下（写真094）', width: 2048, height: 1024 },
  { group: '3階の廊下（エレベーター〜情報学習室の前）', src: 'samples/pano/pano-095.jpg', name: '教室前の廊下（写真095）', width: 2048, height: 1024 },
  { group: '3階の渡り廊下', src: 'samples/pano/pano-083.jpg', name: '3階の渡り廊下（写真083）', width: 2048, height: 1024 },
  { group: '3階の渡り廊下', src: 'samples/pano/pano-086.jpg', name: '3階の渡り廊下（写真086）', width: 2048, height: 1024 },
];

/** 練習用の見本（ビルドで写真が減ったときは、残っている分だけ） */
export const practiceSamples = () => PANO_SAMPLES.filter((s) => s.group === PRACTICE_GROUP);

/** 見本の写真の assetId（samples/sample.json と同じ：pano-087.jpg → a-p087） */
export const sampleAssetId = (src) => 'a-' + src.split('/').pop().replace(/^pano-/, 'p').replace(/\.jpg$/i, '');
