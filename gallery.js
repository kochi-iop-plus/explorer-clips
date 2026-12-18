'use strict';
// The thumbnail grid: one webview panel per folder. Thumbnails are made on the machine the
// extension runs on (the remote one under Remote-SSH), so only small files cross the network.
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const T = require('./thumbs');
const { makeExcluder } = require('./store');

const { t } = vscode.l10n;
const MAX_IMAGES = 2000;
const CACHE_BYTES = 200 * 1024 * 1024;
const PIXEL_BUDGET = 60e6; // pixels being decoded at once, across all workers
const IDLE_MS = 30000;
const IMAGE_EDITOR = 'imagePreview.previewEditor'; // VS Code's built-in image view
const CTX_SHOWN = 'explorerClips.galleryImage'; // the active editor shows an image opened from a grid

// Runs makeThumb jobs on a few worker threads. Jobs asked for last run first, so the tiles
// on screen fill in before the ones scrolled past.
class Pool {
  constructor(size) {
    this.size = size;
    this.idle = [];
    this.busy = new Map(); // worker -> job
    this.queue = [];
    this.byKey = new Map(); // key -> job, queued or running
    this.pixels = 0;
    this.seq = 0;
    this.timer = undefined;
  }

  run(key, abs, outBase, info) {
    const old = this.byKey.get(key);
    if (old) { old.refs++; this.bump([key]); return old.promise; }
    const job = { key, abs, outBase, info, weight: info.width * info.height, id: ++this.seq, refs: 1 };
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    job.promise.catch(() => {}).finally(() => this.byKey.delete(key));
    this.byKey.set(key, job);
    this.queue.push(job);
    this.pump();
    return job.promise;
  }

  bump(keys) {
    const set = new Set(keys);
    const front = this.queue.filter((j) => set.has(j.key));
    if (!front.length) return;
    this.queue = [...this.queue.filter((j) => !set.has(j.key)), ...front];
  }

  // One waiter gives up (its panel closed); a queued job is dropped when nobody waits any more.
  cancel(keys) {
    const drop = new Set();
    for (const k of keys) {
      const j = this.byKey.get(k);
      if (j && --j.refs <= 0 && this.queue.includes(j)) drop.add(j);
    }
    for (const j of drop) j.reject(new Error('cancelled'));
    this.queue = this.queue.filter((j) => !drop.has(j));
  }

  pump() {
    clearTimeout(this.timer);
    while (this.queue.length) {
      // Newest first; skip jobs that would exceed the pixel budget while others decode.
      let i = this.queue.length - 1;
      while (i >= 0 && this.busy.size && this.pixels + this.queue[i].weight > PIXEL_BUDGET) i--;
      if (i < 0) break;
      const job = this.queue[i];
      const w = this.idle.pop() || (this.busy.size + this.idle.length < this.size ? this.spawn() : null);
      if (!w) break;
      this.queue.splice(i, 1);
      this.busy.set(w, job);
      this.pixels += job.weight;
      w.postMessage({ id: job.id, abs: job.abs, outBase: job.outBase, info: job.info });
    }
    if (!this.busy.size && this.idle.length) this.timer = setTimeout(() => this.close(), IDLE_MS);
  }

  spawn() {
    const w = new Worker(path.join(__dirname, 'worker.js'));
    w.on('message', (m) => {
      const job = this.busy.get(w);
      if (!job || job.id !== m.id) return;
      this.finish(w, job);
      this.idle.push(w);
      if (m.error) job.reject(new Error(m.error)); else job.resolve(m.file);
      this.pump();
    });
    const died = (e) => {
      const job = this.busy.get(w);
      this.idle = this.idle.filter((x) => x !== w);
      if (job) { this.finish(w, job); job.reject(e instanceof Error ? e : new Error(`worker exited (${e})`)); }
      this.pump();
    };
    w.on('error', died);
    w.on('exit', died);
    return w;
  }

  finish(w, job) { this.busy.delete(w); this.pixels -= job.weight; }

  close() {
    clearTimeout(this.timer);
    for (const w of this.idle) { w.removeAllListeners('exit'); w.terminate(); }
    this.idle = [];
  }

  dispose() {
    for (const j of this.queue) j.reject(new Error('cancelled'));
    this.queue = [];
    for (const [w, job] of this.busy) { w.removeAllListeners(); w.terminate(); job.reject(new Error('cancelled')); }
    this.busy.clear();
    this.pixels = 0;
    this.close();
  }
}

