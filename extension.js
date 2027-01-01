'use strict';
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { Store, makeExcluder } = require('./store');
const { Gallery } = require('./gallery');
const creator = require('./create');
const sorter = require('./sort');
const uploader = require('./upload');
const { Newest, Scanner, isSkipped, norm, POLL_MS } = require('./newest');

const { t } = vscode.l10n;
const VIEW = 'explorerClips';
const MIME = `application/vnd.code.tree.${VIEW.toLowerCase()}`;
const URI_LIST = 'text/uri-list';

const sortMode = () => sorter.mode(vscode.workspace.getConfiguration(VIEW).get('sort'));
const mtimeOf = async (p) => { try { return (await fs.promises.stat(p)).mtimeMs; } catch { return undefined; } };
const CHECK_MS = 1000; // changes reported by VS Code are taken in together, at most this often
const MANY = 500; // of these; for any more, look through the folders they are in
// What a redraw depends on: what the path is and, where it matters, its date.
const markOf = async (p, dated) => { try { const s = await fs.promises.stat(p); return `${s.isDirectory() ? 'dir' : 'file'}${dated ? s.mtimeMs : ''}`; } catch { return 'missing'; } };
const newestInside = () => vscode.workspace.getConfiguration(VIEW).get('sortFoldersByNewestFile') !== false;

// Tree ids: the clip, then one encoded name per level, so names containing '::' or '/' never collide.
// The machine's name comes first: VS Code matches dragged items across windows by id, and two
// windows on different servers can show the same paths.
const HOST = encodeURIComponent(require('os').hostname());
const rootId = (store, clip) => `${HOST}|${store.root}::${encodeURIComponent(clip)}`;

// Same directory entry (or a hard link of it), by the disk's own identity, not by spelling.
// bigint: on Windows the file ID is 64 bits and, as a Number, nearby files could compare equal.
const ident = (p, follow) => { try { const st = follow ? fs.statSync(p, { bigint: true }) : fs.lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; } catch { return null; } };
// Is dir the folder src, or inside it? Compared by identity along dir's real path, so it is
// exact whether or not the file system ignores case. A link is never a folder here.
const insideOf = (dir, src) => {
  const id = ident(src, false);
  let a;
  try { a = fs.realpathSync.native(dir); } catch { return false; }
  for (;; a = path.dirname(a)) {
    if (ident(a, false) === id) return true;
    if (path.dirname(a) === a) return false;
  }
};

const P = require('./paths');
// Opened workspace folders cannot be renamed or deleted from here, nor anything they depend on:
// a folder above them, or a symbolic link on the way to them. Compared ignoring case everywhere,
// because Linux can mount case-insensitive file systems too; erring here only refuses more.
const PG = P.make(true);
const protectedRoot = (p) => {
  const ent = PG.entry(p);
  return (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').some((f) => PG.dependsOn(f.uri.fsPath, [ent]));
};

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return null; } };

async function guard(fn) {
  try { return await fn(); } catch (e) { vscode.window.showErrorMessage(t('Clips: {0}', e.message)); }
}

// Dragged URIs may use the vscode-remote scheme; the extension runs on that same machine.
function toFsPath(text) {
  const u = vscode.Uri.parse(text);
  if (u.scheme === 'file') return u.fsPath;
  return u.scheme === 'vscode-remote' ? u.with({ scheme: 'file', authority: '' }).fsPath : null;
}

class ClipTree {
  constructor() {
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.emitter.event;
    this.watchers = new Map();
    this.storeWatchers = [];
    this.stores = [];
    this.lists = new Map(); // what is on show: '' or a folder's id -> its items in order, with their dates
    this.marks = new Map(); // key -> { abs, dated, mark } as of the last redraw, see tick
    this.collapsed = new Set(); // ids no longer watched because they were collapsed
    this.changes = new Map(); // path -> true when deleted, not yet taken in
    this.dropMimeTypes = [MIME, URI_LIST, 'files'];
    this.visible = () => true; // set in activate
    this.isRemote = () => !!vscode.env.remoteName; // replaced by the integration test
    this.foreignDragMs = 50; // see handleDrop
    this.dragMimeTypes = [MIME, URI_LIST];
    this.scanner = new Scanner();
    this.newest = new Newest((abs, exclude) => this.scanner.run(abs, exclude), () => { if (sorter.byDate(sortMode())) this.refresh(); });
    // A plain string pattern only listens to what VS Code already watches in the workspace folders;
    // it adds no watching of its own, however large they are.
    this.anyFile = vscode.workspace.createFileSystemWatcher('**/*');
    this.anyFile.onDidCreate((u) => this.noted(u, false));
    this.anyFile.onDidChange((u) => this.noted(u, false));
    this.anyFile.onDidDelete((u) => this.noted(u, true));
    this.loadFolders();
  }

  // Something changed anywhere in the workspace, perhaps deep inside a folder that is closed here.
  noted(uri, gone) {
    if (uri.scheme !== 'file' || !sorter.byDate(sortMode())) return;
    const p = uri.fsPath;
    if (this.changes.size >= MANY && !this.changes.has(p)) this.newest.flood(p, gone);
    else if ((this.newest.counts(p) || this.lists.get('')?.some((k) => !k.n.dir && norm(k.n.abs) === norm(p)))) this.changes.set(p, gone);
    if (this.changes.size) this.checkSoon();
  }

  checkSoon() {
    if (!this.checkTimer) this.checkTimer = setTimeout(() => { this.checkTimer = null; this.check().catch((e) => console.error('Clips:', e)); }, CHECK_MS);
  }

  // Take the changes in, and redraw only if they change the order.
  async check() {
    const changes = [...this.changes];
    this.changes.clear();
    if (changes.length) {
      const files = new Map();
      for (const l of this.lists.values()) for (const k of l) if (!k.n.dir) files.set(norm(k.n.abs), [...(files.get(norm(k.n.abs)) || []), k]);
      await Promise.all(changes.map(async ([p, gone]) => {
        if (gone) { this.newest.removed(p); return; }
        await this.touched(vscode.Uri.file(p));
        const mine = files.get(norm(p));
        if (mine) { const m = await mtimeOf(p); if (m !== undefined) for (const k of mine) k.mtime = m; }
      }));
    }
    if (this.disposed) return;
    if (this.reordered()) this.refresh();
    if (changes.length) this.poll();
  }

