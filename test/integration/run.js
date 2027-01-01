'use strict';
const { runTests } = require('@vscode/test-electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ec-')));
  for (const d of ['my-app/src/api', 'my-app/docs', 'my-app/auto/deep', 'library/lib']) fs.mkdirSync(path.join(base, d), { recursive: true });
  for (const f of ['my-app/src/file2.js', 'my-app/src/file10.js', 'my-app/README.md', 'my-app/auto/deep/a.txt', 'library/lib/index.js']) fs.writeFileSync(path.join(base, f), '');
  // Images for the thumbnail grid
  const { PNG } = require('pngjs');
  const jpeg = require('jpeg-js');
  const img = path.join(base, 'my-app/img');
  fs.mkdirSync(path.join(img, 'sub'), { recursive: true });
  const noise = (w, h, alpha) => { const d = Buffer.alloc(w * h * 4); for (let i = 0; i < d.length; i++) d[i] = (i * 2654435761) >>> 24; if (!alpha) for (let i = 3; i < d.length; i += 4) d[i] = 255; return d; };
  fs.writeFileSync(path.join(img, 'big.png'), PNG.sync.write({ width: 1200, height: 900, data: noise(1200, 900, true) })); // > 200 KB: generated
  fs.writeFileSync(path.join(img, 'photo.jpg'), Buffer.from(jpeg.encode({ width: 2400, height: 1600, data: noise(2400, 1600, false) }, 90).data));
  fs.writeFileSync(path.join(img, 'small.png'), PNG.sync.write({ width: 40, height: 30, data: noise(40, 30, false) })); // shown as it is
  const huge = PNG.sync.write({ width: 1, height: 1, data: Buffer.alloc(4) });
  huge.writeUInt32BE(12000, 16); huge.writeUInt32BE(9000, 20); // header only: never decoded
  fs.writeFileSync(path.join(img, 'huge.png'), huge);
  const broken = Buffer.alloc(300 * 1024, 7);
  PNG.sync.write({ width: 1000, height: 1000, data: Buffer.alloc(4e6) }).copy(broken, 0, 0, 33); // valid header, broken data
  fs.writeFileSync(path.join(img, 'broken.png'), broken);
  fs.writeFileSync(path.join(img, 'notes.txt'), 'not an image');
  fs.writeFileSync(path.join(img, 'sub', 'deep.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  fs.writeFileSync(path.join(base, 'test.code-workspace'), JSON.stringify({ folders: [{ path: 'my-app' }, { path: 'library' }] }));
  await runTests({
    extensionDevelopmentPath: path.resolve(__dirname, '../..'),
    extensionTestsPath: path.join(__dirname, 'suite.js'),
    launchArgs: [path.join(base, 'test.code-workspace'), '--disable-workspace-trust', '--disable-gpu', '--disable-extensions', '--user-data-dir', path.join(base, 'u')],
  });
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
})().catch((e) => { console.error(e); process.exit(1); });