class Gallery {
  constructor(context) {
    this.context = context;
    this.cacheDir = path.join(context.globalStorageUri.fsPath, `thumbs-v${T.GEN}`);
    this.pool = new Pool(Math.max(1, Math.min(4, os.cpus().length - 1)));
    this.panels = new Map(); // folder -> GalleryPanel
    this.shown = new Map(); // fsPath of an image opened from a grid, while its tab is open -> { gp, id, replace }
    this.stepping = Promise.resolve();
    this.pending = 0;
    this.pruned = false;
    this.written = 0;
    this.pruning = undefined;
  }

  // Prunes again once a quarter of the limit has been written since the last time.
  wrote(file) {
    try { this.written += fs.statSync(file).size; } catch { return; }
    if (this.written > CACHE_BYTES / 4 && !this.pruning) {
      this.written = 0;
      this.pruning = this.prune().catch(() => {}).finally(() => { this.pruning = undefined; });
    }
  }

  open(folder) {
    const existing = this.panels.get(folder);
    if (existing) { existing.panel.reveal(); return existing; }
    fs.mkdirSync(this.cacheDir, { recursive: true });
    if (!this.pruned) { this.pruned = true; setTimeout(() => this.prune().catch(() => {}), 5000); }
    const p = new GalleryPanel(this, folder);
    this.panels.set(folder, p);
    p.panel.onDidDispose(() => {
      this.panels.delete(folder);
      for (const [k, v] of this.shown) if (v.gp === p) this.shown.delete(k);
      this.updateContext();
    });
    return p;
  }

  // The image in the active editor group, when VS Code's image view shows it.
  activeImage() {
    const g = vscode.window.tabGroups.activeTabGroup;
    const tab = g && g.activeTab;
    const input = tab && tab.input;
    if (!(input instanceof vscode.TabInputCustom) || input.viewType !== IMAGE_EDITOR || input.uri.scheme !== 'file') return null;
    return { fsPath: input.uri.fsPath, column: g.viewColumn };
  }

  // Forgets images whose tab closed, so opening the same file elsewhere later is not ours.
  onTabsChanged(e) {
    // Only the files of the closed tabs: when a preview tab is replaced, the closed event can come
    // before the new tab is listed, so recounting all open tabs would drop the new image too.
    if (e && e.closed && e.closed.length) {
      const open = new Set(vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((x) => x.input && x.input.uri && x.input.uri.fsPath).filter(Boolean));
      for (const x of e.closed) {
        const k = x.input && x.input.uri && x.input.uri.fsPath;
        if (k && !open.has(k)) this.shown.delete(k);
      }
    }
    this.updateContext();
  }

  // Sets the context key the Left/Right keybindings depend on.
  updateContext() {
    const a = this.activeImage();
    const on = !!(a && this.shown.has(a.fsPath));
    if (on !== this.ctx) { this.ctx = on; vscode.commands.executeCommand('setContext', CTX_SHOWN, on); }
  }

  // Left/Right in VS Code's image view: the previous or next image of the grid it was opened from.
  // One step at a time, each after the previous image has opened; held-down keys drop the excess.
  step(dir) {
    if (this.pending >= 2) return this.stepping;
    this.pending++;
    this.stepping = this.stepping.then(async () => {
      const a = this.activeImage();
      const e = a && this.shown.get(a.fsPath);
      if (e && !e.gp.disposed) await e.gp.step(e.id, dir, { viewColumn: a.column, preserveFocus: false, from: a.fsPath });
    }).catch(() => {}).finally(() => { this.pending--; });
    return this.stepping;
  }

  // Keeps the newest files, up to CACHE_BYTES, and removes older generations of the cache.
  async prune() {
    const parent = path.dirname(this.cacheDir);
    for (const d of await fs.promises.readdir(parent)) {
      if (/^thumbs-v\d+$/.test(d) && path.join(parent, d) !== this.cacheDir) await fs.promises.rm(path.join(parent, d), { recursive: true, force: true });
    }
    const files = [];
    for (const f of await fs.promises.readdir(this.cacheDir)) {
      const p = path.join(this.cacheDir, f);
      try { const s = await fs.promises.stat(p); files.push({ p, s }); } catch { /* gone */ }
    }
    files.sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
    const recent = Date.now() - 3600e3;
    let total = 0;
    for (const { p, s } of files) {
      total += s.size;
      const stale = p.endsWith('.tmp') ? s.mtimeMs < recent : total > CACHE_BYTES && s.mtimeMs < recent;
      if (stale) await fs.promises.rm(p, { force: true });
    }
  }

  dispose() {
    for (const p of [...this.panels.values()]) p.panel.dispose();
    this.pool.dispose();
  }
}

