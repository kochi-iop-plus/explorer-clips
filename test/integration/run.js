'use strict';
const { runTests } = require('@vscode/test-electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ec-')));
  for (const d of ['my-app/src/api', 'my-app/docs', 'library/lib']) fs.mkdirSync(path.join(base, d), { recursive: true });
  for (const f of ['my-app/src/file2.js', 'my-app/src/file10.js', 'my-app/README.md', 'library/lib/index.js']) fs.writeFileSync(path.join(base, f), '');
  fs.writeFileSync(path.join(base, 'test.code-workspace'), JSON.stringify({ folders: [{ path: 'my-app' }, { path: 'library' }] }));
  await runTests({
    extensionDevelopmentPath: path.resolve(__dirname, '../..'),
    extensionTestsPath: path.join(__dirname, 'suite.js'),
    launchArgs: [path.join(base, 'test.code-workspace'), '--disable-workspace-trust', '--disable-gpu', '--disable-extensions', '--user-data-dir', path.join(base, 'u')],
  });
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
})().catch((e) => { console.error(e); process.exit(1); });
