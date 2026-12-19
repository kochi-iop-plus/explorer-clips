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
