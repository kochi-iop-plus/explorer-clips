'use strict';
// Image work that does not need VS Code: probing headers, deciding how to show a file,
// decoding, downscaling, EXIF orientation and encoding. Used by the worker and the tests.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GEN = 1; // bump when the output changes, so old cache entries are no longer used
const MAX_EDGE = 512; // longest edge of a generated thumbnail
const MAX_PIXELS = 40e6; // larger images are not decoded (pngjs/jpeg-js hold them whole in memory)
const SMALL_BYTES = 200 * 1024; // small files are shown as they are...
const SMALL_PIXELS = 4e6; // ...unless their pixel count is large
const MAX_ORIGINAL_BYTES = 30 * 1024 * 1024; // above this, a file we cannot shrink gets an icon
const PROBE_BYTES = 512 * 1024;

const DECODABLE = new Set(['.png', '.jpg', '.jpeg']);
const BROWSER_ONLY = new Set(['.gif', '.webp', '.bmp', '.svg', '.ico', '.avif']);
const IMAGE_EXTS = new Set([...DECODABLE, ...BROWSER_ONLY]);
const isImage = (name) => IMAGE_EXTS.has(path.extname(name).toLowerCase());

// Width, height and the facts that decide how a PNG or JPEG is handled, from its first bytes.
function probe(buf) {
  if (buf.length >= 26 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), interlaced: buf[28] === 1 };
  }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const info = { type: 'jpeg', orientation: 1, components: 3 };
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) break; // end of image, start of scan
    const len = buf.readUInt16BE(i + 2);
    const seg = i + 4;
    if (m === 0xe1 && seg + len - 2 <= buf.length && buf.toString('latin1', seg, seg + 6) === 'Exif\0\0') {
      info.orientation = exifOrientation(buf.subarray(seg + 6, seg + len - 2));
    }
    // SOF0-15 except DHT (C4), JPG (C8) and DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && seg + 6 <= buf.length) {
      info.height = buf.readUInt16BE(seg + 1);
      info.width = buf.readUInt16BE(seg + 3);
      info.components = buf[seg + 5];
      return info;
    }
    i = seg + len - 2;
  }
  return null;
}

// Orientation tag (0x0112) of the first IFD in a TIFF block; 1 when absent or malformed.
function exifOrientation(t) {
  try {
    const le = t.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    const ifd = u32(4);
    const n = u16(ifd);
    for (let k = 0; k < n; k++) {
      const e = ifd + 2 + k * 12;
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
    }
  } catch { /* fall through */ }
  return 1;
}

// 'thumb' (generate one), 'original' (let the browser show the file) or 'icon' (show nothing).
function plan(ext, bytes, info) {
  ext = ext.toLowerCase();
  if (!DECODABLE.has(ext)) return bytes <= MAX_ORIGINAL_BYTES ? 'original' : 'icon';
  if (!info || !info.width || !info.height) return bytes <= MAX_ORIGINAL_BYTES ? 'original' : 'icon';
  // pngjs inflates interlaced data without a size limit, so a small file can expand to gigabytes.
  // The browser decodes these safely; they are rare (matplotlib does not interlace).
  if (info.interlaced) return bytes <= MAX_ORIGINAL_BYTES && info.width * info.height <= MAX_PIXELS ? 'original' : 'icon';
  const px = info.width * info.height;
  if (px > MAX_PIXELS) return 'icon';
  if (bytes < SMALL_BYTES && px <= SMALL_PIXELS) return 'original';
  if (info.type === 'jpeg' && info.components !== 3 && info.components !== 1) return 'original'; // CMYK: browsers get the colours right
  return 'thumb';
}

function cacheKey(abs, size, mtimeMs) {
  return crypto.createHash('sha1').update(JSON.stringify([GEN, MAX_EDGE, abs, size, mtimeMs])).digest('hex');
}

