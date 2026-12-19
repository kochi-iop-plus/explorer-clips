'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, create } = require('../create');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clips-create-'));

test('check accepts plain and nested names', () => {
  const d = tmp();
  assert.deepEqual(check(d, 'a.txt'), { abs: path.join(d, 'a.txt') });
  assert.deepEqual(check(d, '  x/y/z.md  '), { abs: path.join(d, 'x', 'y', 'z.md') });
  assert.deepEqual(check(d, 'new/'), { abs: path.join(d, 'new'), folder: true });
  assert.deepEqual(check(d, 'x/y/'), { abs: path.join(d, 'x', 'y'), folder: true });
});

test('check refuses empty, escaping, existing and file-parent names', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'f.txt'), '');
  fs.mkdirSync(path.join(d, 'sub'));
  assert.equal(check(d, '   ').error, 'empty');
  assert.equal(check(d, '../out').error, 'invalid');
  assert.equal(check(d, 'a/./b').error, 'invalid');
  assert.equal(check(d, '/etc/x').error, 'invalid');
  assert.deepEqual(check(d, 'f.txt'), { error: 'exists', name: 'f.txt' });
  assert.deepEqual(check(d, 'sub'), { error: 'exists', name: 'sub' });
  assert.deepEqual(check(d, 'f.txt/inner'), { error: 'notDir', name: 'f.txt' });
});

test('create makes files and folders with their parents and never overwrites', () => {
  const d = tmp();
  create(path.join(d, 'p', 'q', 'n.txt'), 'file');
  assert.equal(fs.readFileSync(path.join(d, 'p', 'q', 'n.txt'), 'utf8'), '');
  create(path.join(d, 'p', 'r', 's'), 'dir');
  assert(fs.statSync(path.join(d, 'p', 'r', 's')).isDirectory());
  fs.writeFileSync(path.join(d, 'keep.txt'), 'data');
  assert.throws(() => create(path.join(d, 'keep.txt'), 'file'), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(d, 'keep.txt'), 'utf8'), 'data');
  assert.throws(() => create(path.join(d, 'p'), 'dir'), /EEXIST/);
});

test('checkRename: plain names in the same folder, no clobbering', () => {
  const { checkRename } = require('../create');
  const d = tmp();
  const f = path.join(d, 'a.txt');
  fs.writeFileSync(f, '');
  fs.writeFileSync(path.join(d, 'b.txt'), '');
  assert.deepEqual(checkRename(f, 'c.txt'), { abs: path.join(d, 'c.txt') });
  assert.deepEqual(checkRename(f, 'a.txt'), { same: true });
  assert.equal(checkRename(f, '').error, 'empty');
  assert.deepEqual(checkRename(f, 'b.txt'), { error: 'exists', name: 'b.txt' });
  assert.equal(checkRename(f, 'sub/c.txt').error, 'invalid');
  assert.equal(checkRename(f, '..').error, 'invalid');
  // Only the case changes: allowed (on a case-insensitive file system it is the same entry).
  assert.deepEqual(checkRename(f, 'A.txt'), { abs: path.join(d, 'A.txt') });
});

test('checkRename keeps spaces as typed and refuses a hard link under another name', () => {
  const { checkRename } = require('../create');
  const d = tmp();
  const f = path.join(d, ' a.txt');
  fs.writeFileSync(f, '');
  assert.deepEqual(checkRename(f, ' a.txt'), { same: true }, 'unchanged input must not drop the space');
  // A trailing space is kept elsewhere; Windows cannot have it, so there it is refused.
  if (process.platform === 'win32') assert.equal(checkRename(f, 'b.txt ').error, 'invalid');
  else assert.deepEqual(checkRename(f, 'b.txt '), { abs: path.join(d, 'b.txt ') });
  assert.deepEqual(checkRename(f, '  b.txt'), { abs: path.join(d, '  b.txt') });
  assert.equal(checkRename(f, '   ').error, 'empty');
  fs.writeFileSync(path.join(d, 'x.txt'), '');
  fs.linkSync(path.join(d, 'x.txt'), path.join(d, 'y.txt'));
  assert.deepEqual(checkRename(path.join(d, 'x.txt'), 'y.txt'), { error: 'exists', name: 'y.txt' });
});
