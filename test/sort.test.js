'use strict';
const test = require('node:test');
const assert = require('assert');
const { sortRoots, sortChildren, mode } = require('../sort');

const it = (label, mtime, extra = {}) => ({ label, mtime, dir: false, ...extra });
const labels = (xs) => xs.map((x) => x.label);

test('unknown modes fall back to clip order', () => {
  assert.equal(mode('bogus'), 'clip');
  assert.equal(mode(undefined), 'clip');
});

test('roots: current stays first; clip keeps the saved order', () => {
  const xs = [it('b', 2), it('C', 1, { current: true }), it('a', 3)];
  assert.deepEqual(labels(sortRoots('clip', xs)), ['C', 'b', 'a']);
  assert.deepEqual(labels(sortRoots('nameAsc', xs)), ['C', 'a', 'b']);
  assert.deepEqual(labels(sortRoots('nameDesc', xs)), ['C', 'b', 'a']);
  assert.deepEqual(labels(sortRoots('dateAsc', xs)), ['C', 'b', 'a']);
  assert.deepEqual(labels(sortRoots('dateDesc', xs)), ['C', 'a', 'b']);
});

test('names sort naturally and ignore case', () => {
  const xs = [it('file10', 0), it('File2', 0), it('file1', 0)];
  assert.deepEqual(labels(sortRoots('nameAsc', xs)), ['file1', 'File2', 'file10']);
});

test('dates: ties by name, undated items last in both directions', () => {
  const xs = [it('z', 5), it('none', undefined), it('a', 5), it('old', 1)];
  assert.deepEqual(labels(sortRoots('dateAsc', xs)), ['old', 'a', 'z', 'none']);
  assert.deepEqual(labels(sortRoots('dateDesc', xs)), ['a', 'z', 'old', 'none']);
});

test('children: folders first; clip means by name', () => {
  const xs = [it('b.txt', 9), it('dirZ', 1, { dir: true }), it('a.txt', 1), it('dirA', 5, { dir: true })];
  assert.deepEqual(labels(sortChildren('clip', xs)), ['dirA', 'dirZ', 'a.txt', 'b.txt']);
  assert.deepEqual(labels(sortChildren('nameDesc', xs)), ['dirZ', 'dirA', 'b.txt', 'a.txt']);
  assert.deepEqual(labels(sortChildren('dateDesc', xs)), ['dirA', 'dirZ', 'b.txt', 'a.txt']);
  assert.deepEqual(labels(xs), ['b.txt', 'dirZ', 'a.txt', 'dirA'], 'input must not be mutated');
});