function fit(w, h, max = MAX_EDGE) {
  const s = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

// Area-average downscale of RGBA pixels, weighting colour by alpha so edges do not darken.
function downscale(src, sw, sh, dw, dh) {
  if (dw === sw && dh === sh) return Buffer.from(src.buffer, src.byteOffset, src.length);
  const acc = new Float64Array(dw * 5); // r*a, g*a, b*a, a, count per destination column
  const out = Buffer.alloc(dw * dh * 4);
  const col = new Int32Array(sw);
  for (let x = 0; x < sw; x++) col[x] = Math.min(dw - 1, Math.floor((x * dw) / sw));
  let dy = 0;
  for (let y = 0; y < sh; y++) {
    const ty = Math.min(dh - 1, Math.floor((y * dh) / sh));
    if (ty !== dy) { flush(dy); dy = ty; }
    let p = y * sw * 4;
    for (let x = 0; x < sw; x++, p += 4) {
      const a = src[p + 3];
      const q = col[x] * 5;
      acc[q] += src[p] * a; acc[q + 1] += src[p + 1] * a; acc[q + 2] += src[p + 2] * a; acc[q + 3] += a; acc[q + 4]++;
    }
  }
  flush(dy);
  return out;

  function flush(row) {
    let o = row * dw * 4;
    for (let q = 0; q < dw * 5; q += 5, o += 4) {
      const a = acc[q + 3];
      if (a > 0) { out[o] = Math.round(acc[q] / a); out[o + 1] = Math.round(acc[q + 1] / a); out[o + 2] = Math.round(acc[q + 2] / a); }
      out[o + 3] = acc[q + 4] ? Math.round(a / acc[q + 4]) : 0;
    }
    acc.fill(0);
  }
}

// Applies EXIF orientation 1-8 so the thumbnail looks the way browsers show the original.
function orient(px, w, h, o) {
  if (o === 1 || !o) return { data: px, width: w, height: h };
  const swap = o >= 5;
  const W = swap ? h : w, H = swap ? w : h;
  const out = Buffer.alloc(px.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let X, Y;
      switch (o) {
        case 2: X = w - 1 - x; Y = y; break;
        case 3: X = w - 1 - x; Y = h - 1 - y; break;
        case 4: X = x; Y = h - 1 - y; break;
        case 5: X = y; Y = x; break;
        case 6: X = h - 1 - y; Y = x; break;
        case 7: X = h - 1 - y; Y = w - 1 - x; break;
        default: X = y; Y = w - 1 - x; break; // 8
      }
      px.copy(out, (Y * W + X) * 4, (y * w + x) * 4, (y * w + x) * 4 + 4);
    }
  }
  return { data: out, width: W, height: H };
}

function decode(buf, type) {
  if (type === 'png') {
    const { PNG } = require('pngjs');
    const img = PNG.sync.read(buf); // 16-bit, palette, grey and interlaced all come out as 8-bit RGBA
    return { data: img.data, width: img.width, height: img.height };
  }
  const jpeg = require('jpeg-js');
  return jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6 + 1, maxMemoryUsageInMB: 1024 });
}

// Decodes one file and writes `<outBase>.jpg`, or `.png` when it has transparency. Returns the path.
function makeThumb(abs, outBase, info) {
  const img = decode(fs.readFileSync(abs), info.type);
  const [dw, dh] = fit(img.width, img.height);
  const small = downscale(img.data, img.width, img.height, dw, dh);
  const r = orient(small, dw, dh, info.orientation);
  let alpha = false;
  for (let i = 3; i < r.data.length; i += 4) if (r.data[i] < 255) { alpha = true; break; }
  let out, file;
  if (alpha) {
    const { PNG } = require('pngjs');
    out = PNG.sync.write({ width: r.width, height: r.height, data: r.data });
    file = `${outBase}.png`;
  } else {
    out = require('jpeg-js').encode({ width: r.width, height: r.height, data: r.data }, 80).data;
    file = `${outBase}.jpg`;
  }
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file);
  return file;
}

// Reads enough of the file for probe(); JPEGs with large metadata before the frame are read further.
async function readHead(abs) {
  const fh = await fs.promises.open(abs, 'r');
  try {
    for (let n = PROBE_BYTES; ; n *= 4) {
      const buf = Buffer.alloc(n);
      const { bytesRead } = await fh.read(buf, 0, n, 0);
      const head = buf.subarray(0, bytesRead);
      if (bytesRead < n || n >= 8 * PROBE_BYTES || probe(head) || head[0] !== 0xff || head[1] !== 0xd8) return head;
    }
  } finally { await fh.close(); }
}

module.exports = { GEN, MAX_EDGE, MAX_PIXELS, MAX_ORIGINAL_BYTES, IMAGE_EXTS, isImage, probe, exifOrientation, plan, cacheKey, fit, downscale, orient, decode, makeThumb, readHead };
