'use strict';
// New files and folders. No VS Code dependency, so it can be tested with node:test.
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';
const SEP = WIN ? /[\\/]/ : /\//;
const BAD = WIN ? /[<>:"|?*\x00-\x1f]/ : /\x00/;

// Windows device names, with or without an extension.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// One name that this system cannot hold: '.', '..', forbidden characters, and on Windows a
// trailing dot or space (Win32 drops it, so another name would be written) and device names.
const badName = (p) => p === '.' || p === '..' || BAD.test(p) || (WIN && (/[. ]$/.test(p) || RESERVED.test(p)));

const kindOf = (p) => { try { return fs.statSync(p).isDirectory() ? 'dir' : 'file'; } catch { return null; } };

// Like the Explorer, "a/b/c.txt" also creates the folders a and b.
// A trailing separator ("notes/") asks for a folder: { abs, folder: true }.
// Returns { abs } or { error: 'empty' | 'invalid' | 'exists' | 'notDir', name }.
function check(dir, input) {
  const text = String(input || '').trim();
  if (!text) return { error: 'empty' };
  if (path.isAbsolute(text) || SEP.test(text[0])) return { error: 'invalid', name: text };
  const parts = text.split(SEP).filter(Boolean);
  for (const p of parts) {
    if (badName(p)) return { error: 'invalid', name: p };
  }
  let at = dir;
  for (const p of parts.slice(0, -1)) {
    at = path.join(at, p);
    if (kindOf(at) === 'file') return { error: 'notDir', name: path.relative(dir, at) };
  }
  const abs = path.join(dir, ...parts);
  if (kindOf(abs)) return { error: 'exists', name: parts.join('/') };
  return SEP.test(text[text.length - 1]) ? { abs, folder: true } : { abs };
}

// A new name for an existing file or folder: one plain name in the same folder.
// Returns { abs }, { same: true } when nothing changes, or { error, name } as check() does.
// A change of case only is allowed even where the file system ignores case.
function checkRename(oldAbs, input) {
  // Used as typed: leading and trailing spaces are part of a name on most file systems.
  const name = String(input || '');
  if (!name.trim()) return { error: 'empty' };
  if (name === path.basename(oldAbs)) return { same: true };
  if (SEP.test(name) || badName(name)) return { error: 'invalid', name };
  const abs = path.join(path.dirname(oldAbs), name);
  let taken = false;
  try { fs.lstatSync(abs); taken = true; } catch { /* free */ }
  if (taken) {
    let sameFile = false;
    // Same entry with only the case changed; a hard link under another name does not count.
    try {
      // bigint: on Windows the file ID is 64 bits and loses its low bits as a Number.
      const a = fs.lstatSync(abs, { bigint: true }), b = fs.lstatSync(oldAbs, { bigint: true });
      sameFile = a.ino === b.ino && a.dev === b.dev && path.basename(abs).toLowerCase() === path.basename(oldAbs).toLowerCase();
    } catch { /* no */ }
    if (!sameFile) return { error: 'exists', name };
  }
  return { abs };
}

// Never overwrites: the last step fails if something appeared in the meantime.
function create(abs, kind) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (kind === 'dir') fs.mkdirSync(abs);
  else fs.writeFileSync(abs, '', { flag: 'wx' });
}

module.exports = { check, checkRename, create, badName };