  // Would the lists on show come out in another order now? Remembers the new order, so that a list
  // which is no longer drawn cannot ask for a redraw again and again.
  reordered() {
    const m = sortMode();
    if (!sorter.byDate(m)) return false;
    let moved = false;
    for (const [id, list] of this.lists) {
      const now = list.map((k) => ({ ...k, mtime: this.lookedInto(k.n) ? this.newest.peek(k.n.abs) ?? k.mtime : k.mtime }));
      const next = id ? sorter.sortChildren(m, now) : sorter.sortRoots(m, now);
      if (next.some((k, i) => k.n !== list[i].n)) moved = true;
      this.lists.set(id, next);
    }
    return moved;
  }

  // The items on show, in order. A date may have become known while the list was being made.
  show(id, list) {
    this.lists.set(id, list);
    this.prune(id, list.map((k) => k.n.id));
    if (sorter.byDate(sortMode())) this.checkSoon();
    return list.map((k) => k.n);
  }

  // Forget what is no longer below id ('' for the whole view).
  prune(id, kids) {
    const kept = new Set(kids);
    const depth = id ? id.split('/').length : 0;
    const gone = (x) => (id ? x.startsWith(`${id}/`) && !kept.has(x.split('/').slice(0, depth + 1).join('/')) : !kids.some((k) => x === k || x.startsWith(`${k}/`)));
    for (const x of [...this.watchers.keys()]) if (gone(x)) this.forget(x);
    for (const x of [...this.collapsed]) if (gone(x)) this.collapsed.delete(x);
  }

  // Called every few seconds while the view is on show, for changes VS Code did not report.
  async tick() {
    if (this.ticking || this.disposed) return;
    this.ticking = true;
    try {
      let changed = false;
      // One at a time: a dead network drive then holds up one file system thread, not all of them.
      for (const [key, was] of [...this.marks]) {
        const mark = await markOf(was.abs, was.dated);
        if (this.marks.get(key) !== was || mark === was.mark) continue; // redrawn meanwhile, or the same
        // A clipped file was only written: its date may or may not change the order.
        const written = key.startsWith('root ') && mark.startsWith('file') && was.mark.startsWith('file');
        was.mark = mark;
        if (!written) { changed = true; continue; }
        for (const k of this.lists.get('') || []) if (k.n.abs === was.abs) k.mtime = Number(mark.slice(4));
      }
      // Folders inside clips that are placed by their own date have no mark and no watcher.
      if (sorter.byDate(sortMode())) for (const k of [...this.lists.values()].flat()) {
        if (!k.n.dir || k.n.root || this.lookedInto(k.n)) continue;
        const m = await mtimeOf(k.n.abs);
        if (m !== undefined) k.mtime = m;
      }
      if (this.disposed) return;
      if (this.reordered() || changed) this.refresh(); // reordered first: it keeps the new order
      this.poll();
    } finally { this.ticking = false; }
  }

  poll() {
    if (!this.visible() || !sorter.byDate(sortMode())) return;
    this.newest.poll([...this.lists.values()].flat().filter((k) => this.lookedInto(k.n)).map((k) => k.n.abs));
  }

  // Is this folder placed by the files inside it? Some names are not worth looking through.
  lookedInto(n) { return n.dir && newestInside() && (n.root || !isSkipped(path.basename(n.abs))); }

  // For sorting by date: a file's own date, a folder's newest file. The latter is looked up in the
  // background; until it is known the folder's own date is used, and the tree is redrawn after.
  async dateOf(n) {
    const own = await mtimeOf(n.abs);
    if (own === undefined || !this.lookedInto(n)) return own;
    return this.newest.get(n.abs, own, vscode.workspace.getConfiguration('files', vscode.Uri.file(n.abs)).get('exclude'));
  }

  // A file was written or created: count it without looking through its folders again. A folder
  // must be looked at; one deleted and made again quickly is reported as changed.
  async touched(uri) {
    if (uri.scheme !== 'file' || !sorter.byDate(sortMode())) return;
    try { const s = await fs.promises.stat(uri.fsPath); if (s.isFile()) this.newest.touch(uri.fsPath, s.mtimeMs); else if (s.isDirectory()) this.newest.added(uri.fsPath); } catch { /* gone again */ }
  }

