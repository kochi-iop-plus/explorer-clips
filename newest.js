'use strict';
// The date of the newest file inside a folder, for sorting by date. No VS Code dependency.
// A folder's own mtime only changes when an entry is added, removed or renamed, not when a file
// in it is rewritten or something deeper changes, so every file is looked at.
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { makeExcluder } = require('./store');

// Generated content: slow to walk, and its dates say nothing about when the user worked here.
const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ipynb_checkpoints']);
const skipper = (exclude) => { const ex = makeExcluder(exclude); return (name) => SKIP.has(name) || ex(name); };

const LIMIT_MS = 3000; // per pass, see scan
const FRESH_MS = 10000; // an answer is reused for this long...
const COST = 20; // ...or this many times what it took: routine looks take at most ~5% of the time in total, and
// looks at a folder known to have changed ~5% for that folder
const IDLE_MS = 10000; // with nothing known to have changed, look again after this long...
const IDLE_COST = 50; // ...or this many times what it took
const POLL_MS = 5000; // how often poll is called
const HUNG_MS = 2 * LIMIT_MS + 4000; // scan checks the time only between disk calls; one of them is stuck
const GRACE_MS = 200;
const REDRAW_MS = 500; // while more folders are waiting, redraw at most this often

// One pass over a folder: the newest file date, or with files = false the newest folder date
// (several times faster). null when there is none, undefined when time ran out.
// Links to folders are not followed; the folder asked for may itself be a link.
function pass(root, skip, files, deadline) {
  let max = null;
  const see = (s) => { if (s && (max === null || s.mtimeMs > max)) max = s.mtimeMs; };
  const dirs = [root];
  while (dirs.length) {
    if (Date.now() >= deadline) return undefined;
    const dir = dirs.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
      if (!files) see(fs.statSync(dir));
    } catch { continue; }
    for (const e of entries) {
      if (skip(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { dirs.push(abs); continue; }
      if (!files || !(e.isFile() || e.isSymbolicLink())) continue;
      if (Date.now() >= deadline) return undefined;
      try { const s = fs.statSync(abs); if (s.isFile()) see(s); } catch { /* gone, or a broken link */ }
    }
  }
  return max;
}

// Synchronous: runs in a worker thread, so it takes neither the extension host's event loop nor
// the file system threads it shares with other extensions.
// mtime null means "use the folder's own date"; partial, that this is not the full answer.
function scan(root, exclude, limit = LIMIT_MS) {
  const skip = skipper(exclude);
  const all = pass(root, skip, true, Date.now() + limit);
  if (all !== undefined) return { mtime: all, partial: false };
  const dirs = pass(root, skip, false, Date.now() + limit);
  return { mtime: dirs === undefined ? null : dirs, partial: true };
}

// Answers at once with what is known, looks in the background, and calls changed() when a date
// that was given out turns out to be different.
class Newest {
  // run(abs, exclude) -> Promise<{ mtime, partial }>
  constructor(run, changed, now = () => performance.now()) {
    Object.assign(this, { run, changed, now, entries: new Map(), queue: [], busy: false, timer: null, dirty: false, restUntil: -Infinity, disposed: false });
  }

  // own: the folder's own date, used until (or unless) there is a better one
  get(abs, own, exclude) {
    const key = JSON.stringify(exclude || {});
    let e = this.entries.get(norm(abs));
    if (!e) this.entries.set(norm(abs), e = { abs, value: null, at: -Infinity, cost: 0, stale: true, reset: true, again: false, blocked: false, pending: false, seen: null, timer: null });
    // A plain copy: VS Code's settings objects are proxies, which cannot be sent to a worker.
    if (e.key !== key) Object.assign(e, { key, exclude: JSON.parse(key), skip: skipper(exclude), stale: true, reset: true, at: -Infinity });
    e.own = own;
    if (e.stale) this.look(e);
    else if (!e.pending && !e.blocked && this.now() >= Math.max(e.at + FRESH_MS, e.at + COST * e.cost, this.restUntil)) this.enqueue(e);
    return e.shown = e.value === null ? own : e.value;
  }

  // Something is known to have changed: look again as soon as this folder's cost allows.
  look(e) {
    if (e.pending || e.blocked || e.timer || this.disposed) return;
    const wait = e.at + COST * e.cost - this.now();
    if (!(wait > 0)) { this.enqueue(e); return; }
    e.timer = setTimeout(() => { e.timer = null; if (e.stale && !e.pending) this.enqueue(e); }, wait);
    if (e.timer.unref) e.timer.unref();
  }

  enqueue(e) {
    clearTimeout(e.timer);
    e.timer = null;
    e.pending = true;
    this.queue.push(e);
    this.next();
  }

  async next() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const e = this.queue.shift();
      const { key, reset, stale } = e;
      const t = this.now();
      Object.assign(e, { stale: false, reset: false, again: false, seen: null });
      let r;
      try { r = await this.run(e.abs, e.exclude); } catch (err) {
        if (this.disposed) return;
        console.error('Clips:', err);
        r = { mtime: null, partial: true };
        e.blocked = !!(err && err.blocked);
      }
      if (this.disposed) return;
      e.pending = false;
      if (e.key !== key) { this.enqueue(e); continue; } // files.exclude changed meanwhile
      e.at = this.now();
      e.cost = Math.min(e.at - t, HUNG_MS); // the computer may have slept meanwhile
      if (!stale) this.restUntil = Math.max(this.restUntil, e.at) + COST * e.cost;
      // Out of time: keep an earlier date that is newer, unless what gave it may be gone.
      e.value = r.partial && !reset ? later(e.value, r.mtime) : r.mtime;
      e.value = later(e.value, e.seen); // written while looking
      if ((e.value === null ? e.own : e.value) !== e.shown) this.dirty = true;
      if (e.again) { e.blocked = false; this.enqueue(e); } else if (e.stale) this.look(e); // changed while looking
      if (this.dirty && this.queue.length && !this.timer) this.timer = setTimeout(() => this.flush(), REDRAW_MS);
    }
    this.busy = false;
    this.flush();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty) return;
    this.dirty = false;
    this.changed();
  }

  // The known folders p is in, leaving out those where it would not be counted
  *holding(p) {
    const names = [path.basename(p)];
    for (let d = path.dirname(p); ; d = path.dirname(d)) {
      const e = this.entries.get(norm(d));
      if (e && !names.some(e.skip)) yield e;
      if (path.dirname(d) === d) return;
      names.push(path.basename(d));
    }
  }

  // A file was written: its folders are at least this new, without looking again.
  touch(file, mtime) {
    for (const e of this.holding(file)) {
      e.value = later(e.value, mtime);
      e.seen = later(e.seen, mtime);
    }
  }

  // A folder appeared, or was replaced, with files of unknown dates in it.
  added(p) {
    for (const e of this.holding(p)) e.stale = true;
    this.replaced(p);
  }

  // Dates known for p itself and below belong to what was there before.
  replaced(p) {
    const at = norm(p);
    const below = at.endsWith(path.sep) ? at : at + path.sep;
    for (const [k, e] of this.entries) if (k === at || k.startsWith(below)) Object.assign(e, { value: null, stale: true, reset: true, seen: null });
  }

  // Something was removed: only looking again can tell, and what was known may be gone.
  removed(p) {
    for (const e of this.holding(p)) Object.assign(e, { stale: true, reset: true, seen: null });
    this.replaced(p);
  }

  // Anything may have changed: look again, but slow folders not more often than usual.
  recheck() { for (const e of this.entries.values()) e.stale = true; }

  // Called now and then with the folders on show, to find changes nobody told us about: files in
  // folders made several levels at once (VS Code misses the inner ones), network drives, watcher
  // limits, files.watcherExclude. Oldest answers first; those known to be out of
  // date go ahead of ones up to a minute older, so nothing waits for ever.
  poll(dirs) {
    if (this.busy || this.disposed) return;
    const now = this.now();
    const turn = (e) => e.at - (e.stale ? 60000 : 0);
    const due = dirs.map((d) => this.entries.get(norm(d)))
      .filter((e) => e && !e.pending && !e.blocked && (e.stale || now >= this.restUntil) && now >= e.at + (e.stale ? COST * e.cost : Math.max(IDLE_MS, IDLE_COST * e.cost)))
      .sort((a, b) => (turn(a) < turn(b) ? -1 : turn(a) > turn(b) ? 1 : 0));
    let spent = 0;
    for (const e of new Set(due)) {
      if (spent && spent + COST * e.cost > POLL_MS) break;
      spent += COST * e.cost;
      this.enqueue(e);
    }
  }

  // Too many changes to take in one by one: look through the folders p is in, and no others.
  flood(p, gone) { for (const e of this.holding(p)) Object.assign(e, { stale: true, reset: e.reset || gone }); }

  // The date known for a folder, or undefined.
  peek(abs) { const e = this.entries.get(norm(abs)); return e && e.value !== null ? e.value : undefined; }

  // Would a change to p count for any folder asked about?
  counts(p) { return !this.holding(p).next().done; }

  // Look at everything again the next time it is asked for.
  expire() {
    this.restUntil = -Infinity;
    for (const e of this.entries.values()) {
      clearTimeout(e.timer);
      Object.assign(e, { stale: true, reset: true, again: true, blocked: false, at: -Infinity, timer: null });
    }
  }

  // Forget the folders still waiting.
  cancel() {
    for (const e of this.queue.splice(0)) Object.assign(e, { pending: false, stale: true });
    for (const e of this.entries.values()) { clearTimeout(e.timer); e.timer = null; }
  }

  dispose() {
    this.disposed = true;
    this.cancel();
    clearTimeout(this.timer);
  }
}

