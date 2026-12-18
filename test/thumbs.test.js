'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const T = require('../thumbs');

const rgba = (w, h, f) => { const d = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4); return d; };
const png = (w, h, f) => PNG.sync.write({ width: w, height: h, data: rgba(w, h, f) });
const jpg = (w, h, f) => Buffer.from(jpeg.encode({ width: w, height: h, data: rgba(w, h, f) }, 90).data);

// A JPEG with an EXIF block whose only tag is Orientation.
function withOrientation(buf, o, le = false) {
  const tiff = Buffer.alloc(26);
  tiff.write(le ? 'II' : 'MM', 0, 'latin1');
  const w16 = (v, at) => (le ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at));
  const w32 = (v, at) => (le ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at));
  w16(42, 2); w32(8, 4); w16(1, 8); w16(0x0112, 10); w16(3, 12); w32(1, 14); w16(o, 18); w32(0, 22);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([buf.subarray(0, 2), head, body, buf.subarray(2)]);
}

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thumbs-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

test('probe reads sizes, components and orientation from the header only', () => {
  assert.deepEqual(T.probe(png(300, 200, () => [0, 0, 0, 255])), { type: 'png', width: 300, height: 200, interlaced: false });
  const il = png(300, 200, () => [0, 0, 0, 255]); il[28] = 1;
  assert.equal(T.probe(il).interlaced, true);
  const j = jpg(64, 48, () => [10, 20, 30, 255]);
  assert.deepEqual(T.probe(j), { type: 'jpeg', orientation: 1, components: 3, width: 64, height: 48 });
  assert.equal(T.probe(withOrientation(j, 6)).orientation, 6);
  assert.equal(T.probe(withOrientation(j, 8, true)).orientation, 8);
  assert.equal(T.probe(withOrientation(j, 6)).width, 64);
  assert.equal(T.probe(Buffer.from('GIF89a')), null);
  assert.equal(T.probe(j.subarray(0, 20)), null); // header cut before the frame
});

test('plan decides between generating, the original and an icon', () => {
  const big = { type: 'png', width: 3000, height: 2000 };
  assert.equal(T.plan('.png', 500e3, big), 'thumb');
  assert.equal(T.plan('.PNG', 50e3, { type: 'png', width: 800, height: 600 }), 'original');
  assert.equal(T.plan('.png', 50e3, { type: 'png', width: 4000, height: 3000 }), 'thumb'); // small file, many pixels
  assert.equal(T.plan('.png', 5e6, { type: 'png', width: 12000, height: 9000 }), 'icon');
  assert.equal(T.plan('.jpg', 5e6, { type: 'jpeg', width: 4000, height: 3000, components: 4 }), 'original');
  assert.equal(T.plan('.png', 3e6, { type: 'png', width: 1000, height: 1000, interlaced: true }), 'original'); // never given to pngjs
  assert.equal(T.plan('.png', 3e6, { type: 'png', width: 9000, height: 9000, interlaced: true }), 'icon');
  assert.equal(T.plan('.svg', 10e3, null), 'original');
  assert.equal(T.plan('.gif', 100e6, null), 'icon');
  assert.equal(T.plan('.jpg', 5e6, null), 'original');
});

test('downscale averages areas and weights colour by alpha', () => {
  const src = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 0, 0, 255, 0, 0]); // red, blue, transparent x2
  assert.deepEqual([...T.downscale(src, 2, 2, 1, 1)], [128, 0, 128, 128]);
  const s = T.downscale(rgba(9, 6, (x) => [x * 10, 0, 0, 255]), 9, 6, 3, 2);
  assert.deepEqual([0, 4, 8].map((i) => s[i]), [10, 40, 70]);
  assert.deepEqual(T.fit(4000, 3000), [512, 384]);
  assert.deepEqual(T.fit(100, 50), [100, 50]);
});

test('orient matches the EXIF meaning of each value', () => {
  // 2x1: left pixel A, right pixel B
  const px = Buffer.from([1, 1, 1, 1, 2, 2, 2, 2]);
  const at = (r) => [...r.data].filter((_, i) => i % 4 === 0);
  assert.deepEqual(at(T.orient(px, 2, 1, 1)), [1, 2]);
  assert.deepEqual(at(T.orient(px, 2, 1, 2)), [2, 1]);
  assert.deepEqual(at(T.orient(px, 2, 1, 3)), [2, 1]);
  const r6 = T.orient(px, 2, 1, 6); // rotate 90 clockwise: A on top
  assert.deepEqual([r6.width, r6.height, ...at(r6)], [1, 2, 1, 2]);
  const r8 = T.orient(px, 2, 1, 8); // rotate 90 counter-clockwise: B on top
  assert.deepEqual([r8.width, r8.height, ...at(r8)], [1, 2, 2, 1]);
});

test('makeThumb writes a small JPEG, or a PNG when there is transparency', (t) => {
  const d = tmp(t);
  const a = path.join(d, 'a.jpg');
  fs.writeFileSync(a, withOrientation(jpg(800, 400, (x) => [x % 256, 100, 50, 255]), 6));
  const fa = T.makeThumb(a, path.join(d, 'out-a'), T.probe(fs.readFileSync(a)));
  assert.equal(path.extname(fa), '.jpg');
  const ja = jpeg.decode(fs.readFileSync(fa));
  assert.deepEqual([ja.width, ja.height], [256, 512]); // rotated by the EXIF tag

  const b = path.join(d, 'b.png');
  fs.writeFileSync(b, png(1000, 500, (x) => [0, 0, 255, x < 500 ? 0 : 255]));
  const fb = T.makeThumb(b, path.join(d, 'out-b'), T.probe(fs.readFileSync(b)));
  assert.equal(path.extname(fb), '.png');
  const pb = PNG.sync.read(fs.readFileSync(fb));
  assert.deepEqual([pb.width, pb.height, pb.data[3], pb.data[(pb.width - 1) * 4 + 2]], [512, 256, 0, 255]);
  assert.deepEqual(fs.readdirSync(d).filter((f) => f.endsWith('.tmp')), []);
});

test('cacheKey changes with the file', () => {
  const k = T.cacheKey('/a.png', 1, 2);
  assert.match(k, /^[0-9a-f]{40}$/);
  assert.notEqual(k, T.cacheKey('/a.png', 1, 3));
  assert.notEqual(k, T.cacheKey('/a.png', 2, 2));
  assert.ok(T.isImage('x.JPEG') && T.isImage('y.svg') && !T.isImage('z.txt'));
});

test('readHead reads further when JPEG metadata pushes the frame past the first read', async (t) => {
  const d = tmp(t);
  const j = jpg(64, 48, () => [1, 2, 3, 255]);
  const app2 = Buffer.alloc(65535 + 2, 0x41);
  app2[0] = 0xff; app2[1] = 0xe2; app2.writeUInt16BE(65535, 2);
  const f = path.join(d, 'meta.jpg');
  fs.writeFileSync(f, Buffer.concat([j.subarray(0, 2), ...Array(10).fill(app2), j.subarray(2)])); // ~640 KB before the frame
  const info = T.probe(await T.readHead(f));
  assert.deepEqual([info.width, info.height], [64, 48]);
});