  // One clips.json per workspace folder
  loadFolders() {
    for (const w of this.storeWatchers) w.dispose();
    const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file');
    this.stores = folders.map((f) => Object.assign(new Store(f.uri.fsPath), { label: f.name }));
    this.storeWatchers = folders.map((f) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(f, '.vscode/clips.json'));
      for (const ev of ['onDidCreate', 'onDidChange', 'onDidDelete']) w[ev](() => this.refresh());
      return w;
    });
    this.refresh();
  }

  refresh() { this.emitter.fire(undefined); }

  // After files were changed from here: dates looked up before may be out of date.
  filesChanged() { this.newest.recheck(); this.refresh(); }

  // The innermost workspace folder containing the path, otherwise the first folder
  storeFor(abs) {
    const inside = this.stores.filter((s) => s.relative(abs) !== null).sort((a, b) => b.root.length - a.root.length);
    return inside[0] || this.stores[0];
  }

  add(files, target) {
    if (!this.stores.length) throw new Error(t('Open a folder first.'));
    let n = 0;
    for (const s of this.stores) {
      const mine = files.filter((f) => this.storeFor(f) === s);
      if (mine.length) n += s.add(mine, target && target.store === s ? target.clip : undefined);
    }
    return n;
  }

  setCurrent(node) {
    for (const s of this.stores) {
      if (node && s === node.store) s.setCurrent(node.clip);
      else if (s.read().current) s.setCurrent(null);
    }
  }

  async roots() {
    const all = this.stores.flatMap((store) => {
      let d;
      try { d = store.read(); } catch (e) {
        vscode.window.showErrorMessage(t('Clips: {0}', e.message));
        return [];
      }
      return d.clips.map((c) => {
        const abs = store.toAbs(c.path);
        const dir = isDir(abs);
        return { id: rootId(store, c.path), store, clip: c.path, root: true, abs, dir: dir === true, missing: dir === null, name: c.name, current: c.path === d.current };
      });
    });
    const m = sortMode();
    const marks = await Promise.all(all.map(async (n) => {
      const dated = sorter.byDate(m) && !this.lookedInto(n);
      return [`root ${n.id}`, { abs: n.abs, dated, mark: await markOf(n.abs, dated) }];
    }));
    for (const k of [...this.marks.keys()]) if (k.startsWith('root ')) this.marks.delete(k);
    for (const [k, v] of marks) this.marks.set(k, v);
    const dates = sorter.byDate(m) ? await Promise.all(all.map((n) => this.dateOf(n))) : [];
    const keyed = all.map((n, i) => ({ n, label: n.name || path.basename(n.abs), mtime: dates[i], dir: n.dir, current: n.current }));
    return this.show('', sorter.sortRoots(m, keyed));
  }

  async getChildren(node) {
    if (!node) return this.roots();
    this.watch(node);
    const uri = vscode.Uri.file(node.abs);
    const mark = { abs: node.abs, dated: true, mark: await markOf(node.abs, true) };
    if (this.watchers.has(node.id)) this.marks.set(`open ${node.id}`, mark);
    const excluded = makeExcluder(vscode.workspace.getConfiguration('files', uri).get('exclude'));
    const entries = (await vscode.workspace.fs.readDirectory(uri)).filter(([n]) => !excluded(n));
    const nodes = entries.map(([n, type]) => ({ id: `${node.id}/${encodeURIComponent(n)}`, store: node.store, clip: node.clip, abs: path.join(node.abs, n), dir: (type & vscode.FileType.Directory) !== 0 }));
    const m = sortMode();
    const dates = sorter.byDate(m) ? await Promise.all(nodes.map((n) => this.dateOf(n))) : [];
    const keyed = nodes.map((n, i) => ({ n, label: path.basename(n.abs), mtime: dates[i], dir: n.dir }));
    const sorted = sorter.sortChildren(m, keyed);
    return this.watchers.has(node.id) ? this.show(node.id, sorted) : sorted.map((k) => k.n); // collapsed meanwhile
  }

  // Needed by TreeView.reveal. Ids follow getChildren: the root's id, then '/name' per level.
  getParent(n) {
    if (n.root) return undefined;
    const rootAbs = n.store.toAbs(n.clip);
    const up = path.dirname(n.abs);
    if (up !== rootAbs) return this.nodeAt(n.store, n.clip, up);
    return this.roots().then((rs) => rs.find((r) => r.store === n.store && r.clip === n.clip));
  }

  // The tree node for a path inside a clipped folder, or null when it is outside.
  nodeAt(store, clip, abs) {
    const rootAbs = store.toAbs(clip);
    const rel = path.relative(rootAbs, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const id = [rootId(store, clip), ...rel.split(path.sep).map(encodeURIComponent)].join('/');
    return { id, store, clip, abs, dir: isDir(abs) === true };
  }

  getTreeItem(n) {
    const uri = vscode.Uri.file(n.abs);
    const item = new vscode.TreeItem(uri, n.dir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = n.id;
    item.label = n.name || path.basename(n.abs);
    item.iconPath = n.missing ? new vscode.ThemeIcon('warning')
      : n.current ? new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'))
        : n.dir ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
    item.tooltip = n.missing ? t('Not found: {0}', n.abs) : n.abs;
    const kind = n.missing ? 'missing' : n.dir ? 'dir' : 'file';
    item.contextValue = `${n.root ? 'clip' : 'child'}:${kind}${n.current ? ':current' : ''}`;
    if (n.root) {
      const parent = path.dirname(n.clip);
      const where = n.name ? n.clip : parent === '.' ? '' : parent;
      item.description = [n.missing && t('not found'), n.current && t('current'), where, this.stores.length > 1 && n.store.label].filter(Boolean).join(' · ');
    }
    if (kind === 'file') item.command = { command: 'vscode.open', title: t('Open'), arguments: [uri] };
    return item;
  }

  // Watches only the expanded levels, non-recursively, so large repositories stay cheap.
  watch(node) {
    // Kept over redraws: a watcher made anew can miss what happens until it is running. A redraw
    // still waiting is dropped, since the folder is read after this.
    const id = ident(node.abs, true);
    const old = this.watchers.get(node.id);
    this.collapsed.delete(node.id);
    if (old && id !== null && old.ident === id) { old.node = node; old.settle(); return; }
    this.forget(node.id);
    // Changes to a file only matter when sorting by date; checked when the event comes.
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(node.abs), '*'));
    let timer = null;
    // At most once per 300 ms, and never postponed by a steady stream of events.
    // By date, a change here also moves this folder among its siblings, so redraw everything.
    const fire = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; this.emitter.fire(sorter.byDate(sortMode()) ? undefined : entry.node); }, 300);
    };
    w.onDidCreate((u) => { this.touched(u); fire(); });
    w.onDidDelete((u) => { this.newest.removed(u.fsPath); fire(); });
    w.onDidChange((u) => { if (sorter.byDate(sortMode())) { this.touched(u); fire(); } });
    const entry = { node, ident: id, settle() { clearTimeout(timer); timer = null; }, dispose() { clearTimeout(timer); w.dispose(); } }; // node: the one last drawn
    this.watchers.set(node.id, entry);
  }

  forget(id) {
    const w = this.watchers.get(id);
    if (w) { w.dispose(); this.watchers.delete(id); }
    this.lists.delete(id);
    this.marks.delete(`open ${id}`);
  }

  // Collapsed: nothing in it is on show any more, including folders left expanded inside it.
  unwatch(node) {
    for (const x of [...this.watchers.keys()]) if (x === node.id || x.startsWith(`${node.id}/`)) this.forget(x);
    this.collapsed.add(node.id);
  }

  // VS Code shows a folder expanded again as it was, without asking for its contents.
  expanded(node) { if (this.collapsed.delete(node.id)) this.emitter.fire(node); }

  dispose() {
    this.disposed = true;
    clearTimeout(this.checkTimer);
    this.anyFile.dispose();
    for (const w of [...this.watchers.values(), ...this.storeWatchers]) w.dispose();
    this.watchers.clear();
    this.newest.dispose();
    this.scanner.dispose();
    this.emitter.dispose();
  }

  // Clips themselves (top level) are reordered by dragging; items shown inside clipped folders
  // are moved into the folder they are dropped on.
  handleDrag(nodes, data) {
    this.dragStartedAt = Date.now();
    const own = nodes.filter((n) => !n.missing || n.root).map((n) => (n.root ? { root: n.store.root, clip: n.clip } : { child: true, abs: n.abs }));
    if (own.length) data.set(MIME, new vscode.DataTransferItem(JSON.stringify(own)));
    data.set(URI_LIST, new vscode.DataTransferItem(nodes.map((n) => vscode.Uri.file(n.abs).toString()).join('\r\n')));
  }

  async handleDrop(target, data) {
    await guard(async () => {
      const own = data.get(MIME);
      const list = data.get(URI_LIST);
      const dragged = own && parseClips(await own.asString());
      const kids = dragged ? dragged.filter((c) => c.child && typeof c.abs === 'string') : [];
      const clips = dragged ? dragged.filter((c) => !c.child) : [];
      if (kids.length && clips.length) {
        vscode.window.showInformationMessage(t('Clips: clips are reordered and items inside folders are moved; drag them separately.'));
        return;
      }
      // A drop from another window: VS Code then calls handleDrag again here, right before the
      // drop, with whatever items of this tree have the same ids, which may be other files (another
      // server) or only some of them. A hand-made drag never ends that fast, so such drops never move.
      const fromElsewhere = kids.length && !(Date.now() - (this.dragStartedAt || 0) >= this.foreignDragMs);
      this.dragStartedAt = 0;
      if (fromElsewhere) {
        vscode.window.showInformationMessage(t('Clips: items dragged from another window are not moved. Use Cut and Paste within one window.'));
        return;
      }
      if (kids.length) {
        // Onto empty space: added as clips, as before. Onto an item: moved into its folder.
        if (!target) this.add(kids.map((c) => c.abs));
        else if (this.moveDrop) await this.moveDrop(kids.map((c) => c.abs), target);
      } else if (clips.length) {
        // The saved order is not what a sorted view shows, so a drop there would land somewhere
        // unexpected. Leave the order alone and offer to switch.
        if (sortMode() !== 'clip') {
          const sw = t('Sort by Clip Order');
          const r = await vscode.window.showInformationMessage(t('Clips: switch to clip order to reorder by dragging.'), sw);
          if (r === sw) await setSort('clip');
          return;
        }
        // Reordering works within one workspace folder; each folder keeps its own list.
        for (const s of this.stores) {
          const mine = clips.filter((c) => c.root === s.root).map((c) => c.clip);
          if (mine.length && (!target || target.store === s)) s.move(mine, target && target.clip);
        }
      } else {
        // In a remote window, file: URIs are on the local computer: those are uploads, not clips.
        const lines = list ? (await list.asString()).split(/\r?\n/).filter((l) => l && !l.startsWith('#')) : [];
        const remote = this.isRemote();
        const local = remote ? lines.filter((l) => vscode.Uri.parse(l).scheme === 'file') : [];
        const files = [];
        data.forEach((item) => { const f = item.asFile(); if (f && !files.some((x) => x.uri && f.uri && x.uri.toString() === f.uri.toString())) files.push(f); });
        if (remote && (files.length || local.length)) await this.upload(target, files, local.length);
        else {
          const paths = lines.map(toFsPath).filter(Boolean);
          if (paths.length) this.add(paths, target);
        }
      }
      this.filesChanged();
    });
  }
}

