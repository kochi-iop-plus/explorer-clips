'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan, Newest, Scanner } = require('../newest');

const T0 = 1700000000;
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-newest-'));
  for (const [p, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), 'x');
    fs.utimesSync(path.join(root, p), T0 + t, T0 + t);
  }
  return root;
}
const sec = (r) => (r.mtime === null ? null : r.mtime / 1000 - T0);
const clean = (t, ...dirs) => t.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));

test('scan: newest file at any depth, generated and excluded names left out', (t) => {
  const r = tree({ 'a.txt': 1, 'd/e/f.txt': 5, 'd/node_modules/x.js': 99, '.git/index': 99, 'd/skip.log': 98 });
  clean(t, r);
  assert.deepEqual([sec(scan(r, { '**/*.log': true })), scan(r, {}).partial], [5, false]);
  assert.equal(sec(scan(r, {})), 98);
});

test('scan: no files, or no folder, means its own date', (t) => {
  const r = tree({});
  clean(t, r);
  fs.mkdirSync(path.join(r, 'empty'));
  assert.deepEqual(scan(r, {}), { mtime: null, partial: false });
  assert.deepEqual(scan(path.join(r, 'missing'), {}), { mtime: null, partial: false });
});

test('scan: out of time is reported and uses no half answer', (t) => {
  const r = tree({ 'a.txt': 1 });
  clean(t, r);
  assert.deepEqual(scan(r, {}, 0), { mtime: null, partial: true });
});

test('scan: folder links inside are not followed, a linked root is', { skip: process.platform === 'win32' }, (t) => {
  const out = tree({ 'new.txt': 50 });
  const r = tree({ 'a.txt': 1 });
  clean(t, r, out);
  fs.symlinkSync(out, path.join(r, 'link'));
  fs.symlinkSync(r, path.join(r, 'loop'));
  assert.equal(sec(scan(r, {})), 1);
  assert.equal(sec(scan(path.join(r, 'link'), {})), 50);
});

const settle = () => new Promise((r) => setTimeout(r, 20));
function fake(answers) {
  const f = { now: 1000, runs: [], redraws: 0 };
  f.n = new Newest(async (abs) => { f.runs.push(abs); const a = answers[abs]; return typeof a === 'function' ? a() : a; }, () => { f.redraws++; }, () => f.now);
  return f;
}
const A = path.resolve('/w/a'), B = path.resolve('/w/b');

test('Newest: own date first, then one redraw with the real ones, then cached', async () => {
  const f = fake({ [A]: { mtime: 50, partial: false }, [B]: { mtime: null, partial: false } });
  assert.deepEqual([f.n.get(A, 10), f.n.get(B, 20)], [10, 20]);
  await settle();
  assert.equal(f.redraws, 1);
  assert.deepEqual([f.n.get(A, 10), f.n.get(B, 20)], [50, 20]);
  await settle();
  assert.deepEqual(f.runs, [A, B]);
  f.now += 10001;
  f.n.get(A, 10);
  await settle();
  assert.equal(f.runs.length, 3);
  assert.equal(f.redraws, 1, 'same answer, no redraw');
});

test('Newest: slow folders are looked at less often; refresh looks again', async () => {
  const f = fake({});
  f.n.run = async (abs) => { f.runs.push(abs); f.now += 6000; return { mtime: 7, partial: true }; };
  f.n.get(A, 1); await settle();
  f.now += 60000; f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 1);
  f.n.expire(); f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 2);
});

test('Newest: a write counts at once, also while looking, but not in skipped places', async () => {
  let done;
  const f = fake({ [A]: () => new Promise((r) => { done = r; }) });
  f.n.get(A, 1); await settle();
  f.n.touch(path.join(A, 'x', 'f.txt'), 80);
  f.n.touch(path.join(A, 'node_modules', 'f.js'), 90);
  f.n.touch(path.resolve('/w/ab/f.txt'), 95);
  done({ mtime: 40, partial: false }); await settle();
  assert.equal(f.n.get(A, 1), 80);
});

test('Newest: after a removal it looks again and can go back in time', async () => {
  const ans = { [A]: { mtime: 50, partial: false } };
  const f = fake(ans);
  f.n.get(A, 1); await settle();
  assert.equal(f.n.get(A, 1), 50);
  ans[A] = { mtime: 30, partial: false };
  f.n.removed(path.join(A, 'f.txt'));
  f.n.get(A, 1); await settle();
  assert.equal(f.n.get(A, 1), 30);
});

test('Newest: new exclusions look again; a failing run falls back to the own date', async () => {
  const f = fake({ [A]: { mtime: 50, partial: false }, [B]: () => { throw new Error('x'); } });
  f.n.get(A, 1, {}); f.n.get(B, 2, {}); await settle();
  f.n.get(A, 1, { '*.log': true }); await settle();
  assert.deepEqual(f.runs, [A, B, A]);
  assert.equal(f.n.get(B, 2, {}), 2);
});

