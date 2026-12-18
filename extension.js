'use strict';
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { Store, makeExcluder } = require('./store');
const { Gallery } = require('./gallery');

const { t } = vscode.l10n;
const VIEW = 'explorerClips';
const MIME = `application/vnd.code.tree.${VIEW.toLowerCase()}`;
const URI_LIST = 'text/uri-list';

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
    this.dropMimeTypes = [MIME, URI_LIST];
    this.dragMimeTypes = [MIME, URI_LIST];
    this.loadFolders();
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

  roots() {
    const all = this.stores.flatMap((store) => {
      let d;
      try { d = store.read(); } catch (e) {
        vscode.window.showErrorMessage(t('Clips: {0}', e.message));
        return [];
      }
      return d.clips.map((c) => {
        const abs = store.toAbs(c.path);
        const dir = isDir(abs);
        return { id: `${store.root}::${c.path}`, store, clip: c.path, root: true, abs, dir: dir === true, missing: dir === null, name: c.name, current: c.path === d.current };
      });
    });
    return [...all.filter((n) => n.current), ...all.filter((n) => !n.current)];
  }

  async getChildren(node) {
    if (!node) return this.roots();
    this.watch(node);
    const uri = vscode.Uri.file(node.abs);
    const excluded = makeExcluder(vscode.workspace.getConfiguration('files', uri).get('exclude'));
    const entries = (await vscode.workspace.fs.readDirectory(uri)).filter(([n]) => !excluded(n));
    return entries
      .map(([n, type]) => ({ id: `${node.id}::${n}`, store: node.store, clip: node.clip, abs: path.join(node.abs, n), dir: (type & vscode.FileType.Directory) !== 0 }))
      .sort((a, b) => b.dir - a.dir || path.basename(a.abs).localeCompare(path.basename(b.abs), undefined, { numeric: true, sensitivity: 'base' }));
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
    this.unwatch(node);
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(node.abs), '*'), false, true, false);
    let timer;
    const fire = () => { clearTimeout(timer); timer = setTimeout(() => this.emitter.fire(node), 300); };
    w.onDidCreate(fire);
    w.onDidDelete(fire);
    this.watchers.set(node.id, { dispose() { clearTimeout(timer); w.dispose(); } });
  }

  unwatch(node) {
    const w = this.watchers.get(node.id);
    if (w) { w.dispose(); this.watchers.delete(node.id); }
  }

  dispose() {
    for (const w of [...this.watchers.values(), ...this.storeWatchers]) w.dispose();
    this.watchers.clear();
    this.emitter.dispose();
  }

  handleDrag(nodes, data) {
    const clips = nodes.filter((n) => n.root).map((n) => ({ root: n.store.root, clip: n.clip }));
    if (clips.length) data.set(MIME, new vscode.DataTransferItem(JSON.stringify(clips)));
    data.set(URI_LIST, new vscode.DataTransferItem(nodes.map((n) => vscode.Uri.file(n.abs).toString()).join('\r\n')));
  }

  async handleDrop(target, data) {
    await guard(async () => {
      const own = data.get(MIME);
      const list = data.get(URI_LIST);
      const clips = own && parseClips(await own.asString());
      if (clips) {
        // Reordering works within one workspace folder; each folder keeps its own list.
        for (const s of this.stores) {
          const mine = clips.filter((c) => c.root === s.root).map((c) => c.clip);
          if (mine.length && (!target || target.store === s)) s.move(mine, target && target.clip);
        }
      } else if (list) {
        const files = (await list.asString()).split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map(toFsPath).filter(Boolean);
        if (files.length) this.add(files, target);
      }
      this.refresh();
    });
  }
}

function parseClips(text) {
  try { const v = JSON.parse(text); return Array.isArray(v) && v.length ? v : null; } catch { return null; }
}

function activate(context) {
  const tree = new ClipTree();
  const view = vscode.window.createTreeView(VIEW, { treeDataProvider: tree, dragAndDropController: tree, canSelectMany: true, showCollapseAll: true });
  view.onDidCollapseElement((e) => tree.unwatch(e.element));
  context.subscriptions.push(tree, view, vscode.workspace.onDidChangeWorkspaceFolders(() => tree.loadFolders()));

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
  reg('terminal', (n) => vscode.window.createTerminal({ name: n.name || path.basename(n.abs), cwd: n.dir ? n.abs : path.dirname(n.abs) }).show());
  reg('copyPath', (n, ns) => vscode.env.clipboard.writeText(targets(n, ns).map((x) => x.abs).join('\n')));
  reg('copyRelativePath', (n, ns) => vscode.env.clipboard.writeText(targets(n, ns).map((x) => x.store.toStored(x.abs)).join('\n')));
  reg('refresh', () => tree.refresh());
  reg('editFile', async () => {
    if (!tree.stores.length) throw new Error(t('Open a folder first.'));
    const pick = tree.stores.length === 1 ? { store: tree.stores[0] }
      : await vscode.window.showQuickPick(tree.stores.map((store) => ({ label: store.label, description: store.root, store })));
    if (!pick) return;
    if (!fs.existsSync(pick.store.file)) pick.store.update(() => {});
    await vscode.window.showTextDocument(vscode.Uri.file(pick.store.file));
  });

  return { tree, gallery }; // used by the integration test
}

module.exports = { activate, deactivate() {} };