// Files dropped from the local computer into a remote window: copied into the folder dropped on.
// listed: how many local file: URIs were dropped; those without readable contents are folders and the like.
ClipTree.prototype.upload = async function (target, files, listed) {
  if (!target) { vscode.window.showInformationMessage(t('Clips: drop the files onto a folder to upload them.')); return; }
  if (target.missing) throw new Error(t('Not found: {0}', target.abs));
  const dir = target.dir ? target.abs : path.dirname(target.abs);
  uploader.cleanStale(dir);
  let done = 0, skipped = 0, failed = 0, unread = Math.max(0, listed - files.length), firstError = '', all = null;
  const OVER = t('Overwrite'), BOTH = t('Keep Both'), SKIP = t('Skip');
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Uploading to {0}', dir), cancellable: true }, async (progress, token) => {
    for (const [i, f] of files.entries()) {
      if (token.isCancellationRequested) break;
      const name = uploader.safeName(f.name);
      if (!name) { skipped++; continue; }
      progress.report({ message: `${name} (${i + 1}/${files.length})`, increment: 100 / files.length });
      // Read first: a dropped folder also comes as a file item, and only reading it fails.
      // The whole file is held in memory; the API offers no stream.
      let bytes;
      try { bytes = await f.data(); } catch { unread++; continue; }
      if (token.isCancellationRequested) break;
      let dest = path.join(dir, name);
      let overwrite = false;
      if (uploader.taken(dest)) {
        if (isDir(dest)) { skipped++; continue; } // never replace a folder with a file
        let a = all;
        if (!a) {
          const ALL = t('Apply to All');
          const pick = await vscode.window.showWarningMessage(t('"{0}" already exists in {1}.', name, dir), { modal: true }, OVER, BOTH, SKIP, ...(files.length - i > 1 ? [ALL] : []));
          if (!pick) break; // Cancel stops the upload
          if (pick === ALL) {
            const how = await vscode.window.showQuickPick([OVER, BOTH, SKIP], { title: t('For every name that already exists') });
            if (!how) break;
            all = a = how;
          } else a = pick;
        }
        if (a === SKIP) { skipped++; continue; }
        if (a === BOTH) dest = path.join(dir, uploader.freeName(dir, name));
        else overwrite = true;
      }
      try {
        await uploader.write(dest, bytes, overwrite);
        done++;
      } catch (e) { failed++; firstError = firstError || `${name}: ${e.message}`; }
    }
  });
  const parts = [t('Uploaded {0} file(s) to {1}', done, path.basename(dir) || dir)];
  if (skipped) parts.push(t('{0} skipped', skipped));
  vscode.window.setStatusBarMessage(`$(cloud-upload) ${parts.join(' · ')}`, 5000);
  if (failed) vscode.window.showErrorMessage(t('Clips: {0} file(s) could not be uploaded. {1}', failed, firstError));
  if (unread) vscode.window.showInformationMessage(t('Clips: {0} item(s) could not be read, such as folders. Drop folders onto the Explorer tree instead.', unread));
};

// Writes where the effective value comes from, so a workspace setting is not left shadowing it.
async function writeSetting(key, value) {
  const cfg = vscode.workspace.getConfiguration(VIEW);
  const i = cfg.inspect(key) || {};
  const target = i.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
    : i.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await cfg.update(key, value, target);
}
const setSort = (m) => writeSetting('sort', m);

function sortLabels() {
  return {
    clip: [t('Clip order'), ''],
    nameAsc: [t('Name (A to Z)'), t('A to Z')],
    nameDesc: [t('Name (Z to A)'), t('Z to A')],
    dateAsc: [t('Date modified (oldest first)'), t('Oldest first')],
    dateDesc: [t('Date modified (newest first)'), t('Newest first')],
  };
}

function parseClips(text) {
  try { const v = JSON.parse(text); return Array.isArray(v) && v.length ? v : null; } catch { return null; }
}

