'use strict';
// Runs in a worker thread so decoding never blocks the extension host.
const { parentPort } = require('worker_threads');
const { makeThumb } = require('./thumbs');

parentPort.on('message', ({ id, abs, outBase, info }) => {
  try {
    parentPort.postMessage({ id, file: makeThumb(abs, outBase, info) });
  } catch (e) {
    parentPort.postMessage({ id, error: String((e && e.message) || e) });
  }
});