// Windows ignores case in paths.
const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const later = (a, b) => (a === null || a === undefined ? (b === undefined ? null : b) : b === null || b === undefined ? a : Math.max(a, b));

// Runs scan in one worker thread, started when first needed.
class Scanner {
  constructor(hung = HUNG_MS, file = 'newest-worker.js') { this.hung = hung; this.file = file; this.worker = null; this.jobs = new Map(); this.id = 0; }

  run(abs, exclude) {
    return new Promise((resolve, reject) => {
      if (!this.worker) this.start();
      const id = ++this.id;
      this.worker.postMessage({ id, abs, exclude }); // throws when exclude cannot be copied
      // A dead network mount can block a call for good. Leave that thread behind and go on with a
      // new one; blocked keeps the folder from being tried again until the user refreshes.
      const job = { resolve, reject };
      const after = (ms, fn) => { job.timer = setTimeout(fn, ms); if (job.timer.unref) job.timer.unref(); };
      // The second wait lets an answer in that was held up because this thread was busy itself.
      after(this.hung, () => after(GRACE_MS, () => {
        const w = this.worker;
        this.drop(Object.assign(new Error(`no answer from the disk: ${abs}`), { blocked: true }));
        if (w) w.terminate();
      }));
      this.jobs.set(id, job);
    });
  }

  start() {
    const { Worker } = require('worker_threads');
    const w = new Worker(path.resolve(__dirname, this.file));
    w.unref();
    w.on('message', ({ id, result }) => {
      const j = this.jobs.get(id);
      this.jobs.delete(id);
      if (j) { clearTimeout(j.timer); j.resolve(result); }
    });
    const gone = (err) => { if (this.worker === w) this.drop(err instanceof Error ? err : new Error('worker stopped')); };
    w.on('error', gone);
    w.on('exit', gone);
    this.worker = w;
  }

  drop(err) {
    this.worker = null;
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    for (const j of jobs) { clearTimeout(j.timer); j.reject(err); }
  }

  dispose() { if (this.worker) this.worker.terminate(); }
}

module.exports = { POLL_MS, norm, scan, isSkipped: (name) => SKIP.has(name), Newest, Scanner };
