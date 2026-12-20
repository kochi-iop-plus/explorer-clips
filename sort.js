'use strict';
// Sort orders for Clips. No VS Code dependency, so it can be tested with node:test.

const MODES = ['clip', 'nameAsc', 'nameDesc', 'dateAsc', 'dateDesc'];
const DEFAULT = 'clip';

const mode = (m) => (MODES.includes(m) ? m : DEFAULT);
const byDate = (m) => m === 'dateAsc' || m === 'dateDesc';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Items: { label, mtime (ms, or undefined when unknown), dir }.
// Ties, and items without a date, fall back to the name; undated items go last.
function compare(m, a, b) {
  const name = collator.compare(a.label, b.label);
  if (byDate(m)) {
    const ua = a.mtime === undefined, ub = b.mtime === undefined;
    if (ua || ub) return ua - ub || name;
    return (m === 'dateAsc' ? a.mtime - b.mtime : b.mtime - a.mtime) || name;
  }
  return m === 'nameDesc' ? -name : name;
}

// The Clips list: the current item first, then the saved order (clip) or the chosen order.
function sortRoots(m, items) {
  m = mode(m);
  const rest = items.filter((x) => !x.current);
  if (m !== 'clip') rest.sort((a, b) => compare(m, a, b));
  return [...items.filter((x) => x.current), ...rest];
}

// Folder contents: folders first, like the Explorer. "clip" has no saved order here, so it is by name.
function sortChildren(m, items) {
  m = mode(m);
  const k = m === 'clip' ? 'nameAsc' : m;
  return [...items].sort((a, b) => b.dir - a.dir || compare(k, a, b));
}

module.exports = { MODES, DEFAULT, mode, byDate, compare, sortRoots, sortChildren };
