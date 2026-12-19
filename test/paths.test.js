'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../paths').make(false);
const PF = require('../paths').make(true); // as on macOS / Windows

// A world with symbolic links: w/link -> real, w/wsl -> data/proj
function world() {
  const w = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clips-paths-')));
  for (const d of ['real/a/old/sub', 'data/proj', 'b']) fs.mkdirSync(path.join(w, d), { recursive: true });
  fs.symlinkSync('real', path.join(w, 'link'));
  fs.symlinkSync(path.join('data', 'proj'), path.join(w, 'wsl'));
  fs.writeFileSync(path.join(w, 'b', 'f.txt'), '');
  fs.mkdirSync(path.join(w, 'c'));
  fs.symlinkSync(path.join('..', 'b', 'f.txt'), path.join(w, 'c', 'l.txt'));
  return w;
}
const prot = (ws, item) => P.dependsOn(ws, [P.entry(item)]);

test('workspace protection: the folder, its parents, links on the way, and link targets', () => {
  const w = world();
  // Workspace opened as a symbolic link: its target and the target's parent are protected.
  assert(prot(path.join(w, 'wsl'), path.join(w, 'data', 'proj')));
  assert(prot(path.join(w, 'wsl'), path.join(w, 'data')));
  assert(prot(path.join(w, 'wsl'), path.join(w, 'wsl')));
  // Workspace opened through a linked parent: the link itself and the real folder are protected.
  assert(prot(path.join(w, 'link', 'a'), path.join(w, 'link')));
  assert(prot(path.join(w, 'link', 'a'), path.join(w, 'real')));
  assert(prot(path.join(w, 'link', 'a'), path.join(w, 'real', 'a')));
  // ...and the same folder written through the link.
  assert(prot(path.join(w, 'real', 'a'), path.join(w, 'link', 'a')));
  // Not protected: siblings, things inside the workspace, a link that merely points at it.
  assert(!prot(path.join(w, 'link', 'a'), path.join(w, 'b')));
  assert(!prot(path.join(w, 'link', 'a'), path.join(w, 'real', 'a', 'old')));
  fs.symlinkSync(path.join(w, 'real', 'a'), path.join(w, 'b', 'to-ws'));
  assert(!prot(path.join(w, 'real', 'a'), path.join(w, 'b', 'to-ws')));
});

test('dependsOn: a document opened through a link to a deleted file', () => {
  const w = world();
  assert(P.dependsOn(path.join(w, 'c', 'l.txt'), [P.entry(path.join(w, 'b', 'f.txt'))]));
  assert(!P.dependsOn(path.join(w, 'b', 'f.txt'), [P.entry(path.join(w, 'c', 'l.txt'))]), 'deleting the link leaves the file');
});

test('dependsOn: clips two levels below a deleted folder reached through a link', () => {
  const w = world();
  const ents = [P.entry(path.join(w, 'link', 'a', 'old'))];
  for (const c of ['old', 'old/sub', 'old/sub/f.txt']) assert(P.dependsOn(path.join(w, 'link', 'a', ...c.split('/')), ents), c);
  assert(!P.dependsOn(path.join(w, 'link', 'a'), ents));
});

test('ancestorAt: clips under a renamed folder follow, in their own spelling', () => {
  const w = world();
  const ent = P.entry(path.join(w, 'link', 'a', 'old'));
  const a = path.join(w, 'link', 'a', 'old', 'sub', 'f.txt');
  assert.equal(P.ancestorAt(a, ent), path.join(w, 'link', 'a', 'old'));
  assert.equal(P.ancestorAt(path.join(w, 'real', 'a', 'old', 'g.txt'), ent), path.join(w, 'real', 'a', 'old'));
  assert.equal(P.ancestorAt(path.join(w, 'b', 'f.txt'), ent), null);
});

test('folding case (macOS / Windows) keeps the original spelling for the new path', () => {
  const w = world();
  fs.mkdirSync(path.join(w, 'M', 'Old', 'SubDir'), { recursive: true });
  const ent = PF.entry(path.join(w, 'M', 'Old'));
  const a = path.join(w, 'M', 'Old', 'SubDir', 'File.txt');
  const anc = PF.ancestorAt(a, ent);
  assert.equal(anc, path.join(w, 'M', 'Old'));
  assert.equal(path.join(path.dirname(anc), 'New', path.relative(anc, a)), path.join(w, 'M', 'New', 'SubDir', 'File.txt'));
});

test('a link whose target name contains a backslash (POSIX) is followed as one name', { skip: process.platform === 'win32' }, () => {
  const w = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clips-paths-bs-')));
  fs.mkdirSync(path.join(w, 'real\\a', 'wsb'), { recursive: true });
  fs.mkdirSync(path.join(w, 'real', 'a'), { recursive: true });
  fs.symlinkSync('real\\a', path.join(w, 'bs'));
  assert(prot(path.join(w, 'bs', 'wsb'), path.join(w, 'real\\a')));
  assert(!prot(path.join(w, 'bs', 'wsb'), path.join(w, 'real')));
});

test('a link to a link with ".." in its target', () => {
  const w = world();
  fs.mkdirSync(path.join(w, 'x', 'y'), { recursive: true });
  fs.symlinkSync(path.join('..', '..', 'link'), path.join(w, 'x', 'y', 'up')); // -> w/link -> w/real
  assert(prot(path.join(w, 'x', 'y', 'up', 'a'), path.join(w, 'real', 'a')));
  assert(prot(path.join(w, 'x', 'y', 'up', 'a'), path.join(w, 'link')));
  assert(prot(path.join(w, 'x', 'y', 'up', 'a'), path.join(w, 'x', 'y', 'up')));
  assert(!prot(path.join(w, 'x', 'y', 'up', 'a'), path.join(w, 'b')));
});

test('a loop of links ends', () => {
  const w = world();
  fs.symlinkSync('loop2', path.join(w, 'loop1'));
  fs.symlinkSync('loop1', path.join(w, 'loop2'));
  assert.equal(typeof P.dependsOn(path.join(w, 'loop1', 'z'), [P.entry(path.join(w, 'b'))]), 'boolean');
});
