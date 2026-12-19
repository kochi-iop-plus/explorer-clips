'use strict';
// New files and folders. No VS Code dependency, so it can be tested with node:test.
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';
const SEP = WIN ? /[\\/]/ : /\//;
const BAD = WIN ? /[<>:"|?*\x00-\x1f]/ : /\x00/;

// Windows device names, with or without an extension.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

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
    if (p === '.' || p === '..' || BAD.test(p) || (WIN && (/[. ]$/.test(p) || RESERVED.test(p)))) return { error: 'invalid', name: p };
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

// Never overwrites: the last step fails if something appeared in the meantime.
function create(abs, kind) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (kind === 'dir') fs.mkdirSync(abs);
  else fs.writeFileSync(abs, '', { flag: 'wx' });
}

module.exports = { check, create };
