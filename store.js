'use strict';
// Reads, writes and reorders clips.json. Does not depend on VS Code.
const fs = require('fs');
const nodePath = require('path');

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };

class Store {
  constructor(root, path = nodePath) {
    this.root = root;
    this.path = path;
    this.file = path.join(root, '.vscode', 'clips.json');
  }

  // Throws on malformed JSON, so a file being edited by hand is never overwritten.
  read() {
    let text;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return { version: 1, current: null, clips: [] };
      throw e;
    }
    let d;
    try { d = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`clips.json: ${e.message}`); }
    if (!d || !Array.isArray(d.clips)) throw new Error('clips.json: "clips" must be an array');
    const seen = new Set();
    const clips = d.clips
      .map((c) => (typeof c === 'string' ? { path: c } : c))
      .filter((c) => c && typeof c.path === 'string' && c.path && !seen.has(c.path) && seen.add(c.path));
    const current = clips.some((c) => c.path === d.current) ? d.current : null;
    return { ...d, version: 1, current, clips };
  }

  update(fn) {
    const d = this.read();
    fn(d);
    // The current clip always comes first.
    const i = d.clips.findIndex((c) => c.path === d.current);
    if (i < 0) d.current = null;
    else if (i > 0) d.clips.unshift(...d.clips.splice(i, 1));
    fs.mkdirSync(this.path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n');
    try { fs.renameSync(tmp, this.file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  }

  // Path relative to the root with "/" separators, or null when outside it.
  relative(abs) {
    const { path } = this;
    for (const [r, a] of [[this.root, abs], [real(this.root), real(abs)]]) {
      const rel = path.relative(r, a);
      if (rel === '') return '.';
      if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    }
    return null;
  }

  // Inside the workspace folder paths are stored relative, outside they are absolute.
  toStored(abs) { return this.relative(abs) ?? abs; }

  toAbs(stored) { return this.path.resolve(this.root, stored); }

  add(absPaths, before) {
    let n = 0;
    this.update((d) => {
      const fresh = [...new Set(absPaths.map((p) => this.toStored(p)))].filter((p) => !d.clips.some((c) => c.path === p));
      const at = d.clips.findIndex((c) => c.path === before);
      d.clips.splice(at < 0 ? d.clips.length : at, 0, ...fresh.map((p) => ({ path: p })));
      n = fresh.length;
    });
    return n;
  }

  remove(paths) { this.update((d) => { d.clips = d.clips.filter((c) => !paths.includes(c.path)); }); }
  setCurrent(p) { this.update((d) => { d.current = p; }); }

  // After a file or folder is renamed on disk: [oldStored, newStored] pairs. Names and the
  // current mark follow; an existing clip of the new path is replaced by the renamed one.
  repath(pairs) {
    const map = new Map(pairs);
    this.update((d) => {
      // The renamed clip wins over a stale one that already pointed at the new path.
      const targets = new Set(map.values());
      const seen = new Set();
      d.clips = d.clips.filter((c) => map.has(c.path) || !targets.has(c.path))
        .map((c) => (map.has(c.path) ? { ...c, path: map.get(c.path) } : c))
        .filter((c) => !seen.has(c.path) && seen.add(c.path));
      if (map.has(d.current)) d.current = map.get(d.current);
    });
  }

  rename(p, name) {
    this.update((d) => {
      const c = d.clips.find((x) => x.path === p);
      if (!c) return;
      if (name) c.name = name; else delete c.name;
    });
  }

  // Moving down lands below the target, moving up lands above it. No target means the end.
  move(paths, target) {
    if (paths.includes(target)) return;
    this.update((d) => {
      const from = d.clips.findIndex((c) => paths.includes(c.path));
      const to = d.clips.findIndex((c) => c.path === target);
      const moving = d.clips.filter((c) => paths.includes(c.path));
      const rest = d.clips.filter((c) => !paths.includes(c.path));
      const t = rest.findIndex((c) => c.path === target);
      rest.splice(t < 0 ? rest.length : t + (from < to ? 1 : 0), 0, ...moving);
      d.clips = rest;
    });
  }
}

// Supports the files.exclude patterns that depend only on a name (**/name, *.ext).
function makeExcluder(exclude) {
  const res = Object.entries(exclude || {})
    .filter(([, v]) => v === true)
    .map(([k]) => k.replace(/^\*\*\//, '').replace(/\/(\*\*)?$/, ''))
    .filter((k) => k && !/[/{}[\]]/.test(k))
    .map((k) => new RegExp('^' + k.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.') + '$'));
  return (name) => res.some((r) => r.test(name));
}

module.exports = { Store, makeExcluder };