test('Newest: cancel drops what is waiting, and it can be asked for again', async () => {
  let done;
  const f = fake({ [A]: () => new Promise((r) => { done = r; }), [B]: { mtime: 5, partial: false } });
  f.n.get(A, 1); f.n.get(B, 1);
  f.n.cancel();
  done({ mtime: 1, partial: false }); await settle();
  assert.deepEqual(f.runs, [A]);
  f.n.get(B, 1); await settle();
  assert.deepEqual(f.runs, [A, B]);
});

test('Scanner: answers from a worker thread', async (t) => {
  const r = tree({ 'd/a.txt': 3 });
  const s = new Scanner();
  clean(t, r);
  t.after(() => s.dispose());
  assert.equal(sec(await s.run(r, {})), 3);
});

test('Newest with Scanner: settings objects, which are proxies, reach the worker', async (t) => {
  const r = tree({ 'a.txt': 3, 'b.log': 9 });
  const s = new Scanner();
  clean(t, r);
  t.after(() => s.dispose());
  const n = await new Promise((res) => { const x = new Newest((a, e) => s.run(a, e), () => res(x)); x.get(r, 1, new Proxy({ '*.log': true }, {})); });
  assert.equal(n.get(r, 1, new Proxy({ '*.log': true }, {})), (T0 + 3) * 1000);
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Real clock; each look takes ms.
function real(ms, answer) {
  const f = { runs: 0, redraws: 0 };
  f.n = new Newest(async () => { f.runs++; const a = answer(); await wait(ms); return a; }, () => { f.redraws++; f.n.get(A, 1); });
  return f;
}

test('Newest: a removal right after a look is looked at later, without another redraw', async () => {
  let m = 50;
  const f = real(20, () => ({ mtime: m, partial: false }));
  f.n.get(A, 1); await wait(60);
  m = 30;
  f.n.removed(path.join(A, 'f'));
  assert.equal(f.n.get(A, 1), 50);
  await wait(900);
  assert.deepEqual([f.runs, f.n.get(A, 1), f.redraws], [2, 30, 2]);
});

test('Newest: a removal or refresh while looking is not lost', async () => {
  for (const how of ['removed', 'expire']) {
    let m = 50;
    const f = real(20, () => ({ mtime: m, partial: false }));
    f.n.get(A, 1); await wait(5);
    m = 30;
    f.n.touch(path.join(A, 'f'), 70);
    f.n[how](path.join(A, 'f'));
    f.n.get(A, 1);
    await wait(900);
    assert.deepEqual([how, f.runs, f.n.get(A, 1)], [how, 2, 30]);
  }
});

test('Newest: partial answers keep a newer known date, but not after a removal or refresh', async () => {
  const f = fake({ [A]: { mtime: 20, partial: true } });
  f.n.get(A, 1); await settle();
  f.n.touch(path.join(A, 'f'), 90);
  f.n.recheck(); f.n.get(A, 1); await settle();
  assert.equal(f.n.get(A, 1), 90);
  f.n.expire(); f.n.get(A, 1); await settle();
  assert.equal(f.n.get(A, 1), 20);
});

test('Newest: routine looks stay near 5% in total, however many folders', async () => {
  const f = fake({});
  let busy = 0;
  f.n.run = async () => { f.now += 2000; busy += 2000; return { mtime: 1, partial: false }; };
  const dirs = Array.from({ length: 40 }, (_, i) => path.resolve('/w', String(i)));
  dirs.forEach((d) => f.n.get(d, 1)); await settle();
  const t0 = f.now;
  busy = 0;
  for (let i = 0; i < 500; i++) { f.now += 10000; dirs.forEach((d) => f.n.get(d, 1)); await new Promise(setImmediate); }
  assert(busy > 0 && busy / (f.now - t0) < 0.08, String(busy / (f.now - t0)));
});

test('Newest: a new folder makes the folders above it look again; many folders stay cheap', async () => {
  const f = fake({ [A]: { mtime: 5, partial: false } });
  f.n.get(A, 1); await settle();
  f.n.added(path.join(A, 'sub'));
  f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 2);
  for (let i = 0; i < 2000; i++) f.n.entries.set(path.resolve('/x', String(i)), {});
  const t = Date.now();
  for (let i = 0; i < 2000; i++) f.n.touch(path.join(A, 'b', String(i)), i);
  assert(Date.now() - t < 500);
});

test('Scanner: a stuck disk call is given up on, and the next folder is answered', async (t) => {
  const r = tree({ 'a.txt': 3 });
  const w = path.join(r, 'w.js'); // hangs on the folder named stuck
  fs.writeFileSync(w, `const { parentPort } = require('worker_threads');
parentPort.on('message', ({ id, abs }) => { if (abs === 'stuck') for (;;); parentPort.postMessage({ id, result: { mtime: 7, partial: false } }); });`);
  const s = new Scanner(1000, w);
  clean(t, r);
  t.after(() => s.dispose());
  await assert.rejects(s.run('stuck', {}), (e) => e.blocked === true);
  assert.deepEqual(await s.run('ok', {}), { mtime: 7, partial: false });
});

test('Newest: a blocked folder is not tried again until refresh', async () => {
  const f = fake({ [A]: () => { throw Object.assign(new Error('stuck'), { blocked: true }); } });
  f.n.get(A, 1); await settle();
  f.now += 1e6; f.n.recheck(); f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 1);
  f.n.expire(); f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 2);
});

