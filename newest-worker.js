'use strict';
const { parentPort } = require('worker_threads');
const { scan } = require('./newest');

parentPort.on('message', ({ id, abs, exclude }) => {
  let result;
  try { result = scan(abs, exclude); } catch { result = { mtime: null, partial: true }; }
  parentPort.postMessage({ id, result });
});
