'use strict';
const vscode = require('vscode');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// On GitHub Actions a failure is also printed as an annotation, which can be read without signing
// in (the job log cannot), so the reason a run failed on another OS is visible.
exports.run = async () => {
  try { await suite(); } catch (e) {
    if (process.env.GITHUB_ACTIONS) {
      const esc = (t) => String(t).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
      console.log(`::error title=integration (${process.platform})::${esc((e && e.stack) || e)}`);
    }
    throw e;
  }
};

const suite = async () => {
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

  // EC_PART=auto runs only the part below, EC_PART=main all but it, so both can run at once.
  // The view follows changes made by other programs by itself, without the refresh button.
  // getChildren is only called by VS Code here, so this is what the user sees.
  const autoRefresh = async () => {
    const { view } = await ext.activate();
    const cfg = vscode.workspace.getConfiguration('explorerClips');
    const drawn = new Map(); // folder path ('' for the list) -> names as last given to VS Code
    const orig = tree.getChildren;
    tree.getChildren = async (n) => { const r = await orig.call(tree, n); drawn.set(n ? n.abs : '', r.map((x) => path.basename(x.abs))); return r; };
    const until = async (f, why, ms = 8000) => {
      for (const end = Date.now() + ms; !f(); await sleep(100)) assert(Date.now() < end, `${why}: ${JSON.stringify([...drawn])} visible=${view.visible}`);
    };
    const before = (a, b) => { const l = drawn.get('') || []; return l.includes(a) && l.indexOf(a) < l.indexOf(b); };
    const src = path.join(app, 'src');
    const put = (ago, ...p) => { const f = path.join(app, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(Math.random())); const s = Date.now() / 1000 - ago; fs.utimesSync(f, s, s); };
    const failed = [];
    const step = async (name, fn) => { try { await fn(); } catch (e) { failed.push(`${name}: ${e.message}`); } };
    try {
      await run('add', vscode.Uri.file(path.join(app, 'auto')), uris(path.join(app, 'auto')));
      put(500, 'auto', 'deep', 'a.txt');
      put(400, 'README.md');
      await vscode.commands.executeCommand('explorerClips.focus');
      await cfg.update('sort', 'dateDesc', vscode.ConfigurationTarget.Global);
      await run('refresh');
      await until(() => view.visible && before('README.md', 'auto'), 'start');
      await sleep(1500);

      await step('deep in a closed folder', async () => {
        put(0, 'auto', 'deep', 'a.txt');
        await until(() => before('auto', 'README.md'), 'written deep inside');
      });
      await step('folders made several levels at once', async () => {
        put(-3, 'auto', 'x', 'y', 'z.txt');
        await sleep(2000);
        put(-5, 'README.md');
        await until(() => before('README.md', 'auto'), 'the clipped file first');
        put(-20, 'auto', 'x', 'y', 'z.txt');
        await until(() => before('auto', 'README.md'), 'then the folder', 30000);
        fs.rmSync(path.join(app, 'auto', 'x'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        await until(() => before('README.md', 'auto'), 'removed again', 30000);
        put(400, 'README.md');
        put(0, 'auto', 'deep', 'a.txt');
        await run('refresh');
        await until(() => before('auto', 'README.md'), 'as it was');
      });
      await step('a clipped file', async () => {
        put(-5, 'README.md');
        await until(() => before('README.md', 'auto'), 'clipped file written');
      });

      await step('a folder that goes by its own date', async () => {
        const srcNode = (await orig.call(tree)).find((n) => n.abs === src);
        const own = (...p) => { const s = Date.now() / 1000 - 1000; fs.utimesSync(path.join(src, ...p), s, s); };
        fs.mkdirSync(path.join(src, 'node_modules')); own('node_modules');
        put(500, 'src', 'api', 'a.txt');
        await view.reveal(srcNode, { expand: true });
        await run('refresh');
        const first = (n) => (drawn.get(src) || [])[0] === n;
        await until(() => first('api') && drawn.get(src).includes('node_modules'), 'old');
        await sleep(1500);
        fs.writeFileSync(path.join(src, 'node_modules', 'new'), '');
        await until(() => first('node_modules'), 'written in', 15000);
        fs.rmSync(path.join(src, 'node_modules'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        fs.rmSync(path.join(src, 'api', 'a.txt'), { force: true, maxRetries: 10, retryDelay: 100 });
      });
      await step('many files at once, and no redraw while the order stays', async () => {
        put(100, 'README.md');
        put(300, 'auto', 'deep', 'a.txt');
        await run('refresh');
        await until(() => before('README.md', 'auto'), 'start');
        for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(app, 'auto', 'deep', `m${i}`), '');
        await until(() => before('auto', 'README.md'), 'many files');
        for (let i = 0; i < 1500; i++) fs.rmSync(path.join(app, 'auto', 'deep', `m${i}`), { force: true, maxRetries: 10, retryDelay: 100 });
        await until(() => before('README.md', 'auto'), 'all removed', 15000);
        // The first of the clips after the current one is written again and again.
        put(-60, 'README.md');
        await until(() => drawn.get('')[1] === 'README.md', 'newest');
        await sleep(6000);
        let n = 0;
        const sub = tree.onDidChangeTreeData(() => { n++; });
        for (let i = 0; i < 12; i++) { put(-61 - i, 'README.md'); await sleep(1000); }
        sub.dispose();
        assert(n <= 1, `${n} redraws`);
      });

      // By name nothing else redraws the tree, so only the folder's own watcher can.
      await cfg.update('sort', 'nameAsc', vscode.ConfigurationTarget.Global);
      await step('expanded again', async () => {
        const node = (await orig.call(tree)).find((n) => n.abs === src);
        await view.reveal(node, { select: true, focus: true, expand: true });
        await until(() => drawn.has(src), 'expanded');
        put(0, 'src', 'one.txt');
        await until(() => drawn.get(src).includes('one.txt'), 'while expanded');
        await sleep(1000);
        await vscode.commands.executeCommand('list.collapse');
        await sleep(500);
        put(0, 'src', 'two.txt');
        await sleep(1000);
        await vscode.commands.executeCommand('list.expand');
        await until(() => drawn.get(src).includes('two.txt'), 'changed while collapsed');
        await sleep(500);
        put(0, 'src', 'three.txt');
        await until(() => drawn.get(src).includes('three.txt'), 'changed after expanding again');
      });

      // No events at all, as on some network drives: found by looking now and then.
      await step('without events', async () => {
        for (const w of [tree.anyFile, ...tree.watchers.values()]) if (w) w.dispose();
        put(0, 'src', 'four.txt');
        await until(() => drawn.get(src).includes('four.txt'), 'expanded folder', 15000);
        await cfg.update('sort', 'dateDesc', vscode.ConfigurationTarget.Global);
        put(300, 'auto', 'deep', 'a.txt');
        put(200, 'README.md');
        await run('refresh');
        await until(() => before('README.md', 'auto'), 'start again');
        await sleep(1500);
        put(0, 'auto', 'deep', 'a.txt');
        await until(() => before('auto', 'README.md'), 'closed folder', 40000);
      });
    } finally {
      tree.getChildren = orig;
      await cfg.update('sort', undefined, vscode.ConfigurationTarget.Global);
    }
    assert.deepEqual(failed, []);
    for (const f of ['one', 'two', 'three', 'four']) fs.rmSync(path.join(src, `${f}.txt`), { force: true, maxRetries: 10, retryDelay: 100 });
    await run('remove', await root('auto'));
    fs.rmSync(path.join(app, 'auto'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  if (process.env.EC_PART === 'auto') {
    await run('setCurrent', await root('src'));
    return autoRefresh();
  }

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

  // New file / folder: inside a folder item, next to a file item, nested names, refusals.
  {
    const answers = [];
    const prompts = [];
    const origBox = vscode.window.showInputBox;
    vscode.window.showInputBox = (o) => { prompts.push(o); return Promise.resolve(answers.shift()); };
    const errs = [];
    const origErr = vscode.window.showErrorMessage;
    vscode.window.showErrorMessage = (m) => { errs.push(m); return Promise.resolve(); };
    try {
      const srcNode = await root('src');
      answers.push('made/deep/hello.txt');
      await run('newFile', srcNode);
      const made = path.join(app, 'src', 'made', 'deep', 'hello.txt');
      assert.equal(fs.readFileSync(made, 'utf8'), '');
      assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, made);
      assert.equal(prompts[0].validateInput('made/deep/hello.txt'), prompts[0].validateInput('file2.js').replace('file2.js', 'made/deep/hello.txt'));
      assert.match(prompts[0].validateInput('../x'), /\.\./);
      assert.equal(prompts[0].validateInput('ok.txt'), null);

      answers.push('newdir/inner');
      await run('newFolder', srcNode);
      assert(fs.statSync(path.join(app, 'src', 'newdir', 'inner')).isDirectory());
      const sel = (await new Promise((r) => setTimeout(r, 300)), tree.nodeAt(srcNode.store, srcNode.clip, path.join(app, 'src', 'newdir', 'inner')));
      assert.equal(sel.id, `${srcNode.id}/newdir/inner`);
      assert.equal(tree.getParent(sel).id, `${srcNode.id}/newdir`);
      assert.equal((await tree.getParent(tree.getParent(sel))).id, srcNode.id);
      const { view } = await ext.activate();
      assert.deepEqual(view.selection.map((x) => x.id), [sel.id], 'the new folder was not selected in the tree');

      // "name/" in New File makes a folder; an empty Enter does nothing.
      answers.push('notes/');
      await run('newFile', srcNode);
      assert(fs.statSync(path.join(app, 'src', 'notes')).isDirectory());
      answers.push('   ');
      await run('newFile', srcNode);
      assert.equal(errs.length, 0, JSON.stringify(errs));

      // Names with '::' get their own id (it used to be the separator). Windows names cannot
      // contain ':', so there a name with other characters that need encoding is used.
      const oddName = process.platform === 'win32' ? 'a%b#c' : 'a::b';
      answers.push(oddName);
      await run('newFolder', srcNode);
      const odd = (await tree.getChildren(srcNode)).find((x) => path.basename(x.abs) === oddName);
      assert(odd, `${oddName} was not created: ${JSON.stringify(errs)}`);
      assert.equal(odd.id, `${srcNode.id}/${encodeURIComponent(oddName)}`);
      assert.equal(tree.nodeAt(srcNode.store, srcNode.clip, odd.abs).id, odd.id);

      // A child file: created next to it.
      const child = (await tree.getChildren(srcNode)).find((x) => path.basename(x.abs) === 'file2.js');
      answers.push('sibling.js');
      await run('newFile', child);
      assert(fs.existsSync(path.join(app, 'src', 'sibling.js')));

      // Existing names are refused without touching the file; cancel does nothing.
      fs.writeFileSync(path.join(app, 'src', 'sibling.js'), 'keep');
      answers.push('sibling.js');
      await run('newFile', srcNode);
      assert.equal(fs.readFileSync(path.join(app, 'src', 'sibling.js'), 'utf8'), 'keep');
      assert.equal(errs.length, 1, JSON.stringify(errs));
      answers.push(undefined);
      await run('newFolder', srcNode);
      assert.equal(errs.length, 1);
    } finally {
      vscode.window.showInputBox = origBox;
      vscode.window.showErrorMessage = origErr;
    }
    for (const p of ['made', 'newdir', 'sibling.js', 'notes', 'a::b', 'a%b#c']) fs.rmSync(path.join(app, 'src', p), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  }

  // Upload: in a remote window, files dropped from the local computer are copied into the folder.
  {
    const fake = (files, lines) => {
      const items = files.map((f) => ({ asFile: () => ({ name: f.name, uri: vscode.Uri.file('/local/' + f.name), data: async () => { if (f.folder) throw new Error('NotReadableError'); return Buffer.from(f.body); } }), asString: async () => '' }));
      return {
        get: (m) => (m === 'text/uri-list' ? { asString: async () => lines.join('\r\n'), asFile: () => undefined } : undefined),
        forEach: (cb) => items.forEach((it, i) => cb(it, `application/x-${i}`)),
      };
    };
    const docs = await root('docs');
    const dest = path.join(app, 'docs');
    const keep = saved(app);
    const msgs = [];
    const orig = { info: vscode.window.showInformationMessage, warn: vscode.window.showWarningMessage };
    let answer = 'Keep Both';
    vscode.window.showInformationMessage = (m) => { msgs.push(m); return Promise.resolve(); };
    vscode.window.showWarningMessage = (m) => { msgs.push(m); return Promise.resolve(answer); };
    tree.isRemote = () => true;
    try {
      await tree.handleDrop(docs, fake([{ name: 'up1.txt', body: 'one' }, { name: 'up2.bin', body: 'two' }], ['file:///C:/Users/me/up1.txt', 'file:///C:/Users/me/up2.bin']));
      assert.equal(fs.readFileSync(path.join(dest, 'up1.txt'), 'utf8'), 'one');
      assert.equal(fs.readFileSync(path.join(dest, 'up2.bin'), 'utf8'), 'two');
      assert.deepEqual(saved(app), keep, 'local paths must not be added as clips');

      // A clash: Keep Both, then Overwrite, then Skip.
      await tree.handleDrop(docs, fake([{ name: 'up1.txt', body: 'again' }], []));
      assert.equal(fs.readFileSync(path.join(dest, 'up1 (1).txt'), 'utf8'), 'again');
      answer = 'Overwrite';
      await tree.handleDrop(docs, fake([{ name: 'up1.txt', body: 'new' }], []));
      assert.equal(fs.readFileSync(path.join(dest, 'up1.txt'), 'utf8'), 'new');
      answer = 'Skip';
      await tree.handleDrop(docs, fake([{ name: 'up1.txt', body: 'nope' }], []));
      assert.equal(fs.readFileSync(path.join(dest, 'up1.txt'), 'utf8'), 'new');
      answer = undefined; // Cancel
      await tree.handleDrop(docs, fake([{ name: 'up1.txt', body: 'nope' }, { name: 'up3.txt', body: 'x' }], []));
      assert(!fs.existsSync(path.join(dest, 'up3.txt')), 'cancel must stop the upload');

      // Onto a file: next to it. Onto nothing: refused. Folders: reported.
      await tree.handleDrop(await root('README.md'), fake([{ name: 'beside.txt', body: 'b' }], []));
      assert(fs.existsSync(path.join(app, 'beside.txt')));
      const before = msgs.length;
      await tree.handleDrop(undefined, fake([{ name: 'lost.txt', body: 'l' }], []));
      assert(!fs.existsSync(path.join(app, 'lost.txt')));
      assert.match(msgs[before], /onto a folder/);
      // A folder comes as a file item whose contents cannot be read; same-named file is not touched.
      fs.writeFileSync(path.join(dest, 'photos'), 'keep');
      const asked = msgs.length;
      await tree.handleDrop(docs, fake([{ name: 'up4.txt', body: '4' }, { name: 'photos', folder: true }], ['file:///C:/Users/me/up4.txt', 'file:///C:/Users/me/photos']));
      assert(fs.existsSync(path.join(dest, 'up4.txt')));
      assert.equal(fs.readFileSync(path.join(dest, 'photos'), 'utf8'), 'keep');
      assert.equal(msgs.length, asked + 1, JSON.stringify(msgs.slice(asked)));
      assert.match(msgs[msgs.length - 1], /could not be read, such as folders/);
      // A local editor tab (URI only, no contents) gets the same notice, not a wrong upload.
      await tree.handleDrop(docs, fake([], ['file:///C:/Users/me/open-tab.txt']));
      assert.match(msgs[msgs.length - 1], /could not be read/);

      // From the Explorer of the remote window (vscode-remote): still added as a clip.
      await tree.handleDrop(undefined, fake([], [vscode.Uri.file(path.join(app, 'src', 'api')).with({ scheme: 'vscode-remote', authority: 'ssh-remote+x' }).toString()]));
      assert.deepEqual(saved(app), [...keep, 'src/api']);
      await run('remove', await root('src/api'));
    } finally {
      tree.isRemote = () => !!vscode.env.remoteName;
      vscode.window.showInformationMessage = orig.info;
      vscode.window.showWarningMessage = orig.warn;
    }
    for (const f of ['up1.txt', 'up1 (1).txt', 'up2.bin', 'up4.txt', 'photos']) fs.rmSync(path.join(dest, f), { force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(path.join(app, 'beside.txt'), { force: true, maxRetries: 10, retryDelay: 100 });
    assert.deepEqual(fs.readdirSync(dest).filter((f) => f.startsWith('.clips-upload-')), []);
  }

  // Rename: the file or folder itself; open editors and clips follow.
  {
    const answers = [];
    const prompts = [];
    const origBox = vscode.window.showInputBox;
    vscode.window.showInputBox = (o) => { prompts.push(o); return Promise.resolve(answers.shift()); };
    const errs = [];
    const origErr = vscode.window.showErrorMessage;
    vscode.window.showErrorMessage = (m) => { errs.push(m); return Promise.resolve(); };
    const base = path.join(app, 'docs', 'rentest');
    try {
      fs.mkdirSync(path.join(base, 'folder', 'deep'), { recursive: true });
      fs.writeFileSync(path.join(base, 'note.md'), 'n');
      fs.writeFileSync(path.join(base, 'other.md'), 'o');
      await run('add', vscode.Uri.file(path.join(base, 'folder', 'deep')));
      answers.push('Deep');
      await run('rename', await root('docs/rentest/folder/deep'));
      const shownName = () => JSON.parse(fs.readFileSync(path.join(app, '.vscode', 'clips.json'), 'utf8')).clips.find((c) => c.path.startsWith('docs/rentest/')).name;
      assert.equal(shownName(), 'Deep');
      const nameClip = saved(app).indexOf('docs/rentest/folder/deep');
      assert(nameClip >= 0);
      const docsNode = await root('docs');
      const rt = (await tree.getChildren(docsNode)).find((x) => path.basename(x.abs) === 'rentest');
      const kid = async (nm) => (await tree.getChildren(rt)).find((x) => path.basename(x.abs) === nm);

      // A file with unsaved changes open in an editor: the editor follows and keeps the changes.
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(base, 'note.md')));
      const ed = await vscode.window.showTextDocument(doc);
      await ed.edit((e) => e.insert(new vscode.Position(0, 0), 'unsaved '));
      answers.push('renamed.md');
      await run('renameFile', await kid('note.md'));
      assert.deepEqual(prompts[1].valueSelection, [0, 4], 'the stem is selected');
      assert.match(prompts[1].validateInput('other.md'), /already exists/);
      assert.match(prompts[1].validateInput('a/b'), /cannot be used/);
      assert.equal(prompts[1].validateInput('ok.md'), null);
      assert(!fs.existsSync(path.join(base, 'note.md')) && fs.existsSync(path.join(base, 'renamed.md')));
      const moved = vscode.workspace.textDocuments.find((x) => x.uri.fsPath === path.join(base, 'renamed.md'));
      assert(moved && moved.isDirty && moved.getText().startsWith('unsaved '), 'the editor must follow with its changes');
      await vscode.commands.executeCommand('workbench.action.files.save');
      assert.equal(fs.readFileSync(path.join(base, 'renamed.md'), 'utf8'), 'unsaved n');
      assert(!fs.existsSync(path.join(base, 'note.md')), 'saving must not bring the old name back');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      // A folder with a clip inside: the clip follows, keeping its display name.
      answers.push('folder2');
      await run('renameFile', await kid('folder'));
      assert(fs.existsSync(path.join(base, 'folder2', 'deep')));
      assert.equal(saved(app)[nameClip], 'docs/rentest/folder2/deep');
      assert.equal(shownName(), 'Deep', 'the display name follows');
      assert.deepEqual(errs, []);

      // Through a symbolic link: a clip written with the real path follows too.
      fs.mkdirSync(path.join(base, 'realdir'));
      fs.writeFileSync(path.join(base, 'realdir', 'f.md'), 'f');
      fs.symlinkSync('realdir', path.join(base, 'lnk'));
      await run('add', vscode.Uri.file(path.join(base, 'realdir', 'f.md')));
      answers.push('g.md');
      await run('renameFile', { abs: path.join(base, 'lnk', 'f.md'), store: docsNode.store, clip: 'docs', dir: false });
      assert(fs.existsSync(path.join(base, 'realdir', 'g.md')));
      assert(saved(app).includes('docs/rentest/realdir/g.md'), JSON.stringify(saved(app)));
      assert(!saved(app).includes('docs/rentest/realdir/f.md'));
      await run('remove', await root('docs/rentest/realdir/g.md'));

      // A folder renamed through a link: clips two levels below it follow (worked out before the rename).
      fs.mkdirSync(path.join(base, 'realdir', 'box', 'in'), { recursive: true });
      await run('add', vscode.Uri.file(path.join(base, 'realdir', 'box', 'in')));
      answers.push('box2');
      await run('renameFile', { abs: path.join(base, 'lnk', 'box'), store: docsNode.store, clip: 'docs', dir: true });
      assert(fs.existsSync(path.join(base, 'realdir', 'box2', 'in')));
      assert(saved(app).includes('docs/rentest/realdir/box2/in'), JSON.stringify(saved(app)));
      await run('remove', await root('docs/rentest/realdir/box2/in'));

      // Cancel and an unchanged name do nothing; the opened folder is refused.
      answers.push(undefined);
      await run('renameFile', await kid('other.md'));
      answers.push('other.md');
      await run('renameFile', await kid('other.md'));
      assert(fs.existsSync(path.join(base, 'other.md')));
      const asked = prompts.length;
      await run('renameFile', { abs: app, store: docsNode.store, clip: '.', dir: true });
      assert.equal(prompts.length, asked, 'no input box for an opened folder');
      assert.match(errs[errs.length - 1] || '', /opened folder/);
    } finally {
      vscode.window.showInputBox = origBox;
      vscode.window.showErrorMessage = origErr;
    }
    await run('remove', await root('docs/rentest/folder2/deep'));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  // Copy, Cut and Paste: files and folders themselves; moving keeps editors and clips with them.
  {
    const answers = [];
    const origWarn = vscode.window.showWarningMessage;
    const asked = [];
    vscode.window.showWarningMessage = (m, o, ...b) => { asked.push({ m, b }); return Promise.resolve(answers.shift()); };
    const errs = [];
    const origErr = vscode.window.showErrorMessage;
    vscode.window.showErrorMessage = (m) => { errs.push(m); return Promise.resolve(); };
    const base = path.join(app, 'docs', 'cptest');
    try {
      fs.mkdirSync(path.join(base, 'from', 'box', 'in'), { recursive: true });
      fs.mkdirSync(path.join(base, 'to'), { recursive: true });
      fs.writeFileSync(path.join(base, 'from', 'a.txt'), 'A');
      fs.writeFileSync(path.join(base, 'to', 'a.txt'), 'old');
      await run('add', vscode.Uri.file(path.join(base, 'from', 'box', 'in')));
      const docsNode = await root('docs');
      const node = (p) => tree.nodeAt(docsNode.store, docsNode.clip, p);
      const from = node(path.join(base, 'from'));
      const to = node(path.join(base, 'to'));

      // Copy into the same folder: a copy beside the original.
      await run('copyItems', node(path.join(base, 'from', 'a.txt')));
      await run('paste', from);
      assert.equal(fs.readFileSync(path.join(base, 'from', 'a (1).txt'), 'utf8'), 'A');
      // Copy over an existing file: Keep Both, then Overwrite.
      answers.push('Keep Both');
      await run('paste', to);
      assert.equal(fs.readFileSync(path.join(base, 'to', 'a (1).txt'), 'utf8'), 'A');
      answers.push('Overwrite');
      await run('paste', to);
      assert.equal(fs.readFileSync(path.join(base, 'to', 'a.txt'), 'utf8'), 'A');
      assert(fs.existsSync(path.join(base, 'from', 'a.txt')), 'copy keeps the original');

      // A folder cannot go into itself.
      await run('copyItems', node(path.join(base, 'from')));
      await run('paste', node(path.join(base, 'from', 'box')));
      assert.match(errs[errs.length - 1] || '', /inside itself/);
      assert(!fs.existsSync(path.join(base, 'from', 'box', 'from')));

      // Move a folder with a clip inside and an open editor with unsaved changes: both follow.
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(base, 'from', 'a.txt')));
      const ed = await vscode.window.showTextDocument(doc);
      await ed.edit((e) => e.insert(new vscode.Position(0, 0), 'unsaved '));
      await run('cutItems', from);
      await run('paste', to);
      assert(!fs.existsSync(path.join(base, 'from')) && fs.existsSync(path.join(base, 'to', 'from', 'box', 'in')));
      assert(saved(app).includes('docs/cptest/to/from/box/in'), JSON.stringify(saved(app)));
      const movedDoc = vscode.workspace.textDocuments.find((x) => x.uri.fsPath === path.join(base, 'to', 'from', 'a.txt'));
      assert(movedDoc && movedDoc.isDirty && movedDoc.getText().startsWith('unsaved '), 'the editor must follow with its changes');
      await vscode.commands.executeCommand('workbench.action.files.save');
      assert(!fs.existsSync(path.join(base, 'from')), 'saving must not bring the old place back');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      // After a cut, paste has nothing to do.
      const before = fs.readdirSync(path.join(base, 'to')).length;
      await run('paste', to);
      assert.equal(fs.readdirSync(path.join(base, 'to')).length, before);

      // A folder over a folder: no Overwrite offered.
      fs.mkdirSync(path.join(base, 'other', 'from'), { recursive: true });
      await run('copyItems', node(path.join(base, 'to', 'from')));
      answers.push('Skip');
      await run('paste', node(path.join(base, 'other')));
      assert.deepEqual(asked[asked.length - 1].b.filter((x) => x !== 'Apply to All'), ['Keep Both', 'Skip']);

      // A link to the file it would overwrite: Overwrite is not offered, and the file survives.
      fs.mkdirSync(path.join(base, 'shared'));
      fs.writeFileSync(path.join(base, 'shared', 'config.json'), 'DATA');
      fs.mkdirSync(path.join(base, 'proj'));
      fs.symlinkSync(path.join('..', 'shared', 'config.json'), path.join(base, 'proj', 'config.json'));
      await run('copyItems', node(path.join(base, 'proj', 'config.json')));
      answers.push('Skip');
      await run('paste', node(path.join(base, 'shared')));
      assert.deepEqual(asked[asked.length - 1].b, ['Keep Both', 'Skip']);
      assert.equal(fs.readFileSync(path.join(base, 'shared', 'config.json'), 'utf8'), 'DATA');

      // Apply to All: Overwrite never overwrites what this paste just put down.
      for (const d of ['p', 'q', 'r', 'dst']) fs.mkdirSync(path.join(base, d));
      fs.writeFileSync(path.join(base, 'p', 'a.txt'), 'pa');
      fs.writeFileSync(path.join(base, 'q', 'b.txt'), 'qb');
      fs.writeFileSync(path.join(base, 'r', 'b.txt'), 'rb');
      fs.writeFileSync(path.join(base, 'dst', 'a.txt'), 'old');
      const items = ['p/a.txt', 'q/b.txt', 'r/b.txt'].map((x) => node(path.join(base, ...x.split('/'))));
      await run('cutItems', items[0], items);
      const origPick = vscode.window.showQuickPick;
      vscode.window.showQuickPick = () => Promise.resolve('Overwrite');
      answers.push('Apply to All', 'Keep Both'); // asked again for the b.txt this paste just put down
      const nAsked = asked.length;
      try { await run('paste', node(path.join(base, 'dst'))); } finally { vscode.window.showQuickPick = origPick; }
      assert.equal(fs.readFileSync(path.join(base, 'dst', 'a.txt'), 'utf8'), 'pa');
      assert.equal(fs.readFileSync(path.join(base, 'dst', 'b.txt'), 'utf8'), 'qb', 'the first b.txt must survive');
      assert.equal(fs.readFileSync(path.join(base, 'dst', 'b (1).txt'), 'utf8'), 'rb');
      assert.deepEqual(asked[nAsked + 1].b.filter((x) => x !== 'Apply to All'), ['Keep Both', 'Skip'], 'no Overwrite over what this paste put down');

      // A cut that fails (into itself) stays held, so it can be pasted elsewhere.
      fs.mkdirSync(path.join(base, 'mv', 'inner'), { recursive: true });
      await run('cutItems', node(path.join(base, 'mv')));
      await run('paste', node(path.join(base, 'mv', 'inner')));
      assert(fs.existsSync(path.join(base, 'mv')));
      await run('paste', node(path.join(base, 'dst')));
      assert(fs.existsSync(path.join(base, 'dst', 'mv', 'inner')) && !fs.existsSync(path.join(base, 'mv')));

      // A broken link can be moved.
      fs.symlinkSync('nowhere', path.join(base, 'p', 'old.lnk'));
      await run('cutItems', node(path.join(base, 'p', 'old.lnk')));
      await run('paste', node(path.join(base, 'dst')));
      assert(fs.lstatSync(path.join(base, 'dst', 'old.lnk')).isSymbolicLink());

      // An unreadable source over an existing file: the copy fails, and the old file is kept.
      fs.mkdirSync(path.join(base, 'locked'));
      fs.writeFileSync(path.join(base, 'locked', 'conf.txt'), 'SECRET');
      fs.chmodSync(path.join(base, 'locked', 'conf.txt'), 0o000);
      fs.writeFileSync(path.join(base, 'dst', 'conf.txt'), 'KEEP');
      if (process.getuid && process.getuid() !== 0) {
        await run('copyItems', node(path.join(base, 'locked', 'conf.txt')));
        answers.push('Overwrite');
        await run('paste', node(path.join(base, 'dst')));
        assert.equal(fs.readFileSync(path.join(base, 'dst', 'conf.txt'), 'utf8'), 'KEEP', 'a failed overwrite must keep the old file');
        assert.deepEqual(fs.readdirSync(path.join(base, 'dst')).filter((f) => f.startsWith('.clips-')), []);
      }
      fs.chmodSync(path.join(base, 'locked', 'conf.txt'), 0o600);

      // Items colliding with each other: a target that is itself held is never overwritten.
      fs.mkdirSync(path.join(base, 'ca')); fs.mkdirSync(path.join(base, 'cb'));
      fs.writeFileSync(path.join(base, 'ca', 'x.txt'), 'A');
      fs.writeFileSync(path.join(base, 'cb', 'x.txt'), 'B');
      const pair = [node(path.join(base, 'ca', 'x.txt')), node(path.join(base, 'cb', 'x.txt'))];
      await run('copyItems', pair[0], pair);
      answers.push('Keep Both');
      const nA = asked.length;
      await run('paste', node(path.join(base, 'cb')));
      assert.deepEqual(asked[nA].b.filter((x) => x !== 'Apply to All'), ['Keep Both', 'Skip']);
      assert.equal(fs.readFileSync(path.join(base, 'cb', 'x.txt'), 'utf8'), 'B');

      // Case-sensitive Linux: a file "build" can go into a folder "Build".
      if (process.platform === 'linux') {
        fs.writeFileSync(path.join(base, 'build'), 'b');
        fs.mkdirSync(path.join(base, 'Build'));
        const nErr = errs.length;
        await run('copyItems', node(path.join(base, 'build')));
        await run('paste', node(path.join(base, 'Build')));
        assert.equal(errs.length, nErr, JSON.stringify(errs.slice(nErr)));
        assert(fs.existsSync(path.join(base, 'Build', 'build')));
      }

      // The opened folder cannot be cut.
      await run('cutItems', { abs: app, store: docsNode.store, clip: '.', dir: true });
      assert.match(errs[errs.length - 1] || '', /cannot be moved/);
    } finally {
      vscode.window.showWarningMessage = origWarn;
      vscode.window.showErrorMessage = origErr;
    }
    const clipIn = await root('docs/cptest/to/from/box/in');
    if (clipIn) await run('remove', clipIn);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  // Drag inside Clips: items in folders move onto a folder (after a confirmation); clips still reorder.
  {
    const base = path.join(app, 'docs', 'dragtest');
    fs.mkdirSync(path.join(base, 'from', 'box', 'in'), { recursive: true });
    fs.mkdirSync(path.join(base, 'to'), { recursive: true });
    fs.writeFileSync(path.join(base, 'from', 'f.txt'), 'f');
    await run('add', vscode.Uri.file(path.join(base, 'from', 'box', 'in')));
    const docsNode = await root('docs');
    const node = (p) => tree.nodeAt(docsNode.store, docsNode.clip, p);
    // A hand-made drag takes time between picking up and dropping; a drop from another window does not.
    const drag = async (nodes, target) => { const d = new vscode.DataTransfer(); tree.handleDrag(nodes, d); await sleep(120); await tree.handleDrop(target, d); };
    const dragFast = async (nodes, target) => { const d = new vscode.DataTransfer(); tree.handleDrag(nodes, d); await tree.handleDrop(target, d); };
    const asked = [];
    let answer;
    const origWarn = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (m, o, ...b) => { asked.push({ m, o, b }); return Promise.resolve(answer); };
    const cfg = vscode.workspace.getConfiguration('explorerClips');
    try {
      // Cancelled: nothing moves.
      answer = undefined;
      await drag([node(path.join(base, 'from', 'box'))], node(path.join(base, 'to')));
      assert(fs.existsSync(path.join(base, 'from', 'box')));
      assert.match(asked[0].m, /Move "box" into to/);
      assert.match(asked[0].o.detail, /docs\/dragtest\/from\/box/);
      // Confirmed: the folder moves, with the clip inside it.
      answer = 'Move';
      await drag([node(path.join(base, 'from', 'box'))], node(path.join(base, 'to')));
      assert(!fs.existsSync(path.join(base, 'from', 'box')) && fs.existsSync(path.join(base, 'to', 'box', 'in')));
      assert(saved(app).includes('docs/dragtest/to/box/in'), JSON.stringify(saved(app)));
      // Onto a file: next to it. Do-not-ask-again turns the setting off; then no question.
      answer = 'Move and Do Not Ask Again';
      fs.writeFileSync(path.join(base, 'to', 'g.txt'), 'g');
      await drag([node(path.join(base, 'from', 'f.txt'))], node(path.join(base, 'to', 'g.txt')));
      assert(fs.existsSync(path.join(base, 'to', 'f.txt')));
      await sleep(200);
      assert.equal(vscode.workspace.getConfiguration('explorerClips').get('confirmDragAndDrop'), false);
      const n0 = asked.length;
      fs.writeFileSync(path.join(base, 'from', 'h.txt'), 'h');
      await drag([node(path.join(base, 'from', 'h.txt'))], node(path.join(base, 'to')));
      assert.equal(asked.length, n0, 'no question once turned off');
      assert(fs.existsSync(path.join(base, 'to', 'h.txt')));
      // Onto itself, into itself, or onto its own folder: nothing happens, no question, no error.
      const errs = [];
      const origErr = vscode.window.showErrorMessage;
      vscode.window.showErrorMessage = (m) => { errs.push(m); return Promise.resolve(); };
      await vscode.workspace.getConfiguration('explorerClips').update('confirmDragAndDrop', true, vscode.ConfigurationTarget.Global);
      const n1 = asked.length;
      try {
        await drag([node(path.join(base, 'to', 'box'))], node(path.join(base, 'to', 'box')));
        await drag([node(path.join(base, 'to', 'box'))], node(path.join(base, 'to', 'box', 'in')));
        await drag([node(path.join(base, 'to', 'g.txt'))], node(path.join(base, 'to')));
        assert.equal(asked.length, n1, 'no question');
        assert.deepEqual(errs, []);
        assert(fs.existsSync(path.join(base, 'to', 'box', 'in')) && fs.existsSync(path.join(base, 'to', 'g.txt')));
      } finally { vscode.window.showErrorMessage = origErr; }

      // A drop from another window (handleDrag called again right before the drop) never moves.
      const infos = [];
      const origInfo = vscode.window.showInformationMessage;
      vscode.window.showInformationMessage = (m) => { infos.push(m); return Promise.resolve(); };
      try { await dragFast([node(path.join(base, 'to', 'g.txt'))], node(path.join(base, 'to', 'box'))); } finally { vscode.window.showInformationMessage = origInfo; }
      assert(fs.existsSync(path.join(base, 'to', 'g.txt')) && !fs.existsSync(path.join(base, 'to', 'box', 'g.txt')));
      assert.match(infos[0] || '', /another window/);

      // An item held by Copy follows when it is moved by dragging, so Paste still finds it.
      answer = 'Move';
      await run('copyItems', node(path.join(base, 'to', 'h.txt')));
      fs.mkdirSync(path.join(base, 'sub'));
      await drag([node(path.join(base, 'to', 'h.txt'))], node(path.join(base, 'sub')));
      assert(fs.existsSync(path.join(base, 'sub', 'h.txt')));
      await run('paste', node(path.join(base, 'from')));
      assert(fs.existsSync(path.join(base, 'from', 'h.txt')), 'paste must use the new place');
      // Onto empty space: added as a clip, as before.
      await drag([node(path.join(base, 'to', 'g.txt'))], undefined);
      assert(saved(app).includes('docs/dragtest/to/g.txt'));
    } finally {
      vscode.window.showWarningMessage = origWarn;
      await cfg.update('confirmDragAndDrop', undefined, vscode.ConfigurationTarget.Global);
    }
    for (const c of ['docs/dragtest/to/box/in', 'docs/dragtest/to/g.txt']) { const r = await root(c); if (r) await run('remove', r); }
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  // Delete: removes the files themselves after a confirmation, and the clips that pointed at them.
  {
    const asks = [];
    let answer;
    const origWarn = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (m, o, ...b) => { asks.push({ m, o, b }); return Promise.resolve(answer ? b.find((x) => x === answer) : undefined); };
    const origErr = vscode.window.showErrorMessage;
    const errs = [];
    vscode.window.showErrorMessage = (m) => { errs.push(m); return Promise.resolve(); };
    tree.isRemote = () => true; // no trash: permanent delete
    const tmpDir = path.join(app, 'docs', 'deltest');
    try {
      fs.mkdirSync(path.join(tmpDir, 'inner'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'inner', 'x.txt'), 'x');
      fs.writeFileSync(path.join(tmpDir, 'keep.txt'), 'k');
      fs.writeFileSync(path.join(tmpDir, 'gone.txt'), 'g');
      await run('add', vscode.Uri.file(path.join(tmpDir, 'inner')));
      assert(saved(app).includes('docs/deltest/inner'));
      const docsNode = await root('docs');
      const dt = (await tree.getChildren(docsNode)).find((x) => path.basename(x.abs) === 'deltest');
      const kids = await tree.getChildren(dt);
      const byName = (nm) => kids.find((x) => path.basename(x.abs) === nm);

      // Cancel keeps everything.
      answer = undefined;
      await run('delete', byName('gone.txt'));
      assert(fs.existsSync(path.join(tmpDir, 'gone.txt')));
      assert.match(asks[0].m, /Permanently delete "gone\.txt"/);
      assert.match(asks[0].o.detail, /cannot be undone/);

      // Two selected items, one inside the other's folder: the folder covers it; the clip inside goes too.
      answer = 'Delete';
      const innerX = (await tree.getChildren(byName('inner')))[0];
      await run('delete', byName('inner'), [byName('inner'), innerX, byName('gone.txt')]);
      assert.match(asks[1].m, /2 items/);
      assert(!fs.existsSync(path.join(tmpDir, 'inner')) && !fs.existsSync(path.join(tmpDir, 'gone.txt')));
      assert(fs.existsSync(path.join(tmpDir, 'keep.txt')));
      assert(!saved(app).includes('docs/deltest/inner'), 'the clip of a deleted folder must be removed');
      assert.deepEqual(errs, []);

      // Unsaved changes are mentioned.
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(tmpDir, 'keep.txt')));
      const ed = await vscode.window.showTextDocument(doc);
      await ed.edit((e) => e.insert(new vscode.Position(0, 0), 'dirty'));
      answer = undefined;
      await run('delete', byName('keep.txt'));
      assert.match(asks[asks.length - 1].o.detail, /unsaved changes, which will be discarded/);
      assert.match(asks[asks.length - 1].o.detail, /docs\/deltest\/keep\.txt/, 'the path is shown, not just the name');
      assert(vscode.workspace.textDocuments.find((x) => x.uri.fsPath === doc.uri.fsPath).isDirty, 'cancel keeps the changes');
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

      // Locally: to the trash, or (where there is none) permanently after a second question.
      tree.isRemote = () => false;
      const trashAsks = asks.length;
      vscode.window.showWarningMessage = (m, o, ...b) => { asks.push({ m, o, b }); return Promise.resolve(b[0]); };
      await run('delete', byName('keep.txt'));
      vscode.window.showWarningMessage = (m, o, ...b) => { asks.push({ m, o, b }); return Promise.resolve(answer ? b.find((x) => x === answer) : undefined); };
      assert.match(asks[trashAsks].m, /Move "keep\.txt" to the trash/);
      assert(!fs.existsSync(path.join(tmpDir, 'keep.txt')), 'moved to the trash or deleted permanently');
      console.log('delete-local:', asks.slice(trashAsks).map((x) => x.m).join(' | '));
      tree.isRemote = () => true;

      // A dirty file that is deleted is reverted and closed, so a later save cannot bring it back.
      fs.writeFileSync(path.join(tmpDir, 'dirty.txt'), 'd');
      const doc2 = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(tmpDir, 'dirty.txt')));
      const ed2 = await vscode.window.showTextDocument(doc2);
      await ed2.edit((e) => e.insert(new vscode.Position(0, 0), 'unsaved'));
      answer = 'Delete';
      await run('delete', (await tree.getChildren(dt)).find((x) => path.basename(x.abs) === 'dirty.txt'));
      await sleep(300);
      assert(!fs.existsSync(path.join(tmpDir, 'dirty.txt')));
      assert(!vscode.workspace.textDocuments.some((x) => x.uri.fsPath === doc2.uri.fsPath && x.isDirty), 'the unsaved changes must be discarded');
      answer = undefined;

      // Deleting a link deletes the link only, and keeps unsaved changes in what it points to.
      fs.mkdirSync(path.join(tmpDir, 'target'));
      fs.writeFileSync(path.join(tmpDir, 'target', 't.txt'), 't');
      fs.symlinkSync('target', path.join(tmpDir, 'tlink'));
      const doc3 = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(tmpDir, 'target', 't.txt')));
      const ed3 = await vscode.window.showTextDocument(doc3);
      await ed3.edit((e) => e.insert(new vscode.Position(0, 0), 'keep '));
      answer = 'Delete';
      const linkAsks = asks.length;
      await run('delete', { abs: path.join(tmpDir, 'tlink'), store: docsNode.store, clip: 'docs', dir: true });
      assert(!fs.existsSync(path.join(tmpDir, 'tlink')) && fs.existsSync(path.join(tmpDir, 'target', 't.txt')));
      assert(!/unsaved/.test(asks[linkAsks].o.detail), 'the link has no unsaved files of its own');
      assert(doc3.isDirty && doc3.getText().startsWith('keep '), 'changes in the target must be kept');
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      answer = undefined;

      // The opened folder reached through a link to its parent is still protected (from delete and rename).
      const parentLink = path.join(path.dirname(path.dirname(app)), 'link-to-parent');
      fs.symlinkSync(path.dirname(app), parentLink);
      const viaLink = path.join(parentLink, path.basename(app));
      try {
        const before2 = asks.length;
        await run('delete', { abs: viaLink, store: docsNode.store, clip: viaLink, dir: true });
        assert.equal(asks.length, before2, 'no confirmation for the workspace folder through a link');
        assert.match(errs[errs.length - 1] || '', /opened folder/);
        const origBox2 = vscode.window.showInputBox;
        let boxes = 0;
        vscode.window.showInputBox = () => { boxes++; return Promise.resolve('x'); };
        try { await run('renameFile', { abs: viaLink, store: docsNode.store, clip: viaLink, dir: true }); } finally { vscode.window.showInputBox = origBox2; }
        assert.equal(boxes, 0, 'no rename of the workspace folder through a link');
        assert(fs.existsSync(app));
      } finally { fs.unlinkSync(parentLink); }

      // A link that points at the opened folder is only a link: deleting it is allowed and leaves the folder.
      const link = path.join(path.dirname(app), 'link-to-app');
      fs.symlinkSync(app, link);
      answer = 'Delete';
      await run('delete', { abs: link, store: docsNode.store, clip: link, dir: true });
      answer = undefined;
      assert(!fs.existsSync(link) && fs.existsSync(path.join(app, 'README.md')), 'only the link is deleted');

      // A workspace folder cannot be deleted.
      const before = asks.length;
      await run('delete', { abs: app, store: docsNode.store, clip: '.', dir: true });
      assert.equal(asks.length, before, 'no confirmation for a workspace folder');
      assert.match(errs[errs.length - 1] || '', /opened folder/);
      assert(fs.existsSync(app));
    } finally {
      vscode.window.showWarningMessage = origWarn;
      vscode.window.showErrorMessage = origErr;
      tree.isRemote = () => !!vscode.env.remoteName;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  // Sorting: the list and folder contents follow explorerClips.sort; current stays on top.
  {
    const cfg = () => vscode.workspace.getConfiguration('explorerClips');
    const names = async (n) => (await tree.getChildren(n)).map((x) => path.basename(x.abs));
    const appRoots = async () => (await tree.getChildren()).filter((x) => x.store.root === app).map((x) => x.clip);
    const srcNode = await root('src');
    fs.rmSync(path.join(app, 'src', 'new.js'), { force: true, maxRetries: 10, retryDelay: 100 }); // left by the watcher test
    // On Windows a folder emptied earlier can finish its delete later (a watcher held it), which
    // bumps the parent's mtime after it was set; so set the times until they stay put.
    const t0 = Math.floor(Date.now() / 1000);
    const stamps = [[['src', 'file10.js'], 300], [['src', 'file2.js'], 100], [['docs'], 200], [['README.md'], 50]];
    const off = () => stamps.filter(([p, ago]) => Math.abs(fs.statSync(path.join(app, ...p)).mtimeMs / 1000 - (t0 - ago)) > 1);
    for (let i = 0; ; i++) {
      for (const [p, ago] of stamps) fs.utimesSync(path.join(app, ...p), t0 - ago, t0 - ago);
      await sleep(500);
      if (!off().length) break;
      assert(i < 10, `mtimes did not stay set: ${JSON.stringify(off().map(([p, ago]) => [p.join('/'), fs.statSync(path.join(app, ...p)).mtimeMs / 1000 - t0, -ago]))}`);
    }
    const before = await appRoots();
    assert.equal(before[0], 'src'); // current

    const set = async (m) => { await cfg().update('sort', m, vscode.ConfigurationTarget.Global); await sleep(200); };
    await set('nameDesc');
    assert.deepEqual(await names(srcNode), ['api', 'file10.js', 'file2.js']);
    assert.deepEqual(await appRoots(), ['src', 'README.md', 'docs']);
    await set('nameAsc');
    assert.deepEqual(await appRoots(), ['src', 'docs', 'README.md']);
    await set('dateAsc');
    assert.deepEqual(await names(srcNode), ['api', 'file10.js', 'file2.js']);
    assert.deepEqual(await appRoots(), ['src', 'docs', 'README.md']);
    await set('dateDesc');
    assert.deepEqual(await names(srcNode), ['api', 'file2.js', 'file10.js']);

    // A folder goes by the newest file inside it, unless turned off. Reading the order repeatedly
    // is what the view does after each redraw.
    {
      const until = async (want, why) => {
        for (let i = 0; ; i++) {
          const got = await appRoots();
          if (JSON.stringify(got) === JSON.stringify(want)) return;
          assert(i < 50, `${why}: ${JSON.stringify(got)} ${JSON.stringify([...tree.newest.entries.values()].map((e) => [e.abs, e.value && e.value / 1000 - t0, e.own / 1000 - t0, e.pending, e.cost]))}`);
          await sleep(100);
        }
      };
      const deep = path.join(app, 'docs', 'zz', 'node_modules');
      fs.mkdirSync(deep, { recursive: true });
      const put = (p, ago) => { fs.writeFileSync(p, 'x'); fs.utimesSync(p, t0 - ago, t0 - ago); };
      put(path.join(deep, 'skipped.js'), 0);
      put(path.join(app, 'docs', 'zz', 'deep.txt'), 400);
      await run('refresh');
      await until(['src', 'README.md', 'docs'], 'old file inside');
      put(path.join(app, 'docs', 'zz', 'deep.txt'), 10);
      let redrawn = 0;
      const sub = tree.onDidChangeTreeData(() => { redrawn++; });
      await run('refresh');
      await appRoots();
      for (let i = 0; i < 50 && redrawn < 2; i++) await sleep(100);
      sub.dispose();
      assert(redrawn >= 2, 'the view is redrawn when the date is known');
      await until(['src', 'docs', 'README.md'], 'new file deep inside');
      fs.utimesSync(path.join(app, 'docs'), t0 - 200, t0 - 200);
      await cfg().update('sortFoldersByNewestFile', false, vscode.ConfigurationTarget.Global);
      await until(['src', 'README.md', 'docs'], 'turned off');
      await cfg().update('sortFoldersByNewestFile', undefined, vscode.ConfigurationTarget.Global);
      await until(['src', 'docs', 'README.md'], 'turned on again');
      // Saving in the editor counts at once.
      put(path.join(app, 'docs', 'zz', 'deep.txt'), 400);
      await run('refresh');
      await until(['src', 'README.md', 'docs'], 'old again');
      const doc = await vscode.workspace.openTextDocument(path.join(app, 'docs', 'zz', 'deep.txt'));
      const we = new vscode.WorkspaceEdit();
      we.insert(doc.uri, new vscode.Position(0, 0), 'y');
      await vscode.workspace.applyEdit(we);
      assert(await doc.save());
      await until(['src', 'docs', 'README.md'], 'saved in the editor');
      fs.rmSync(path.join(app, 'docs', 'zz'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      fs.utimesSync(path.join(app, 'docs'), t0 - 200, t0 - 200);
      await run('refresh');
      await until(['src', 'README.md', 'docs'], 'removed');
    }
    assert.deepEqual(await appRoots(), ['src', 'README.md', 'docs']);
    const { view: v } = await ext.activate();
    assert.equal(v.description, 'Newest first');
    // By date, a change inside an expanded folder redraws the whole tree (undefined), throttled.
    const evs = [];
    const sub2 = tree.onDidChangeTreeData((e) => evs.push(e));
    await tree.getChildren(srcNode); // starts watching src
    await sleep(500);
    for (let i = 0; i < 8; i++) { fs.appendFileSync(path.join(app, 'src', 'file10.js'), 'x'); await sleep(100); }
    for (let i = 0; i < 30 && !evs.length; i++) await sleep(100);
    sub2.dispose();
    assert(evs.length >= 1 && evs.includes(undefined), `expected a full redraw while writing, got ${evs.length}`);
    assert.deepEqual(await names(srcNode), ['api', 'file10.js', 'file2.js']);
    assert.deepEqual(saved(app), before, 'sorting must not change clips.json');

    // The Sort... picker writes the setting.
    const origPick = vscode.window.showQuickPick;
    vscode.window.showQuickPick = (items) => Promise.resolve(items.find((x) => x.m === 'nameAsc'));
    try { await run('sort'); } finally { vscode.window.showQuickPick = origPick; }
    await sleep(200);
    assert.equal(cfg().get('sort'), 'nameAsc');

    // Dragging in a sorted view moves nothing; it offers to switch to clip order.
    const keep = saved(app);
    const offered = [];
    const origInfo = vscode.window.showInformationMessage;
    const drag = async (answer) => {
      vscode.window.showInformationMessage = (m, ...b) => { offered.push(m); return Promise.resolve(answer ? b[0] : undefined); };
      try {
        const d3 = new vscode.DataTransfer();
        tree.handleDrag([await root('README.md')], d3);
        await tree.handleDrop(await root('docs'), d3);
      } finally { vscode.window.showInformationMessage = origInfo; }
      await sleep(200);
    };
    await drag(false);
    assert.equal(cfg().get('sort'), 'nameAsc');
    await drag(true);
    assert.equal(cfg().get('sort'), 'clip');
    assert.equal(offered.length, 2);
    assert.deepEqual(saved(app), keep, 'a drop in a sorted view must not reorder');
    assert.equal(v.description, undefined);
    assert.deepEqual(await appRoots(), saved(app));
    await cfg().update('sort', undefined, vscode.ConfigurationTarget.Global);
  }

  if (process.env.EC_PART !== 'main') await autoRefresh();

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
  // Left/Right move through the grid's images, from the grid and from VS Code's image view.
  // Real key presses need xdotool (installed on the Linux CI runner); elsewhere this part is skipped.
  let hasXdotool = false;
  try { require('child_process').execFileSync('xdotool', ['version'], { stdio: 'ignore' }); hasXdotool = true; } catch { /* not installed */ }
  if (!hasXdotool) console.log('SKIPPED: Left/Right key tests (xdotool not found)');
  else {
    const active = () => { const tab = vscode.window.tabGroups.activeTabGroup.activeTab; return tab && tab.input && tab.input.uri && path.basename(tab.input.uri.fsPath); };
    const shownIn = () => { const g = vscode.window.tabGroups.all.find((x) => x.viewColumn === gp.panel.viewColumn + 1); return g && g.activeTab && path.basename(g.activeTab.input.uri.fsPath); };
    const until = async (f, want) => { for (let i = 0; i < 40 && f() !== want; i++) await sleep(150); return f(); };
    const imgTab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((x) => x.input && x.input.uri && path.basename(x.input.uri.fsPath) === 'photo.jpg');
    assert(imgTab.input instanceof vscode.TabInputCustom && imgTab.input.viewType === 'imagePreview.previewEditor', 'image view is not the custom editor this relies on');
    await gp.onMessage({ type: 'step', dir: 1 }); // from the grid, focus stays there
    assert.equal(await until(shownIn, 'small.png'), 'small.png');
    assert.equal(gp.current, 'small.png');
    await gp.onMessage({ type: 'open', id: 'big.png', pin: false });
    await gp.show('big.png', { viewColumn: gp.panel.viewColumn + 1, preserveFocus: false }); // focus the image view
    assert.equal(await until(active, 'big.png'), 'big.png');
    for (let i = 0; i < 20 && !gallery.ctx; i++) await sleep(150);
    assert.equal(gallery.ctx, true);
    const key = (k) => require('child_process').execFileSync('xdotool', ['key', k]);
    key('Right'); assert.equal(await until(active, 'broken.png'), 'broken.png', 'Right did not move to the next image');
    const dbg = () => JSON.stringify({ ctx: gallery.ctx, active: active(), cur: gp.current, shown: [...gallery.shown.keys()].map((k) => path.basename(k)), groups: vscode.window.tabGroups.all.map((g) => [g.viewColumn, g.isActive, g.tabs.map((x) => x.label)]) });
    key('Left'); assert.equal(await until(active, 'big.png'), 'big.png', 'Left did not move back ' + dbg());
    key('Left'); await sleep(800); assert.equal(active(), 'big.png'); // first image: stays
    const groups = vscode.window.tabGroups.all.length;
    for (const k of ['Right', 'Right', 'Right']) { key(k); await sleep(400); }
    assert.equal(await until(active, 'photo.jpg'), 'photo.jpg');
    assert.equal(vscode.window.tabGroups.all.length, groups, 'stepping opened a new editor group');
    assert.equal(gp.current, 'photo.jpg');
    // Focus outside the editor area (the Explorer tree): Right is not taken over.
    await vscode.commands.executeCommand('workbench.explorer.fileView.focus');
    await sleep(500);
    key('Right'); await sleep(800);
    assert.equal(shownIn(), 'photo.jpg', 'Right was taken over while the Explorer had focus');
    // Held-down keys: no pile-up, ends on a listed image, one tab in the image group.
    await gp.show('big.png', { viewColumn: gp.panel.viewColumn + 1, preserveFocus: false });
    await until(active, 'big.png');
    for (let i = 0; i < 6; i++) key('Right');
    await sleep(2500);
    assert(gp.items.has(gp.current) && active() === path.basename(gp.current), `${active()} vs ${gp.current}`);
    const imgGroup = () => vscode.window.tabGroups.all.find((x) => x.viewColumn === gp.panel.viewColumn + 1);
    assert.equal(imgGroup().tabs.length, 1, JSON.stringify(imgGroup().tabs.map((x) => x.label)));
    // With preview tabs turned off, stepping still leaves one tab.
    await vscode.workspace.getConfiguration('workbench.editor').update('enablePreview', false, vscode.ConfigurationTarget.Global);
    await gp.show('big.png', { viewColumn: gp.panel.viewColumn + 1, preserveFocus: false });
    await until(active, 'big.png');
    for (const want of ['broken.png', 'huge.png', 'photo.jpg']) { key('Right'); assert.equal(await until(active, want), want); }
    await sleep(500);
    assert.deepEqual(imgGroup().tabs.map((x) => x.label), ['photo.jpg']);
    await vscode.workspace.getConfiguration('workbench.editor').update('enablePreview', undefined, vscode.ConfigurationTarget.Global);
    // Closing the tab forgets it: the same file opened another way is not ours.
    await vscode.window.tabGroups.close(imgGroup().tabs[0]);
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(img, 'photo.jpg')));
    await sleep(500);
    assert.equal(active(), 'photo.jpg');
    assert.equal(gallery.ctx, false, 'a reopened image was still treated as opened from the grid');
    // The current image leaves the list (subfolders turned off): highlight and keys let go.
    await gp.show('sub/deep.svg', { viewColumn: gp.panel.viewColumn + 1, preserveFocus: false });
    await until(active, 'deep.svg');
    assert.equal(gallery.ctx, true);
    await gp.onMessage({ type: 'recursive', value: false });
    assert.equal(gp.current, undefined);
    assert.equal(gallery.ctx, false);

    // An image not opened from a grid: the keys are not ours.
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(img, 'sub', 'deep.svg')));
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(app, 'src', 'file2.js')));
    await sleep(500);
    assert.equal(gallery.ctx, false);
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(img, 'sub', 'deep.svg')));
    await sleep(500);
    assert.equal(active(), 'deep.svg');
    assert.equal(gallery.ctx, false); // opened outside the grid
    key('Right'); await sleep(800);
    assert.equal(active(), 'deep.svg', 'Right acted on an image not opened from a grid');

  }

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
