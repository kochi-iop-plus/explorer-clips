// @ts-check
(function () {
  'use strict';
  // eslint-disable-next-line no-undef
  const vscode = acquireVsCodeApi();
  const S = JSON.parse(document.getElementById('strings').textContent);
  const $ = (id) => document.getElementById(id);
  const grid = $('grid'), status = $('status'), sub = $('sub'), size = $('size');
  $('subLabel').textContent = S.subfolders;
  $('sizeLabel').textContent = S.size;
  $('refresh').textContent = S.refresh;

  const state = Object.assign({ size: 160, scroll: 0 }, vscode.getState());
  let restored = false;
  let scrollTimer = 0;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { state.scroll = window.scrollY; vscode.setState(state); }, 150);
  });
  const applySize = () => { document.documentElement.style.setProperty('--tile', `${state.size}px`); size.value = String(state.size); };
  applySize();
  size.addEventListener('input', () => { state.size = Number(size.value); applySize(); vscode.setState(state); });
  sub.addEventListener('change', () => { status.textContent = S.loading; vscode.postMessage({ type: 'recursive', value: sub.checked }); });
  $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

  /** @type {Map<string, {el: HTMLElement, v: string, asked: boolean}>} */
  let tiles = new Map();
  let pending = [];
  let flushTimer = 0;
  const need = (id) => {
    pending.push(id);
    if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = 0; vscode.postMessage({ type: 'need', ids: pending }); pending = []; }, 30);
  };
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const id = /** @type {HTMLElement} */ (e.target).dataset.id;
      const tile = tiles.get(id);
      io.unobserve(e.target);
      if (tile && !tile.asked) { tile.asked = true; need(id); }
    }
  }, { rootMargin: '300px' });

  const human = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

  function makeTile(it) {
    const el = document.createElement('button');
    el.className = 'tile';
    el.dataset.id = it.id;
    el.setAttribute('role', 'listitem');
    el.title = `${it.id}\n${human(it.size)}`;
    const box = document.createElement('div');
    box.className = 'img';
    const cap = document.createElement('div');
    cap.className = 'name';
    cap.textContent = it.name;
    el.append(box, cap);
    if (it.dir) { const d = document.createElement('div'); d.className = 'dir'; d.textContent = it.dir; el.append(d); }
    el.addEventListener('click', (ev) => vscode.postMessage({ type: 'open', id: it.id, pin: ev.ctrlKey || ev.metaKey }));
    return el;
  }

  let current;
  const markCurrent = (scroll) => {
    for (const el of grid.querySelectorAll('.tile.current')) el.classList.remove('current');
    const t = current !== undefined && tiles.get(current);
    if (t) { t.el.classList.add('current'); if (scroll) t.el.scrollIntoView({ block: 'nearest' }); }
  };
  // Left/Right move through the images once one is open; the size slider keeps its own arrows.
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    if (current === undefined || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    if (ev.target instanceof HTMLInputElement) return;
    ev.preventDefault();
    vscode.postMessage({ type: 'step', dir: ev.key === 'ArrowRight' ? 1 : -1 });
  });

  window.addEventListener('message', ({ data: m }) => {
    if (m.type === 'current') { current = m.id; markCurrent(true); return; }
    if (m.type === 'list') {
      sub.checked = m.recursive;
      const next = new Map();
      const frag = document.createDocumentFragment();
      for (const it of m.items) {
        const old = tiles.get(it.id);
        // Keep a tile whose file has not changed, so its thumbnail stays.
        const t = old && old.v === it.v ? old : { el: makeTile(it), v: it.v, asked: false };
        next.set(it.id, t);
        frag.append(t.el);
        if (!t.asked) io.observe(t.el);
      }
      for (const [id, t] of tiles) if (!next.has(id)) io.unobserve(t.el);
      tiles = next;
      grid.replaceChildren(frag);
      current = m.current; // relisting does not move the scroll position
      markCurrent(false);
      const n = m.items.length;
      status.textContent = !n ? S.empty : m.truncated ? S.truncated : S.count.replace('{0}', String(n));
      grid.classList.toggle('none', !n);
      if (!restored) { restored = true; window.scrollTo(0, state.scroll || 0); }
    } else if (m.type === 'thumb') {
      const t = tiles.get(m.id);
      if (!t) return;
      const box = t.el.querySelector('.img');
      if (m.kind === 'icon') { box.classList.add('icon'); t.el.title += `\n${S.tooBig}`; return; }
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.src = m.src;
      img.addEventListener('error', () => { box.replaceChildren(); box.classList.add('icon'); });
      box.replaceChildren(img);
    }
  });

  status.textContent = S.loading;
  vscode.postMessage({ type: 'ready' });
})();
