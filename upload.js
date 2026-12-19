'use strict';
// Writing files dropped from the local computer. No VS Code dependency, so it can be tested with node:test.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PART = /^\.clips-upload-[0-9a-f]{12}\.part$/;
const STALE_MS = 60 * 60 * 1000;

// The dropped name must be one plain name: no folders, nothing that leaves the target folder.
function safeName(name) {
  const n = String(name || '').trim();
  if (!n || n === '.' || n === '..' || /[\\/\x00]/.test(n)) return null;
  return n;
}

// Exists as a directory entry, including a symbolic link that points nowhere.
const taken = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

// "photo.png" -> "photo (1).png", "photo (2).png", ... until the name is free.
function freeName(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length) || name;
  for (let i = 1; ; i++) {
    const n = ext && stem !== name ? `${stem} (${i})${ext}` : `${name} (${i})`;
    if (!taken(path.join(dir, n))) return n;
  }
}

// A short fixed-length name, so long file names still fit the 255-byte limit.
const tmpIn = (dir) => path.join(dir, `.clips-upload-${crypto.randomBytes(6).toString('hex')}.part`);

// Written to a temporary file first, so a failed upload never leaves half a file.
// Overwrite: the file a symbolic link points to is replaced, keeping the link and the file's permissions.
// Without overwrite, a name that appeared in the meantime is kept (EEXIST).
async function write(dest, bytes, overwrite) {
  let target = dest;
  let mode;
  if (overwrite) {
    try { target = await fs.promises.realpath(dest); mode = (await fs.promises.stat(target)).mode & 0o7777; } catch { target = dest; }
  }
  const tmp = tmpIn(path.dirname(target));
  try {
    await fs.promises.writeFile(tmp, bytes, { flag: 'wx' });
    if (mode !== undefined) await fs.promises.chmod(tmp, mode);
    if (overwrite) await fs.promises.rename(tmp, target);
    else {
      // link() refuses an existing name atomically; where links are not supported, copy without overwriting.
      try { await fs.promises.link(tmp, dest); } catch (e) {
        if (e.code === 'EEXIST') throw e;
        await fs.promises.copyFile(tmp, dest, fs.constants.COPYFILE_EXCL);
      }
      await fs.promises.unlink(tmp);
    }
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}

// Temporary files left by an upload that was killed midway (older than an hour).
function cleanStale(dir, now = Date.now()) {
  let n = 0;
  for (const f of (() => { try { return fs.readdirSync(dir); } catch { return []; } })()) {
    if (!PART.test(f)) continue;
    try { if (now - fs.lstatSync(path.join(dir, f)).mtimeMs > STALE_MS) { fs.unlinkSync(path.join(dir, f)); n++; } } catch { /* gone */ }
  }
  return n;
}

module.exports = { safeName, freeName, write, taken, cleanStale };