test('Newest: a folder made again does not keep its old date', async () => {
  const D = path.join(A, 'dist');
  const ans = { [D]: { mtime: 50, partial: false }, [path.join(D, 'x')]: { mtime: 40, partial: false } };
  const f = fake(ans);
  f.n.get(D, 10); f.n.get(path.join(D, 'x'), 10); await settle();
  assert.equal(f.n.get(D, 10), 50);
  ans[D] = { mtime: 999, partial: false };
  f.n.removed(D); f.n.added(D);
  assert.deepEqual([f.n.get(D, 900), f.n.get(path.join(D, 'x'), 900)], [900, 900]);
  await settle();
  assert.equal(f.n.get(D, 900), 999);
});

test('Newest: a computer that slept during a look does not stop later ones', async () => {
  const f = fake({});
  let step = 8 * 3600e3;
  f.n.run = async (abs) => { f.runs.push(abs); f.now += step; step = 1; return { mtime: 5, partial: false }; };
  f.n.get(A, 1); await settle();
  f.now += 300e3; f.n.get(A, 1); await settle();
  assert.equal(f.runs.length, 2);
});

test('Scanner: an answer held up by this thread being busy still counts', async (t) => {
  const r = tree({ 'a.txt': 3 });
  const s = new Scanner(400);
  clean(t, r);
  t.after(() => s.dispose());
  await s.run(r, {});
  const p = s.run(r, {});
  await new Promise(setImmediate);
  const end = Date.now() + 700;
  while (Date.now() < end); // busy
  assert.equal(sec(await p), 3);
});

test('scan: the time limit holds inside one slow folder', (t) => {
  const r = tree(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${i}.txt`, i])));
  clean(t, r);
  const stat = fs.statSync;
  t.mock.method(fs, 'statSync', (...a) => { const end = Date.now() + 10; while (Date.now() < end); return stat(...a); });
  const t0 = Date.now();
  const got = scan(r, {}, 100);
  assert(got.partial && got.mtime !== null, 'falls back to folder dates');
  assert(Date.now() - t0 < 400);
});

test('Newest: poll finds unreported changes, not too often, and lets no folder wait for ever', async () => {
  const ans = { [A]: { mtime: 50, partial: false }, [B]: { mtime: 10, partial: false } };
  const f = fake(ans);
  f.n.get(A, 1); f.n.get(B, 1); await settle();
  const r0 = f.redraws;
  f.now += 5000; f.n.poll([A, B]); await settle();
  assert.equal(f.runs.length, 2, 'too early');
  ans[B] = { mtime: 90, partial: false };
  f.now += 10000; f.n.poll([A, B, B, path.resolve('/w/never-asked')]); await settle();
  assert.deepEqual([f.runs.length, f.redraws - r0, f.n.peek(B)], [4, 1, 90]);
  // Known to be out of date: does not wait for its turn.
  f.now += 5000; f.n.removed(path.join(A, 'x')); f.n.poll([A, B]); await settle();
  assert.deepEqual(f.runs.slice(4), [A]);
  assert.deepEqual([f.n.counts(path.join(A, 'x', 'y')), f.n.counts(path.join(A, 'node_modules', 'y')), f.n.counts(path.resolve('/z'))], [true, false, false]);
});

test('Newest: polling many slow folders stays near 5% in total and reaches all of them', async () => {
  const f = fake({});
  let busy = 0;
  f.n.run = async (abs) => { f.runs.push(abs); f.now += 2000; busy += 2000; return { mtime: 1, partial: false }; };
  const dirs = Array.from({ length: 20 }, (_, i) => path.resolve('/w', String(i)));
  dirs.forEach((d) => f.n.get(d, 1)); await settle();
  f.runs.length = busy = 0;
  const t0 = f.now;
  for (let i = 0; i < 1000; i++) { f.now += 5000; f.n.removed(path.join(dirs[0], 'x')); f.n.poll(dirs); for (let j = 0; j < 4; j++) await new Promise(setImmediate); }
  assert(busy / (f.now - t0) < 0.12, String(busy / (f.now - t0))); // 5% routine, 5% for the one that keeps changing
  assert.equal(new Set(f.runs).size, 20);
});

test('Newest: a folder known to have changed does not wait for the rest after routine looks; others do', async () => {
  const f = fake({});
  f.n.run = async (abs) => { f.runs.push(abs); f.now += 2000; return { mtime: 1, partial: false }; };
  const dirs = Array.from({ length: 10 }, (_, i) => path.resolve('/w', String(i)));
  dirs.forEach((d) => f.n.get(d, 1)); await settle();
  f.now += 200000; dirs.forEach((d) => f.n.get(d, 1)); await settle(); // routine: a long rest follows
  f.now += 100000;
  f.runs.length = 0;
  f.n.poll(dirs); await settle();
  assert.deepEqual(f.runs, []);
  f.n.flood(path.join(dirs[3], 'x', 'y'), true);
  f.n.poll(dirs); await settle();
  assert.deepEqual(f.runs, [dirs[3]]);
});