class GalleryPanel {
  constructor(gallery, folder) {
    this.gallery = gallery;
    this.folder = folder;
    this.recursive = false;
    this.items = new Map(); // id (relative path) -> { abs, size, mtimeMs }
    this.keys = []; // cache keys this panel waits for (may repeat)
    this.disposed = false;
    this.truncated = false;
    this.listing = 0;
    this.current = undefined; // id of the image last opened from this grid
    const media = vscode.Uri.joinPath(gallery.context.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('explorerClips.thumbnails', path.basename(folder) || folder, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [media, vscode.Uri.file(gallery.cacheDir), vscode.Uri.file(folder)],
    });
    this.panel.iconPath = new vscode.ThemeIcon('file-media');
    const w = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString('base64');
    const strings = {
      subfolders: t('Include subfolders'), refresh: t('Refresh'), size: t('Size'),
      empty: t('No images in this folder.'), loading: t('Reading the folder...'),
      truncated: t('Showing the first {0} images.', MAX_IMAGES), count: t('{0} images'),
      tooBig: t('Too large to preview here. Click to open.'),
    };
    w.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource}; style-src ${w.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${w.asWebviewUri(vscode.Uri.joinPath(media, 'gallery.css'))}">
</head><body>
<header><label><input type="checkbox" id="sub"> <span id="subLabel"></span></label>
<label class="size"><span id="sizeLabel"></span> <input type="range" id="size" min="96" max="320" step="8"></label>
<button id="refresh"></button><span id="status" aria-live="polite"></span></header>
<main id="grid" role="list"></main>
<script nonce="${nonce}" id="strings" type="application/json">${JSON.stringify(strings).replace(/</g, '\\u003c')}</script>
<script nonce="${nonce}" src="${w.asWebviewUri(vscode.Uri.joinPath(media, 'gallery.js'))}"></script>
</body></html>`;
    const subs = [
      w.onDidReceiveMessage((m) => this.onMessage(m).catch((e) => vscode.window.showErrorMessage(t('Clips: {0}', e.message)))),
      this.panel.onDidDispose(() => this.dispose()),
    ];
    this.disposables = subs;
    this.watch();
  }

  async onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') { await this.list(); if (this.current !== undefined) this.post({ type: 'current', id: this.current }); return; }
    if (m.type === 'refresh') return this.list();
    if (m.type === 'recursive') { this.recursive = !!m.value; this.watch(); return this.list(); }
    if (m.type === 'need' && Array.isArray(m.ids)) {
      const ids = [...new Set(m.ids)].filter((id) => typeof id === 'string' && this.items.has(id)); // at most MAX_IMAGES
      // Bump in reverse so the first id asked for ends up at the front of the queue.
      this.gallery.pool.bump(ids.map((id) => this.keyOf(id)).reverse());
      for (const id of ids.reverse()) this.thumb(id);
      return;
    }
    if (m.type === 'open' && typeof m.id === 'string') {
      if (!this.items.has(m.id)) return; // only files this panel listed can be opened
      return this.show(m.id, { viewColumn: this.besideColumn(), preview: !m.pin, preserveFocus: !m.pin });
    }
    if (m.type === 'step' && (m.dir === 1 || m.dir === -1) && this.current !== undefined) {
      const it = this.items.get(this.current);
      return this.step(this.current, m.dir, { viewColumn: this.besideColumn(), preserveFocus: true, from: it && it.abs });
    }
  }

  besideColumn() {
    const col = this.panel.viewColumn;
    return col && col < vscode.ViewColumn.Nine ? col + 1 : vscode.ViewColumn.Beside;
  }

  async show(id, { viewColumn, preview = true, preserveFocus, from }) {
    const it = this.items.get(id);
    if (!it) return;
    this.current = id;
    this.gallery.shown.set(it.abs, { gp: this, id, replace: preview });
    this.post({ type: 'current', id });
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(it.abs), { viewColumn, preview, preserveFocus });
    // With workbench.editor.enablePreview off, every open makes a lasting tab: close the one the step
    // came from, unless it was pinned on purpose (Ctrl/Cmd+click).
    const prev = from && from !== it.abs && this.gallery.shown.get(from);
    if (prev && prev.replace) {
      const g = vscode.window.tabGroups.all.find((x) => x.viewColumn === viewColumn);
      const tab = g && g.tabs.find((x) => x.input instanceof vscode.TabInputCustom && x.input.uri.fsPath === from);
      if (tab) await vscode.window.tabGroups.close(tab, true);
    }
    this.gallery.updateContext();
  }

  // The previous or next image in the grid's order; stops at either end.
  async step(id, dir, opts) {
    const ids = [...this.items.keys()];
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) {
      vscode.window.setStatusBarMessage(`$(file-media) ${dir > 0 ? t('Last image') : t('First image')}`, 2000);
      return;
    }
    await this.show(ids[j], opts);
  }

  keyOf(id) { const it = this.items.get(id); return it && T.cacheKey(it.abs, it.size, it.mtimeMs); }

  post(msg) { return this.disposed ? Promise.resolve(false) : this.panel.webview.postMessage(msg); } // the webview getter throws once disposed

  async thumb(id) {
    const it = this.items.get(id);
    if (!it) return;
    const w = this.panel.webview;
    const reply = (kind, file) => {
      if (this.disposed || this.items.get(id) !== it) return; // closed, or the file changed meanwhile
      let src;
      if (file) {
        src = w.asWebviewUri(vscode.Uri.file(file));
        if (file === it.abs) src = src.with({ query: `v=${it.mtimeMs}` }); // same URL after an overwrite would show the old image
      }
      this.post({ type: 'thumb', id, kind, src: src && src.toString() });
    };
    const key = T.cacheKey(it.abs, it.size, it.mtimeMs);
    const base = path.join(this.gallery.cacheDir, key);
    for (const ext of ['.jpg', '.png']) {
      if (!fs.existsSync(base + ext)) continue;
      const now = new Date();
      fs.promises.utimes(base + ext, now, now).catch(() => {}); // newest are kept when the cache is pruned
      return reply('thumb', base + ext);
    }
    if (this.disposed) return;
    let info = null;
    try { info = T.probe(await T.readHead(it.abs)); } catch { /* unreadable */ }
    if (this.disposed) return; // closed while reading the header: start no decode nobody waits for
    const how = T.plan(path.extname(it.abs), it.size, info);
    if (how !== 'thumb') return reply(how, how === 'original' ? it.abs : undefined);
    this.keys.push(key);
    try {
      const file = await this.gallery.pool.run(key, it.abs, base, info);
      this.gallery.wrote(file);
      reply('thumb', file);
    } catch (e) {
      if (e.message === 'cancelled') return;
      const ok = it.size <= T.MAX_ORIGINAL_BYTES;
      reply(ok ? 'original' : 'icon', ok ? it.abs : undefined);
    } finally { const k = this.keys.indexOf(key); if (k >= 0) this.keys.splice(k, 1); }
  }

  // Lists the images (files.exclude respected, symlinked folders not followed) and sends them.
  async list() {
    const run = ++this.listing;
    const excluded = makeExcluder(vscode.workspace.getConfiguration('files', vscode.Uri.file(this.folder)).get('exclude'));
    const found = [];
    let truncated = false;
    const walk = async (dir) => {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      const subdirs = [];
      for (const e of entries) {
        if (excluded(e.name)) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { subdirs.push(abs); continue; }
        if (!T.isImage(e.name)) continue;
        if (found.length >= MAX_IMAGES) { truncated = true; return; }
        let s;
        try { s = await fs.promises.stat(abs); } catch { continue; }
        if (s.isFile()) found.push({ abs, size: s.size, mtimeMs: s.mtimeMs });
      }
      if (this.recursive) for (const d of subdirs) { if (truncated) return; await walk(d); }
    };
    await walk(this.folder);
    if (run !== this.listing) return; // a newer listing started
    const old = this.items;
    this.items = new Map(found.map((f) => {
      const id = path.relative(this.folder, f.abs).split(path.sep).join('/');
      const o = old.get(id);
      return [id, o && o.abs === f.abs && o.size === f.size && o.mtimeMs === f.mtimeMs ? o : f];
    }));
    this.truncated = truncated;
    if (this.current !== undefined && !this.items.has(this.current)) this.current = undefined;
    for (const [k, v] of this.gallery.shown) if (v.gp === this && this.items.get(v.id)?.abs !== k) this.gallery.shown.delete(k);
    this.gallery.updateContext();
    this.post({
      type: 'list', recursive: this.recursive, truncated,
      current: this.current,
      items: [...this.items].map(([id, f]) => ({ id, name: path.basename(f.abs), dir: path.dirname(id) === '.' ? '' : path.dirname(id), size: f.size, v: `${f.size}-${f.mtimeMs}` })),
    });
  }

  watch() {
    if (this.watcher) this.watcher.dispose();
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(this.folder), this.recursive ? '**/*' : '*'));
    let timer;
    const fire = () => { clearTimeout(timer); timer = setTimeout(() => this.list(), 500); };
    w.onDidCreate(fire); w.onDidChange(fire); w.onDidDelete(fire);
    this.watcher = { dispose() { clearTimeout(timer); w.dispose(); } };
  }

  dispose() {
    this.disposed = true;
    this.gallery.pool.cancel(this.keys);
    this.keys = [];
    if (this.watcher) this.watcher.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

module.exports = { Gallery, Pool, CTX_SHOWN, IMAGE_EDITOR };
