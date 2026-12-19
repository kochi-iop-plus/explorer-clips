'use strict';
// Which directory entries a path depends on, so that renaming or deleting an entry can tell what
// it affects. No VS Code dependency, so it can be tested with node:test.
//
// Every entry is written with the folders above it resolved but the entry itself not, because
// renaming or deleting a symbolic link acts on the link, not on what it points to.
const fs = require('fs');
const path = require('path');

const FOLD = process.platform !== 'linux'; // macOS and Windows file systems usually ignore case

function make(fold = FOLD) {
  const f = fold ? (p) => p.toLowerCase() : (p) => p;
  const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

  const entry = (p) => {
    const abs = path.resolve(p);
    let dir;
    try { dir = fs.realpathSync.native(path.dirname(abs)); } catch { dir = path.dirname(abs); }
    return f(path.join(dir, path.basename(abs)));
  };

  // Every entry passed through when the path is opened: each folder on the way, each symbolic
  // link, and everything on the way to where the links point. Each is recorded as written and
  // also the way entry() writes it (on Windows, realpath also rewrites mapped and subst drives
  // and short names), so the two always meet.
  const chain = (p) => {
    const out = [];
    const abs = path.resolve(p);
    let cur = path.parse(abs).root;
    const queue = abs.slice(cur.length).split(path.sep).filter(Boolean);
    let hops = 0;
    while (queue.length) {
      const part = queue.shift();
      if (part === '.') continue;
      if (part === '..') { cur = path.dirname(cur); continue; }
      const next = path.join(cur, part);
      out.push(f(next));
      const e = entry(next);
      if (e !== f(next)) out.push(e);
      let st = null;
      try { st = fs.lstatSync(next); } catch { /* missing: the rest is plain text */ }
      if (st && st.isSymbolicLink() && hops++ < 40) {
        let target;
        try { target = fs.readlinkSync(next); } catch { cur = next; continue; }
        // Resolved from the folder the link is in (cur has no links left, so '..' is safe here).
        // On Windows this also gives "\\data" the drive it is on.
        const to = path.resolve(cur, target);
        cur = path.parse(to).root;
        queue.unshift(...to.slice(cur.length).split(path.sep).filter(Boolean));
      } else cur = next;
    }
    return out;
  };

  // Does opening p pass through any of these entries (or something inside them)?
  const dependsOn = (p, entries) => chain(p).some((c) => entries.some((e) => inside(c, e)));

  // The ancestor of p (or p itself) that is this entry, kept as p writes it (same case).
  const ancestorAt = (p, ent) => {
    for (let a = path.resolve(p); ; a = path.dirname(a)) {
      if (entry(a) === ent) return a;
      if (path.dirname(a) === a) return null;
    }
  };

  return { fold: f, inside, entry, chain, dependsOn, ancestorAt };
}

module.exports = { ...make(), make };