function activate(context) {
  const tree = new ClipTree();
  const view = vscode.window.createTreeView(VIEW, { treeDataProvider: tree, dragAndDropController: tree, canSelectMany: true, showCollapseAll: true });
  tree.visible = () => view.visible;
  view.onDidCollapseElement((e) => tree.unwatch(e.element));
  view.onDidExpandElement((e) => tree.expanded(e.element));
  const tick = () => { if (view.visible) tree.tick().catch((e) => console.error('Clips:', e)); };
  const ticker = setInterval(tick, POLL_MS);
  context.subscriptions.push({ dispose() { clearInterval(ticker); } }, view.onDidChangeVisibility(tick));
  context.subscriptions.push(tree, view, vscode.workspace.onDidChangeWorkspaceFolders(() => tree.loadFolders()));
  const showSort = () => { view.description = sortLabels()[sortMode()][1] || undefined; };
  showSort();
  const onSaved = async (d) => { if (sorter.byDate(sortMode())) { await tree.touched(d.uri); tree.refresh(); } };
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(onSaved), vscode.workspace.onDidSaveNotebookDocument(onSaved));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration(`${VIEW}.sort`) || e.affectsConfiguration(`${VIEW}.sortFoldersByNewestFile`)) {
      // Writes are not followed while the dates are not in use, so look again when they are.
      if (sorter.byDate(sortMode()) && newestInside()) tree.newest.expire(); else tree.newest.cancel();
      showSort();
      tree.refresh();
    }
  }));

  const reg = (name, fn) => context.subscriptions.push(vscode.commands.registerCommand(`${VIEW}.${name}`, (...a) => guard(() => fn(...a))));
  const edit = (name, fn) => reg(name, async (...a) => { await fn(...a); tree.refresh(); });
  // The whole selection when the clicked item is part of it, otherwise just that item
  const targets = (node, nodes) => (nodes && nodes.includes(node) ? nodes : [node]).filter(Boolean);

  edit('add', (first, all) => {
    let items = Array.isArray(all) && all.length ? all : [first];
    if (!first) {
      const ed = vscode.window.activeTextEditor;
      items = ed && ed.document.uri.scheme === 'file' ? [ed.document.uri] : [];
    }
    const files = items.map((x) => x && (x.abs || x.fsPath)).filter(Boolean);
    if (!files.length) { vscode.window.showInformationMessage(t('Clips: nothing to add.')); return; }
    vscode.window.setStatusBarMessage(`$(pinned) ${tree.add(files) ? t('Added to Clips') : t('Already in Clips')}`, 3000);
  });
  edit('addPick', async () => {
    const first = tree.stores[0];
    const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: true, defaultUri: first && vscode.Uri.file(first.root), openLabel: t('Add to Clips') });
    if (r) tree.add(r.map((u) => u.fsPath));
  });
  edit('setCurrent', (n) => tree.setCurrent(n));
  edit('clearCurrent', () => tree.setCurrent(null));
  edit('remove', (n, ns) => {
    const sel = targets(n, ns).filter((x) => x.root);
    for (const s of tree.stores) {
      const mine = sel.filter((x) => x.store === s).map((x) => x.clip);
      if (mine.length) s.remove(mine);
    }
  });
  edit('rename', async (n) => {
    const base = path.basename(n.abs);
    const v = await vscode.window.showInputBox({ title: t('Change Display Name'), prompt: t('The file or folder itself is not renamed. Leave empty to restore the original name.'), value: n.name || base });
    if (v === undefined) return;
    n.store.rename(n.clip, v.trim() === base ? '' : v.trim());
  });
  reg('reveal', (n) => {
    const uri = vscode.Uri.file(n.abs);
    if (!vscode.workspace.getWorkspaceFolder(uri)) { vscode.window.showInformationMessage(t('Clips: this item is outside the opened folders, so it cannot be shown in the tree.')); return; }
    return vscode.commands.executeCommand('revealInExplorer', uri);
  });
  // The built-in download takes no arguments and acts on the Explorer selection, or on
  // every root when nothing is selected. Select the item first, and refuse items the
  // Explorer tree cannot select so that nothing else is downloaded by mistake.
  reg('download', async (n) => {
    const uri = vscode.Uri.file(n.abs);
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) { vscode.window.showInformationMessage(t('Clips: this item is outside the opened folders, so it cannot be downloaded from here.')); return; }
    if (isDir(n.abs) === null) throw new Error(t('Not found: {0}', n.abs));
    const excluded = makeExcluder(vscode.workspace.getConfiguration('files', uri).get('exclude'));
    if (path.relative(folder.uri.fsPath, n.abs).split(path.sep).some(excluded)) {
      vscode.window.showInformationMessage(t('Clips: this item is hidden by files.exclude, so it cannot be downloaded from here.'));
      return;
    }
    await vscode.commands.executeCommand('revealInExplorer', uri);
    await vscode.commands.executeCommand('explorer.download');
  });
  const gallery = new Gallery(context);
  context.subscriptions.push(gallery,
    vscode.window.tabGroups.onDidChangeTabs((ev) => gallery.onTabsChanged(ev)),
    vscode.window.tabGroups.onDidChangeTabGroups(() => gallery.updateContext()));
  reg('nextImage', () => gallery.step(1));
  reg('previousImage', () => gallery.step(-1));
  // From a Clips item (has .abs), the Explorer (a Uri), or the Command Palette (asks for a folder)
  reg('thumbnails', async (n) => {
    let folder = n && (n.abs || (n instanceof vscode.Uri && toFsPath(n.toString())));
    if (!folder) {
      const first = tree.stores[0];
      const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: first && vscode.Uri.file(first.root), openLabel: t('Show Thumbnails') });
      if (!r) return;
      folder = r[0].fsPath;
    }
    if (isDir(folder) !== true) throw new Error(t('Not found: {0}', folder));
    gallery.open(folder);
  });
  // From a Clips item: inside a folder, or next to a file.
  const newItem = (kindAsked) => async (n) => {
    let kind = kindAsked;
    const dir = n.dir ? n.abs : path.dirname(n.abs);
    const why = (r) => r.error === 'empty' ? t('Enter a name.')
      : r.error === 'invalid' ? t('"{0}" cannot be used as a name.', r.name)
        : r.error === 'exists' ? t('"{0}" already exists here.', r.name)
          : r.error === 'notDir' ? t('"{0}" is a file, not a folder.', r.name) : null;
    const v = await vscode.window.showInputBox({
      title: kindAsked === 'dir' ? t('New Folder') : t('New File'),
      prompt: t('Create in {0}. Use / to create subfolders too.', dir),
      validateInput: (s) => (s.trim() ? why(creator.check(dir, s)) : null),
    });
    if (v === undefined || !v.trim()) return; // Esc, or Enter on an empty box: nothing to do
    const r = creator.check(dir, v);
    if (r.error) throw new Error(why(r));
    if (r.folder) kind = 'dir'; // "notes/" asks for a folder, as in the Explorer
    creator.create(r.abs, kind);
    tree.filesChanged();
    if (kind === 'file') {
      await vscode.window.showTextDocument(vscode.Uri.file(r.abs), { preview: false });
      return;
    }
    // Outside the clipped folder, or hidden by files.exclude: it cannot be selected, so say so.
    const node = tree.nodeAt(n.store, n.clip, r.abs);
    const shown = node && await view.reveal(node, { select: true, focus: true, expand: true }).then(() => true, () => false);
    if (!shown) vscode.window.setStatusBarMessage(`$(new-folder) ${t('Created {0}', r.abs)}`, 4000);
  };
  reg('newFile', newItem('file'));
  reg('newFolder', newItem('dir'));
  // Clips and thumbnail grids at or under an entry that is about to be renamed or moved.
  // Worked out before the change, while the old paths still resolve; each clip keeps its own
  // spelling. newFor(anc) gives the new path of the entry as that clip writes it.
  const planFollow = (src, newFor) => {
    const ent = P.entry(src);
    const unread = [];
    const plans = [];
    for (const s of tree.stores) {
      let d;
      try { d = s.read(); } catch { unread.push(s.file); continue; }
      const pairs = d.clips.map((c) => {
        const a = s.toAbs(c.path);
        const anc = P.ancestorAt(a, ent);
        return anc && [c.path, s.toStored(path.join(newFor(anc), path.relative(anc, path.resolve(a))))];
      }).filter(Boolean);
      if (pairs.length) plans.push([s, pairs]);
    }
    const grids = [...gallery.panels].filter(([folder]) => P.ancestorAt(folder, ent)).map(([, gp]) => gp);
    return () => {
      for (const [s, pairs] of plans) s.repath(pairs);
      if (unread.length) vscode.window.showWarningMessage(t('Clips: {0} could not be read, so its clips were not updated to the new name.', unread.join(', ')));
      for (const gp of grids) gp.panel.dispose();
    };
  };

  // Held items (Copy/Cut) at or under an entry about to move follow it, so a later Paste finds
  // them. Worked out before the move; the returned function applies it afterwards.
  const planHeld = (src, dest) => {
    if (!held) return () => {};
    const ent = P.entry(src);
    const mapped = held.paths.map((p) => { const anc = P.ancestorAt(p, ent); return anc ? path.join(dest, path.relative(anc, path.resolve(p))) : p; });
    const was = held;
    return () => { if (held === was) holding({ ...was, paths: mapped }); };
  };

  // Renames the file or folder itself (Change Display Name only changes how a clip is shown).
  // Through a WorkspaceEdit, so open editors follow and other extensions can update references.
  reg('renameFile', async (n) => {
    if (!n) {
      // From F2: the focused item is not known to extensions, so ask for a single selection.
      if (view.selection.length > 1) { vscode.window.showInformationMessage(t('Clips: select one item to rename.')); return; }
      n = view.selection[0];
    }
    if (!n || n.missing) return;
    if (protectedRoot(n.abs)) throw new Error(t('{0} is an opened folder (or contains one) and cannot be renamed here.', n.abs));
    const base = path.basename(n.abs);
    const ext = n.dir ? '' : path.extname(base);
    const why = (r) => r.error === 'empty' ? t('Enter a name.')
      : r.error === 'invalid' ? t('"{0}" cannot be used as a name.', r.name)
        : r.error === 'exists' ? t('"{0}" already exists here.', r.name) : null;
    const v = await vscode.window.showInputBox({
      title: t('Rename'), prompt: t('New name for {0}', n.abs), value: base,
      valueSelection: [0, ext && ext !== base ? base.length - ext.length : base.length],
      validateInput: (s) => (s.trim() ? why(creator.checkRename(n.abs, s)) : null),
    });
    if (v === undefined || !v.trim()) return; // names are used as typed, spaces included
    const r = creator.checkRename(n.abs, v);
    if (r.same) return;
    if (r.error) throw new Error(why(r));
    const follow = planFollow(n.abs, (anc) => path.join(path.dirname(anc), path.basename(r.abs)));
    const followHeld = planHeld(n.abs, r.abs);
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(vscode.Uri.file(n.abs), vscode.Uri.file(r.abs), { overwrite: false });
    if (!await vscode.workspace.applyEdit(edit)) throw new Error(t('Could not rename {0}.', n.abs));
    follow();
    followHeld();
    tree.filesChanged();
    const moved = n.root ? null : tree.nodeAt(n.store, n.clip, r.abs);
    if (moved) await view.reveal(moved, { select: true, focus: true }).then(undefined, () => {});
  });
  // Copy, Cut and Paste of the files themselves, within this window. Moving goes through a
  // WorkspaceEdit like Rename, so open editors and clips follow.
  let held = null; // { paths, cut }
  const holding = (v) => { held = v; vscode.commands.executeCommand('setContext', 'explorerClips.canPaste', !!v); };
  // One per entry (the same place written two ways counts once); a folder covers its contents.
  const distinct = (abs) => {
    const byEnt = new Map();
    for (const a of abs) { const e = P.entry(a); if (!byEnt.has(e)) byEnt.set(e, a); }
    return [...byEnt].filter(([e]) => ![...byEnt.keys()].some((q) => q !== e && P.inside(e, q))).map(([, p]) => p);
  };
  const hold = (cut) => (n, ns) => {
    const sel = (n ? targets(n, ns) : [...view.selection]).filter((x) => x && !x.missing);
    const paths = distinct(sel.map((x) => x.abs));
    if (!paths.length) return;
    const guarded = cut && paths.find(protectedRoot);
    if (guarded) throw new Error(t('{0} is an opened folder (or contains one) and cannot be moved here.', guarded));
    holding({ paths, cut });
    const what = paths.length === 1 ? t('"{0}"', path.basename(paths[0])) : t('{0} items', paths.length);
    vscode.window.setStatusBarMessage(`$(${cut ? 'scissors' : 'copy'}) ${cut ? t('Cut {0}. Paste into a folder in Clips.', what) : t('Copied {0}. Paste into a folder in Clips.', what)}`, 6000);
  };
  reg('copyItems', hold(false));
  reg('cutItems', hold(true));
  reg('paste', async (n) => {
    if (!held) return;
    if (!n) {
      if (view.selection.length > 1) { vscode.window.showInformationMessage(t('Clips: select one folder to paste into.')); return; }
      n = view.selection[0];
    }
    if (!n || n.missing) { vscode.window.showInformationMessage(t('Clips: select a folder in Clips to paste into.')); return; }
    await transfer(n, held.paths, held.cut, true);
  });
  // Copies or moves paths into the folder of node n (or next to it when n is a file).
  // fromClipboard: what did not move stays held for another paste.
  const transfer = async (n, paths, cut, fromClipboard) => {
    const dir = n.dir ? n.abs : path.dirname(n.abs);
    const OVER = t('Overwrite'), BOTH = t('Keep Both'), SKIP = t('Skip'), ALL = t('Apply to All');
    let all = null, done = 0, skipped = 0;
    const failed = [];
    const gone = new Set(); // cut items that moved, or were already there: no longer held
    const written = new Set(); // what this paste has put down: never overwritten by a later item
    let last = null;
    // What is held: a target that is one of these is never overwritten (it is still to be carried).
    const heldIds = new Set(paths.map((p) => ident(p, false)).filter(Boolean));
    // Unsaved changes at a path (text or notebook), ignoring case: VS Code discards them when a
    // file is moved or copied onto it.
    const dirtyAt = (p) => {
      const e = PG.entry(p);
      return [...vscode.workspace.textDocuments, ...(vscode.workspace.notebookDocuments || [])]
        .some((d) => d.isDirty && d.uri.scheme === 'file' && PG.entry(d.uri.fsPath) === e);
    };
    for (const [i, src] of paths.entries()) {
      const name = path.basename(src);
      if (!uploader.taken(src)) { failed.push(`${name}: ${t('not found')}`); gone.add(src); continue; } // a broken link still counts
      if (insideOf(dir, src)) { failed.push(t('{0}: a folder cannot go inside itself', name)); continue; }
      if (cut && protectedRoot(src)) { failed.push(t('{0}: an opened folder cannot be moved', name)); continue; }
      let dest = path.join(dir, name);
      let overwrite = false;
      if (uploader.taken(dest) && ident(dest, false) === ident(src, false)) {
        if (cut) { skipped++; gone.add(src); continue; } // already there
        dest = path.join(dir, uploader.freeName(dir, name)); // a copy beside the original
      } else if (uploader.taken(dest)) {
        // Overwrite only plain files, and never: the very file the source leads to (a link to it),
        // something this paste just put there, something still to be carried, or a file with
        // unsaved changes.
        const files = isDir(src) === false && isDir(dest) === false;
        const sameFile = ident(src, true) !== null && ident(src, true) === ident(dest, true);
        const destId = ident(dest, false);
        const canOver = files && !sameFile && !written.has(destId) && !heldIds.has(destId) && !dirtyAt(dest);
        const choices = canOver ? [OVER, BOTH, SKIP] : [BOTH, SKIP];
        let a = all && choices.includes(all) ? all : null;
        if (!a) {
          const pick = await vscode.window.showWarningMessage(t('"{0}" already exists in {1}.', name, dir), { modal: true }, ...choices, ...(paths.length - i > 1 ? [ALL] : []));
          if (!pick) break; // Cancel stops here
          if (pick === ALL) {
            const how = await vscode.window.showQuickPick([OVER, BOTH, SKIP], { title: t('For every name that already exists') });
            if (!how) break;
            all = how;
            a = choices.includes(how) ? how : BOTH;
          } else a = pick;
        }
        if (a === SKIP) { skipped++; continue; }
        if (a === BOTH) dest = path.join(dir, uploader.freeName(dir, name));
        else overwrite = true;
      }
      try {
        // VS Code is never asked to overwrite (it deletes the target first); see uploader.replacing.
        const follow = cut ? planFollow(src, () => dest) : null;
        const followHeld = cut && !fromClipboard ? planHeld(src, dest) : () => {};
        const put = async () => {
          if (cut) {
            const edit = new vscode.WorkspaceEdit();
            edit.renameFile(vscode.Uri.file(src), vscode.Uri.file(dest), { overwrite: false });
            if (!await vscode.workspace.applyEdit(edit)) throw new Error(t('Could not move {0}.', src));
          } else {
            await vscode.workspace.fs.copy(vscode.Uri.file(src), vscode.Uri.file(dest), { overwrite: false });
          }
        };
        if (overwrite) await uploader.replacing(dest, put);
        else await put();
        followHeld();
        // The files are in place; updating the clips can only warn, never undo the move.
        if (follow) {
          try { follow(); } catch (e) { vscode.window.showWarningMessage(t('Clips: moved, but the clips could not be updated. {0}', e.message)); }
        }
        done++;
        last = dest;
        written.add(ident(dest, false));
        gone.add(src);
      } catch (e) { failed.push(`${name}: ${e.message}`); }
    }
    // Moved things are not moved again; what did not move (failed, skipped, cancelled) stays held.
    if (cut && fromClipboard) {
      const rest = paths.filter((p) => !gone.has(p));
      holding(rest.length ? { paths: rest, cut: true } : null);
    }
    tree.filesChanged();
    const parts = [cut ? t('Moved {0} item(s)', done) : t('Copied {0} item(s)', done)];
    if (skipped) parts.push(t('{0} skipped', skipped));
    vscode.window.setStatusBarMessage(`$(${cut ? 'scissors' : 'copy'}) ${parts.join(' · ')}`, 5000);
    if (failed.length) vscode.window.showErrorMessage(t('Clips: {0} item(s) could not be pasted. {1}', failed.length, failed[0]));
    const node = last && tree.nodeAt(n.store, n.clip, last); // null when outside the clipped folder
    if (node) await view.reveal(node, { select: true, focus: true }).then(undefined, () => {});
  };
  // Dragging items shown inside clipped folders onto a folder moves them there, after a
  // confirmation like the Explorer's (explorerClips.confirmDragAndDrop).
  tree.moveDrop = async (abs, n) => {
    if (n.missing) return;
    const all = distinct(abs.filter((a) => uploader.taken(a)));
    const dir = n.dir ? n.abs : path.dirname(n.abs);
    // Dropped where they already are, or a folder onto itself or its contents (often a small
    // slip of the mouse): nothing to do, as in the Explorer.
    const paths = all.filter((p) => P.entry(path.dirname(p)) !== P.entry(dir) && !insideOf(dir, p));
    if (!paths.length) return;
    const guarded = paths.find(protectedRoot);
    if (guarded) throw new Error(t('{0} is an opened folder (or contains one) and cannot be moved here.', guarded));
    const cfg = vscode.workspace.getConfiguration(VIEW);
    if (cfg.get('confirmDragAndDrop') !== false) {
      const what = paths.length === 1 ? t('"{0}"', path.basename(paths[0])) : t('{0} items', paths.length);
      const MOVE = t('Move'), NEVER = t('Move and Do Not Ask Again');
      const shown = (p) => { const r = tree.storeFor(p) && tree.storeFor(p).relative(p); return r && r !== '.' ? r : p; };
      const pick = await vscode.window.showWarningMessage(t('Move {0} into {1}?', what, path.basename(dir) || dir), { modal: true, detail: paths.slice(0, 10).map(shown).join('\n') + (paths.length > 10 ? '\n...' : '') + '\n\n→ ' + shown(dir) }, MOVE, NEVER);
      if (!pick) return;
      if (pick === NEVER) await writeSetting('confirmDragAndDrop', false);
    }
    await transfer(n, paths, true, false);
  };

  // Deletes the files themselves (not just the clip). To the trash locally; a remote machine has none.
  reg('delete', async (n, ns) => {
    const sel = (n ? targets(n, ns) : [...view.selection]).filter((x) => x && !x.missing);
    // Entries are compared with the folders above them resolved; a symbolic link itself is what gets deleted.
    // One per entry (the same place written two ways counts once), and a folder covers its contents.
    const byEnt = new Map();
    for (const x of sel) { const e = P.entry(x.abs); if (!byEnt.has(e)) byEnt.set(e, x.abs); }
    const paths = [...byEnt].filter(([e]) => ![...byEnt.keys()].some((q) => q !== e && P.inside(e, q))).map(([, p]) => p);
    if (!paths.length) return;
    const ents = paths.map(P.entry);
    const under = (p) => P.dependsOn(p, ents); // opening p passes through something deleted
    const guarded = paths.find(protectedRoot);
    if (guarded) throw new Error(t('{0} is an opened folder (or contains one) and cannot be deleted here.', guarded));

    const trash = !tree.isRemote() && vscode.workspace.getConfiguration('files').get('enableTrash') !== false;
    const dirtyText = vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file' && under(d.uri.fsPath));
    const dirtyBooks = (vscode.workspace.notebookDocuments || []).filter((d) => d.isDirty && d.uri.scheme === 'file' && under(d.uri.fsPath));
    const dirty = dirtyText.length + dirtyBooks.length;
    // Full paths (relative to the workspace when inside it), so same-named items can be told apart.
    const shown = (p) => { const r = tree.storeFor(p) && tree.storeFor(p).relative(p); return r && r !== '.' ? r : p; };
    const what = paths.length === 1 ? t('"{0}"', path.basename(paths[0])) : t('{0} items', paths.length);
    const msg = trash ? t('Move {0} to the trash?', what) : t('Permanently delete {0}?', what);
    const detail = [
      paths.slice(0, 10).map(shown).join('\n') + (paths.length > 10 ? '\n...' : ''),
      t('This deletes the files themselves, not just the clips.'),
      dirty && t('{0} file(s) have unsaved changes, which will be discarded.', dirty),
      !trash && t('This cannot be undone.'),
    ].filter(Boolean).join('\n\n');
    const go = trash ? t('Move to Trash') : t('Delete');
    if (await vscode.window.showWarningMessage(msg, { modal: true, detail }, go) !== go) return;
    // Worked out before deleting, while the paths still resolve.
    const doomed = tree.stores.map((s) => {
      let d;
      try { d = s.read(); } catch { return [s, []]; }
      return [s, d.clips.map((c) => c.path).filter((c) => under(s.toAbs(c)))];
    });
    const grids = [...gallery.panels].filter(([folder]) => under(folder));

    // Discard unsaved changes first; a later save would otherwise bring the files back.
    for (const d of dirtyText) {
      await vscode.window.showTextDocument(d, { preview: false });
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    for (const d of dirtyBooks) {
      await vscode.window.showNotebookDocument(d, { preview: false });
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }

    const failed = [];
    const noTrash = [];
    let done = 0;
    const del = async (p, useTrash) => vscode.workspace.fs.delete(vscode.Uri.file(p), { recursive: true, useTrash });
    for (const p of paths) {
      try { await del(p, trash); done++; } catch (e) {
        // Missing files and permission errors have nothing to do with the trash.
        if (trash && !['FileNotFound', 'NoPermissions'].includes(e.code)) noTrash.push(p);
        else failed.push(`${shown(p)}: ${e.message}`);
      }
    }
    if (noTrash.length) {
      const perm = t('Delete Permanently');
      const which = noTrash.length === 1 ? t('"{0}"', path.basename(noTrash[0])) : t('{0} items', noTrash.length);
      const r = await vscode.window.showWarningMessage(t('{0} could not be moved to the trash. Delete permanently?', which),
        { modal: true, detail: noTrash.slice(0, 10).map(shown).join('\n') + '\n\n' + t('This cannot be undone.') }, perm);
      for (const p of noTrash) {
        if (r !== perm) break;
        try { await del(p, false); done++; } catch (e) { failed.push(`${shown(p)}: ${e.message}`); }
      }
    }
    // Clips that pointed at what is gone are taken off the list; grids of deleted folders are closed.
    for (const [s, list] of doomed) {
      const gone = list.filter((c) => isDir(s.toAbs(c)) === null);
      if (gone.length) s.remove(gone);
    }
    for (const [folder, gp] of grids) if (!fs.existsSync(folder)) gp.panel.dispose();
    tree.filesChanged();
    if (done) vscode.window.setStatusBarMessage(`$(trash) ${t('Deleted {0} item(s)', done)}`, 4000);
    if (failed.length) vscode.window.showErrorMessage(t('Clips: {0} item(s) could not be deleted. {1}', failed.length, failed[0]));
  });
  reg('terminal', (n) => vscode.window.createTerminal({ name: n.name || path.basename(n.abs), cwd: n.dir ? n.abs : path.dirname(n.abs) }).show());
  reg('copyPath', (n, ns) => vscode.env.clipboard.writeText(targets(n, ns).map((x) => x.abs).join('\n')));
  reg('copyRelativePath', (n, ns) => vscode.env.clipboard.writeText(targets(n, ns).map((x) => x.store.toStored(x.abs)).join('\n')));
  reg('refresh', () => { tree.newest.expire(); tree.refresh(); });
  reg('sort', async () => {
    const now = sortMode();
    const labels = sortLabels();
    const items = sorter.MODES.map((m) => ({ label: `${m === now ? '$(check)' : '$(blank)'} ${labels[m][0]}`, m }));
    const pick = await vscode.window.showQuickPick(items, { title: t('Sort Clips'), placeHolder: t('The current item always stays on top. Folders come before files.') });
    if (pick && pick.m !== now) await setSort(pick.m);
  });
  reg('editFile', async () => {
    if (!tree.stores.length) throw new Error(t('Open a folder first.'));
    const pick = tree.stores.length === 1 ? { store: tree.stores[0] }
      : await vscode.window.showQuickPick(tree.stores.map((store) => ({ label: store.label, description: store.root, store })));
    if (!pick) return;
    if (!fs.existsSync(pick.store.file)) pick.store.update(() => {});
    await vscode.window.showTextDocument(vscode.Uri.file(pick.store.file));
  });

  return { tree, gallery, view }; // used by the integration test
}

module.exports = { activate, deactivate() {} };
