'use strict';
const vscode = require('vscode');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

exports.run = async () => {
  const [app, lib] = vscode.workspace.workspaceFolders.map((f) => f.uri.fsPath);
  const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'explorer-clips');
  const { tree } = await ext.activate();
  const all = await vscode.commands.getCommands(true);
  for (const c of ext.packageJSON.contributes.commands) assert(all.includes(c.command), c.command);
  const run = (c, ...a) => vscode.commands.executeCommand(`explorerClips.${c}`, ...a);
  const saved = (root) => JSON.parse(fs.readFileSync(path.join(root, '.vscode', 'clips.json'), 'utf8')).clips.map((c) => c.path);
  const root = async (clip) => (await tree.getChildren()).find((n) => n.clip === clip);
  const uris = (...p) => p.map((x) => vscode.Uri.file(x));

  // Each file goes to the workspace folder it belongs to.
  const u = uris(path.join(app, 'src'), path.join(app, 'docs'), path.join(app, 'README.md'), path.join(lib, 'lib'));
  await run('add', u[0], u);
  assert.deepEqual(saved(app), ['src', 'docs', 'README.md']);
  assert.deepEqual(saved(lib), ['lib']);

  // Only one current clip across folders, and it comes first.
  await run('setCurrent', await root('docs'));
  await run('setCurrent', await root('lib'));
  assert.deepEqual((await tree.getChildren()).map((n) => [n.clip, n.current]), [['lib', true], ['docs', false], ['src', false], ['README.md', false]]);
  await run('setCurrent', await root('src'));

  const src = await root('src');
  assert.deepEqual((await tree.getChildren(src)).map((n) => path.basename(n.abs)), ['api', 'file2.js', 'file10.js']);

  // Watching
  let fired = 0;
  const sub = tree.onDidChangeTreeData(() => fired++);
  await sleep(1000);
  fs.writeFileSync(path.join(app, 'src', 'new.js'), '');
  for (let i = 0; i < 40 && !fired; i++) await sleep(250);
  sub.dispose();
  assert(fired > 0, 'watcher did not fire');

  // Drag and drop: reorder, then add by URI.
  const d1 = new vscode.DataTransfer();
  tree.handleDrag([await root('README.md')], d1);
  await tree.handleDrop(await root('docs'), d1);
  assert.deepEqual(saved(app), ['src', 'README.md', 'docs']);
  const d2 = new vscode.DataTransfer();
  d2.set('text/uri-list', new vscode.DataTransferItem(vscode.Uri.file(path.join(app, 'src', 'api')).toString()));
  await tree.handleDrop(undefined, d2);
  assert.deepEqual(saved(app), ['src', 'README.md', 'docs', 'src/api']);

  await run('copyRelativePath', await root('src/api'));
  assert.equal(await vscode.env.clipboard.readText(), 'src/api');
  await run('remove', await root('src/api'));
  assert.deepEqual(saved(app), ['src', 'README.md', 'docs']);

  // Download refuses items the Explorer tree cannot select, before the built-in command runs.
  await vscode.workspace.getConfiguration('files').update('exclude', { '**/docs': true }, vscode.ConfigurationTarget.Workspace);
  const shown = [];
  const orig = vscode.window.showInformationMessage;
  vscode.window.showInformationMessage = (m) => { shown.push(m); return Promise.resolve(); };
  try {
    await run('download', await root('docs'));
    await run('download', { abs: path.dirname(app), clip: '..', dir: true });
  } finally { vscode.window.showInformationMessage = orig; }
  assert.equal(shown.length, 2, JSON.stringify(shown));
  assert.match(shown[0], /files\.exclude/);
  assert.match(shown[1], /outside/);
  await vscode.workspace.getConfiguration('files').update('exclude', undefined, vscode.ConfigurationTarget.Workspace);

  // Thumbnail grid: the webview asks for the tiles it shows; collect what the panel answers.
  const { gallery } = await ext.activate();
  const img = path.join(app, 'img');
  await run('thumbnails', vscode.Uri.file(img));
  const gp = gallery.panels.get(img);
  assert(gp, 'panel not opened');
  const got = {};
  const post = gp.post.bind(gp);
  gp.post = (m) => { if (m.type === 'thumb') got[m.id] = m; return post(m); };
  for (let i = 0; i < 120 && Object.keys(got).length < 5; i++) await sleep(250);
  assert.deepEqual(Object.keys(got).sort(), ['big.png', 'broken.png', 'huge.png', 'photo.jpg', 'small.png'], JSON.stringify(got));
  assert.equal(got['huge.png'].kind, 'icon');
  assert.equal(got['small.png'].kind, 'original');
  assert.equal(got['broken.png'].kind, 'original'); // decode failed; the worker pool carries on
  for (const f of ['big.png', 'photo.jpg']) assert.equal(got[f].kind, 'thumb', f);
  assert.match(got['big.png'].src, /\.png$/); // has transparency
  assert.match(got['photo.jpg'].src, /\.jpg$/);
  assert.match(got['small.png'].src, /small\.png\?v/);
  assert.equal(fs.readdirSync(gallery.cacheDir).filter((f) => !f.endsWith('.tmp')).length, 2);

  // Same folder again: the same panel comes forward.
  await run('thumbnails', { abs: img, dir: true });
  assert.equal(gallery.panels.size, 1);

  // Subfolders, then opening: only listed files, beside the grid.
  await gp.onMessage({ type: 'recursive', value: true });
  assert(gp.items.has('sub/deep.svg'));
  await gp.onMessage({ type: 'open', id: '../../library/lib/index.js' });
  await gp.onMessage({ type: 'open', id: 'photo.jpg' });
  await sleep(1000);
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => [g.viewColumn, t.input && t.input.uri && path.basename(t.input.uri.fsPath)]));
  assert(tabs.some(([c, n]) => n === 'photo.jpg' && c === gp.panel.viewColumn + 1), JSON.stringify(tabs));
  assert(!tabs.some(([, n]) => n === 'index.js'), JSON.stringify(tabs));
  if (process.env.SHOT_GRID) {
    gp.panel.reveal(gp.panel.viewColumn);
    await sleep(2500);
    require('child_process').execFileSync('import', ['-window', 'root', process.env.SHOT_GRID]);
  }
  gp.panel.dispose();
  assert.equal(gallery.panels.size, 0);

  await vscode.commands.executeCommand('explorerClips.focus');
  if (process.env.SHOT) {
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    await sleep(2500);
    require('child_process').execFileSync('import', ['-window', 'root', process.env.SHOT]);
  }
  console.log('INTEGRATION OK', vscode.env.language, (await tree.getChildren()).map((n) => tree.getTreeItem(n).description).join(' / '));
};
