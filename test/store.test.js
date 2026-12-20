'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, makeExcluder } = require('../store');

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'));
  t.after(() => fs.rmSync(base, { recursive: true }));
  const root = path.join(base, 'ws');
  for (const d of ['a', 'b', 'c/日本語 フォルダ']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const s = new Store(root);
  return { base, root, s, order: () => s.read().clips.map((c) => c.path).join(',') };
}

test('add, dedupe, reorder, current', (t) => {
  const { root, s, order } = setup(t);
  assert.equal(s.add(['a', 'b', 'c', 'c/日本語 フォルダ'].map((p) => path.join(root, p))), 4);
  assert.equal(s.add([path.join(root, 'a')]), 0);
  s.move(['a'], 'b'); assert.equal(order(), 'b,a,c,c/日本語 フォルダ');
  s.move(['c'], 'b'); assert.equal(order(), 'c,b,a,c/日本語 フォルダ');
  s.move(['c', 'b'], undefined); assert.equal(order(), 'a,c/日本語 フォルダ,c,b');
  s.move(['a'], 'a'); assert.equal(order(), 'a,c/日本語 フォルダ,c,b');
  s.setCurrent('b'); assert.equal(order(), 'b,a,c/日本語 フォルダ,c');
  s.move(['a'], 'b'); assert.equal(order(), 'b,a,c/日本語 フォルダ,c');
  s.rename('a', '別名'); assert.equal(s.read().clips[1].name, '別名');
  s.rename('a', ''); assert.ok(!('name' in s.read().clips[1]));
  s.remove(['b']); assert.equal(s.read().current, null);
  assert.equal(order(), 'a,c/日本語 フォルダ,c');
});

test('symlinks normalise to relative, outside stays absolute', (t) => {
  const { base, root } = setup(t);
  const link = path.join(base, 'link');
  fs.symlinkSync(root, link, 'junction');
  fs.mkdirSync(root + '2');
  const s = new Store(link);
  assert.equal(s.toStored(path.join(root, 'a')), 'a');
  assert.equal(s.toStored(path.join(link, 'a')), 'a');
  assert.equal(s.toStored(root + '2'), root + '2');
  assert.equal(s.toAbs('a'), path.join(link, 'a'));
});

test('malformed clips.json is never overwritten', (t) => {
  const { root, s } = setup(t);
  fs.mkdirSync(path.join(root, '.vscode'));
  fs.writeFileSync(s.file, '{ 途中');
  assert.throws(() => s.add([path.join(root, 'a')]), /clips\.json/);
  assert.equal(fs.readFileSync(s.file, 'utf8'), '{ 途中');
});

test('files.exclude', () => {
  const ex = makeExcluder({ '**/.git': true, '**/*.pyc': true, '**/node_modules': false });
  assert.deepEqual(['.git', '.gitignore', 'x.pyc', 'node_modules'].map(ex), [true, false, true, false]);
});

test('Windows paths are stored with forward slashes', () => {
  const s = new Store('C:\\Users\\me\\ws', path.win32);
  assert.equal(s.toStored('c:\\Users\\me\\ws\\a\\b'), 'a/b');
  assert.equal(s.toStored('D:\\other'), 'D:\\other');
  assert.equal(s.toStored('C:\\Users\\me\\ws2'), 'C:\\Users\\me\\ws2');
  assert.equal(s.toAbs('a/b'), 'C:\\Users\\me\\ws\\a\\b');
});

test('every message and title is translated', () => {
  const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  const code = ['extension.js', 'gallery.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  const used = [...code.matchAll(/\bt\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), Object.keys(load('l10n/bundle.l10n.ja.json')).sort());
  const en = load('package.nls.json');
  assert.deepEqual(Object.keys(en), Object.keys(load('package.nls.ja.json')));
  for (const [, k] of JSON.stringify(load('package.json')).matchAll(/"%([^%"]+)%"/g)) assert.ok(en[k], k);
});

test('repath moves clips, names and the current mark, dropping duplicates', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-repath-'));
  const s = new Store(root);
  s.add([path.join(root, 'old'), path.join(root, 'old', 'sub'), path.join(root, 'new'), path.join(root, 'other')]);
  s.rename('old/sub', 'Sub');
  s.setCurrent('old/sub');
  s.repath([['old', 'renamed'], ['old/sub', 'renamed/sub']]);
  const d = s.read();
  assert.deepEqual(d.clips.map((c) => c.path), ['renamed/sub', 'renamed', 'new', 'other']);
  assert.equal(d.clips[0].name, 'Sub');
  assert.equal(d.current, 'renamed/sub');
  s.repath([['other', 'new']]);
  assert.deepEqual(s.read().clips.map((c) => c.path), ['renamed/sub', 'renamed', 'new']);
});

test('repath: the renamed clip replaces a stale clip of the new path, keeping its name', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-repath2-'));
  const s = new Store(root);
  s.add([path.join(root, 'b.md'), path.join(root, 'a.md')]);
  s.rename('a.md', 'Minutes');
  s.repath([['a.md', 'b.md']]);
  assert.deepEqual(s.read().clips, [{ path: 'b.md', name: 'Minutes' }]);
});
