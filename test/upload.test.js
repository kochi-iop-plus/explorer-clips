'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { safeName, freeName, write } = require('../upload');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clips-upload-'));
const left = (d) => fs.readdirSync(d).filter((f) => f.startsWith('.clips-upload-'));

test('safeName keeps plain names and refuses paths', () => {
  assert.equal(safeName(' photo.png '), 'photo.png');
  for (const bad of ['', '.', '..', 'a/b', '..\\x', 'a\x00b', undefined]) assert.equal(safeName(bad), null, String(bad));
  // Names Windows cannot hold (':' would write an alternate data stream, a trailing dot is dropped).
  for (const n of ['a:b.txt', 'photo.', 'CON', 'nul.txt', 'q?.png']) assert.equal(safeName(n), process.platform === 'win32' ? null : n, n);
});

test('freeName numbers the stem and keeps the extension', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'p.png'), '');
  assert.equal(freeName(d, 'p.png'), 'p (1).png');
  fs.writeFileSync(path.join(d, 'p (1).png'), '');
  assert.equal(freeName(d, 'p.png'), 'p (2).png');
  assert.equal(freeName(d, '.bashrc'), '.bashrc (1)');
  assert.equal(freeName(d, 'Makefile'), 'Makefile (1)');
});

test('write creates, refuses to clobber without overwrite, and leaves no temp file', async () => {
  const d = tmp();
  const f = path.join(d, 'a.bin');
  await write(f, Buffer.from([1, 2, 3]), false);
  assert.deepEqual([...fs.readFileSync(f)], [1, 2, 3]);
  await assert.rejects(write(f, Buffer.from('new'), false), /EEXIST/);
  assert.deepEqual([...fs.readFileSync(f)], [1, 2, 3]);
  await write(f, Buffer.from('new'), true);
  assert.equal(fs.readFileSync(f, 'utf8'), 'new');
  await assert.rejects(write(path.join(d, 'no', 'such', 'x'), Buffer.from('x'), false));
  assert.deepEqual(left(d), []);
});

// Windows keeps only "read-only or not" (stat shows 0o666 or 0o444), so the exact bits are
// checked elsewhere and read-only is checked everywhere.
const POSIX = process.platform !== 'win32';

test('overwrite keeps a read-only file read-only', async () => {
  const d = tmp();
  const ro = path.join(d, 'ro.txt');
  fs.writeFileSync(ro, 'old');
  fs.chmodSync(ro, 0o444);
  await write(ro, Buffer.from('new'), true);
  assert.equal(fs.readFileSync(ro, 'utf8'), 'new');
  assert.equal(fs.statSync(ro).mode & 0o200, 0, 'the file must stay read-only');
  assert.deepEqual(left(d), []);
  fs.chmodSync(ro, 0o644);
});

test('overwrite keeps permissions and writes through a symbolic link', async () => {
  const d = tmp();
  const secret = path.join(d, 'secret');
  fs.writeFileSync(secret, 'old');
  fs.chmodSync(secret, 0o600);
  await write(secret, Buffer.from('new'), true);
  if (POSIX) assert.equal(fs.statSync(secret).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'new');
  fs.mkdirSync(path.join(d, 'dot'));
  fs.writeFileSync(path.join(d, 'dot', 'config.yml'), 'orig');
  fs.chmodSync(path.join(d, 'dot', 'config.yml'), 0o755);
  fs.symlinkSync(path.join('dot', 'config.yml'), path.join(d, 'config.yml'));
  await write(path.join(d, 'config.yml'), Buffer.from('updated'), true);
  assert(fs.lstatSync(path.join(d, 'config.yml')).isSymbolicLink(), 'the link must stay a link');
  assert.equal(fs.readFileSync(path.join(d, 'dot', 'config.yml'), 'utf8'), 'updated');
  if (POSIX) assert.equal(fs.statSync(path.join(d, 'dot', 'config.yml')).mode & 0o777, 0o755);
  assert.deepEqual(left(d), []);
  assert.deepEqual(left(path.join(d, 'dot')), []);
});

test('long names that fit the file system can be uploaded', async () => {
  const d = tmp();
  const name = 'あ'.repeat(80) + '.txt'; // 244 bytes
  await write(path.join(d, name), Buffer.from('x'), false);
  assert(fs.existsSync(path.join(d, name)));
});

test('dangling links count as taken names', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.txt'), '');
  fs.symlinkSync('nowhere', path.join(d, 'a (1).txt'));
  assert.equal(freeName(d, 'a.txt'), 'a (2).txt');
  assert.equal(require('../upload').taken(path.join(d, 'a (1).txt')), true);
});

test('cleanStale removes only old leftovers of ours', () => {
  const { cleanStale } = require('../upload');
  const d = tmp();
  const old = path.join(d, '.clips-upload-0123456789ab.part');
  const fresh = path.join(d, '.clips-upload-ba9876543210.part');
  const other = path.join(d, '.someone.part');
  for (const f of [old, fresh, other]) fs.writeFileSync(f, '');
  const past = Date.now() / 1000 - 7200;
  fs.utimesSync(old, past, past);
  fs.utimesSync(other, past, past);
  assert.equal(cleanStale(d), 1);
  assert(!fs.existsSync(old) && fs.existsSync(fresh) && fs.existsSync(other));
});

test('replacing keeps the old file when putting the new one fails, and removes it on success', async () => {
  const { replacing } = require('../upload');
  const d = tmp();
  const dest = path.join(d, 'conf.txt');
  fs.writeFileSync(dest, 'OLD');
  // Nothing was put down: the old file goes back.
  await assert.rejects(replacing(dest, async () => { throw new Error('EACCES'); }), /EACCES/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'OLD');
  assert.deepEqual(fs.readdirSync(d), ['conf.txt']);
  // Something is there now: nothing is deleted, the old file stays under the hidden name the error gives.
  let kept;
  await assert.rejects(replacing(dest, async () => { fs.writeFileSync(dest, 'OTHER'); throw new Error('EEXIST'); }), (e) => { kept = /kept as (.*)\)$/.exec(e.message)[1]; return true; });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'OTHER');
  assert.equal(fs.readFileSync(kept, 'utf8'), 'OLD');
  fs.renameSync(kept, dest);
  await replacing(dest, async () => { fs.writeFileSync(dest, 'NEW', { flag: 'wx' }); });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'NEW');
  assert.deepEqual(fs.readdirSync(d), ['conf.txt']);
});
