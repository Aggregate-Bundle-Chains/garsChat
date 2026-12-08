#!/usr/bin/env node
/**
 * Regenerates the web cat-face rasters from brand-assets/cat-face.svg.
 *
 * Renders with headless Edge or Chrome, then downscales in-process (no dependencies).
 * PNG encode/decode and the browser screenshot follow scripts/make-icons.mjs in the
 * desktop repo. Full-bleed icons keep the source composition. The maskable icon wraps
 * the cloud and cat-face in a transform that centres them inside the 80% safe circle.
 *
 *   node scripts/make-web-icons.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svgPath = path.join(root, 'brand-assets', 'cat-face.svg');
const assetsDir = path.join(root, 'client', 'public', 'assets');
const MASTER = 1024;
const MASKABLE = 512;
const SAFE_AIM = 0.38;
const SAFE_LIMIT = 0.4;
const BACKGROUND = [0x1c, 0x38, 0x59];
const FULL_BLEED = [
  ['logo-dark.png', 1024],
  ['apple-touch-icon-180x180.png', 180],
  ['icon-192x192.png', 192],
  ['favicon-32x32.png', 32],
  ['favicon-16x16.png', 16],
];

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(filter, row, prev, bpp) {
  if (filter === 0) return;
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prev[i];
    const ul = i >= bpp ? prev[i - bpp] : 0;
    let add = 0;
    if (filter === 1) add = left;
    else if (filter === 2) add = up;
    else if (filter === 3) add = (left + up) >> 1;
    else if (filter === 4) add = paeth(left, up, ul);
    else throw new Error(`unsupported PNG filter ${filter}`);
    row[i] = (row[i] + add) & 255;
  }
}

function decodePng(buf) {
  const { width, height } = pngSize(buf);
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(
      `unsupported PNG (depth ${bitDepth}, color ${colorType}, interlace ${interlace})`,
    );
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1))
    throw new Error('PNG pixel data has an unexpected length');
  const rgba = Buffer.alloc(width * height * 4);
  let src = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = Buffer.from(raw.subarray(src, src + stride));
    src += stride;
    unfilter(filter, row, prev, channels);
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * 4;
      const si = x * channels;
      rgba[di] = row[si];
      rgba[di + 1] = row[si + 1];
      rgba[di + 2] = row[si + 2];
      rgba[di + 3] = channels === 4 ? row[si + 3] : 255;
    }
    prev = row;
  }
  return { width, height, rgba };
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    rgba.copy(raw, row + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function resizeArea(src, sw, sh, dw, dh) {
  const dst = Buffer.alloc(dw * dh * 4);
  const xScale = sw / dw;
  const yScale = sh / dh;
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
  for (let y = 0; y < dh; y++) {
    const y0 = y * yScale;
    const y1 = (y + 1) * yScale;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(sh, Math.ceil(y1)) - 1;
    for (let x = 0; x < dw; x++) {
      const x0 = x * xScale;
      const x1 = (x + 1) * xScale;
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(sw, Math.ceil(x1)) - 1;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let iy = iy0; iy <= iy1; iy++) {
        const wy = Math.min(iy + 1, y1) - Math.max(iy, y0);
        if (wy <= 0) continue;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = Math.min(ix + 1, x1) - Math.max(ix, x0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const si = (iy * sw + ix) * 4;
          r += src[si] * w;
          g += src[si + 1] * w;
          b += src[si + 2] * w;
          a += src[si + 3] * w;
          weight += w;
        }
      }
      const di = (y * dw + x) * 4;
      const inv = weight === 0 ? 0 : 1 / weight;
      dst[di] = clamp(r * inv);
      dst[di + 1] = clamp(g * inv);
      dst[di + 2] = clamp(b * inv);
      dst[di + 3] = clamp(a * inv);
    }
  }
  return dst;
}

function browserCandidates() {
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env['ProgramFiles(x86)'];
  const localAppData = process.env.LOCALAPPDATA;
  const names = [
    'Microsoft\\Edge\\Application\\msedge.exe',
    'Google\\Chrome\\Application\\chrome.exe',
  ];
  const roots = [programFiles, programFilesX86, localAppData].filter(Boolean);
  const candidates = [];
  for (const base of roots) {
    for (const name of names) candidates.push(path.join(base, name));
  }
  candidates.push(
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );
  return candidates.filter((candidate) => existsSync(candidate));
}

function findBrowsers() {
  const found = browserCandidates();
  if (found.length === 0) {
    throw new Error('Headless render needs Microsoft Edge or Google Chrome. Neither was found.');
  }
  return found;
}

function readStablePng(file) {
  if (!existsSync(file)) return null;
  const buf = readFileSync(file);
  if (buf.length < 32 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return buf;
}

async function renderSvg(browser, svgText, size) {
  // Keep the temp dir on a path without spaces so the browser screenshot flag is unambiguous.
  const dir = await mkdtemp(path.join(root, 'scripts', '.web-icon-render-'));
  const htmlPath = path.join(dir, 'render.html');
  const shotPath = path.join(dir, 'shot.png');
  const profile = path.join(dir, 'profile');
  try {
    const sized = svgText
      .replace(/\swidth="[^"]*"/, ` width="${size}"`)
      .replace(/\sheight="[^"]*"/, ` height="${size}"`);
    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; overflow: hidden; background: #1C3859; }
  svg { display: block; width: ${size}px; height: ${size}px; }
</style>
</head>
<body>
${sized}
</body>
</html>
`;
    await writeFile(htmlPath, html);
    const shotArg = shotPath.replaceAll('\\', '/');
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--allow-file-access-from-files',
      `--user-data-dir=${profile}`,
      `--window-size=${size},${size}`,
      '--default-background-color=FF1C3859',
      `--screenshot=${shotArg}`,
      pathToFileURL(htmlPath).href,
    ];
    const child = spawn(browser, args, {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    const png = await new Promise((resolve, reject) => {
      let last = null;
      let settled = false;
      const stop = () => {
        clearInterval(poll);
        clearTimeout(timer);
      };
      // Edge keeps the profile locked until the process actually exits.
      const afterExit = (done) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          done();
          return;
        }
        const killTimer = setTimeout(done, 2000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          done();
        });
        child.kill();
      };
      const succeed = (buf) => {
        if (settled) return;
        settled = true;
        stop();
        let finished = false;
        afterExit(() => {
          if (finished) return;
          finished = true;
          resolve(buf);
        });
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        stop();
        let finished = false;
        afterExit(() => {
          if (finished) return;
          finished = true;
          reject(err);
        });
      };
      const timer = setTimeout(() => {
        fail(new Error(`browser screenshot timed out\n${stderr}`));
      }, 45_000);
      const poll = setInterval(() => {
        const candidates = [shotPath, path.join(dir, 'screenshot.png')];
        for (const candidate of candidates) {
          let buf;
          try {
            buf = readStablePng(candidate);
          } catch {
            continue;
          }
          if (!buf) continue;
          if (last && last.length === buf.length && last.equals(buf)) {
            succeed(buf);
            return;
          }
          last = buf;
        }
      }, 250);
      child.on('error', (err) => fail(err));
    });
    return png;
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`temp cleanup failed: ${err instanceof Error ? err.message : err}`);
    }
  }
}

function cropTopLeft(rgba, sw, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  const rowBytes = dw * 4;
  for (let y = 0; y < dh; y++) {
    const start = y * sw * 4;
    rgba.copy(out, y * rowBytes, start, start + rowBytes);
  }
  return out;
}

function toMaster(png) {
  const decoded = decodePng(png);
  if (decoded.width === MASTER && decoded.height === MASTER) return { png, decoded };
  if (decoded.width === decoded.height && decoded.width > MASTER) {
    const rgba = resizeArea(decoded.rgba, decoded.width, decoded.height, MASTER, MASTER);
    const scaled = encodePng(MASTER, MASTER, rgba);
    return { png: scaled, decoded: { width: MASTER, height: MASTER, rgba } };
  }
  const slop = 40;
  if (
    decoded.width >= MASTER &&
    decoded.height >= MASTER &&
    decoded.width - MASTER < slop &&
    decoded.height - MASTER < slop
  ) {
    const rgba = cropTopLeft(decoded.rgba, decoded.width, MASTER, MASTER);
    const cropped = encodePng(MASTER, MASTER, rgba);
    return { png: cropped, decoded: { width: MASTER, height: MASTER, rgba } };
  }
  throw new Error(`screenshot is ${decoded.width}x${decoded.height}, expected ${MASTER}x${MASTER}`);
}

async function renderMaster(svgText) {
  let lastError;
  for (const browser of findBrowsers()) {
    try {
      console.log(`rendering ${MASTER}x${MASTER} with ${browser}`);
      const shot = await renderSvg(browser, svgText, MASTER);
      return toMaster(shot);
    } catch (err) {
      lastError = err;
      console.error(`${browser}: ${err instanceof Error ? err.message : err}`);
    }
  }
  throw lastError;
}

function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/** Roots of the cubic Bézier derivative in t, used for the exact axis-aligned bbox. */
function derivativeRoots(p0, p1, p2, p3) {
  const a = p1 - p0;
  const b = p2 - p1;
  const c = p3 - p2;
  const qa = a - 2 * b + c;
  const qb = 2 * (b - a);
  const qc = a;
  const eps = 1e-12;
  if (Math.abs(qa) < eps) {
    if (Math.abs(qb) < eps) return [];
    return [-qc / qb];
  }
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return [];
  const root = Math.sqrt(disc);
  return [(-qb + root) / (2 * qa), (-qb - root) / (2 * qa)];
}

function readViewSize(svg) {
  const match = svg.match(/viewBox="\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*"/);
  if (!match) throw new Error('cat-face SVG viewBox is not a square starting at 0 0');
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0) || width !== height)
    throw new Error(`viewBox is ${width}x${height}, expected a square`);
  return width;
}

function element(svg, id, kind) {
  const pattern =
    kind === 'path'
      ? new RegExp(`<path\\b[^>]*\\bid="${id}"[^>]*/>`)
      : new RegExp(`<g\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</g>`);
  const match = svg.match(pattern);
  if (!match) throw new Error(`cat-face SVG is missing ${id}`);
  return match[0];
}

function pathData(pathEl) {
  const match = pathEl.match(/\bd="([^"]*)"/);
  if (!match) throw new Error('cloud path is missing d');
  return match[1];
}

function measureCloud(d) {
  const tokens = d.match(/[MLCZ]|-?\d+(?:\.\d+)?/g);
  if (!tokens) throw new Error('cloud path is empty');
  let i = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const points = [];
  const read = () => {
    const token = tokens[i++];
    const value = Number(token);
    if (!Number.isFinite(value)) throw new Error('cloud path has a non-numeric coordinate');
    return value;
  };
  const push = (px, py) => points.push([px, py]);
  const pushCurve = (x0, y0, x1, y1, x2, y2, x3, y3) => {
    const ts = new Set([0, 1]);
    for (const t of derivativeRoots(x0, x1, x2, x3)) if (t > 0 && t < 1) ts.add(t);
    for (const t of derivativeRoots(y0, y1, y2, y3)) if (t > 0 && t < 1) ts.add(t);
    for (const t of ts) push(bezier(x0, x1, x2, x3, t), bezier(y0, y1, y2, y3, t));
    const steps = 400;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      push(bezier(x0, x1, x2, x3, t), bezier(y0, y1, y2, y3, t));
    }
  };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === 'M') {
      x = read();
      y = read();
      startX = x;
      startY = y;
      push(x, y);
    } else if (cmd === 'L') {
      x = read();
      y = read();
      push(x, y);
    } else if (cmd === 'C') {
      const x1 = read();
      const y1 = read();
      const x2 = read();
      const y2 = read();
      const x3 = read();
      const y3 = read();
      pushCurve(x, y, x1, y1, x2, y2, x3, y3);
      x = x3;
      y = y3;
    } else if (cmd === 'Z') {
      if (Math.hypot(x - startX, y - startY) > 1e-6) push(startX, startY);
      x = startX;
      y = startY;
    } else {
      throw new Error(`unsupported cloud path command ${cmd}`);
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const bx = (minX + maxX) / 2;
  const by = (minY + maxY) / 2;
  let maxDist = 0;
  for (const [px, py] of points) {
    const dist = Math.hypot(px - bx, py - by);
    if (dist > maxDist) maxDist = dist;
  }
  if (!(minX <= 1 && maxX > 1100 && minY > 400 && minY < 520 && maxY > 1200 && maxY < 1254)) {
    throw new Error(
      `unexpected cloud bbox ${minX.toFixed(2)},${minY.toFixed(2)} ${maxX.toFixed(2)},${maxY.toFixed(2)}`,
    );
  }
  if (!(maxDist > 0)) throw new Error('cloud has no extent');
  return { minX, minY, maxX, maxY, bx, by, maxDist, points };
}

function num(value) {
  const text = value.toFixed(8).replace(/\.?0+$/, '');
  return { text, value: Number(text) };
}

/**
 * Navy tile, then the original cloud and cat-face scaled about the cloud bbox centre
 * so the farthest cloud point lands at SAFE_AIM of the icon (inside the 40% radius).
 */
function maskableSvg(source, view, cloudEl, catEl, cloud) {
  const placed = {
    cx: num(view / 2),
    cy: num(view / 2),
    bx: num(cloud.bx),
    by: num(cloud.by),
    s: num((SAFE_AIM * view) / cloud.maxDist),
  };
  let maxDist = 0;
  for (const [px, py] of cloud.points) {
    const dist = Math.hypot(
      (px - placed.bx.value) * placed.s.value,
      (py - placed.by.value) * placed.s.value,
    );
    if (dist > maxDist) maxDist = dist;
  }
  const fraction = maxDist / view;
  if (fraction > SAFE_LIMIT || fraction < SAFE_AIM - 0.002) {
    throw new Error(
      `maskable scale ${placed.s.text} maps the cloud to ${fraction.toFixed(4)} of the icon`,
    );
  }
  const transform = `translate(${placed.cx.text} ${placed.cy.text}) scale(${placed.s.text}) translate(${-placed.bx.value} ${-placed.by.value})`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${view}" height="${view}" viewBox="0 0 ${view} ${view}">
  <rect id="background" width="${view}" height="${view}" fill="#1C3859"/>
  <g id="maskable-art" transform="${transform}">
    ${cloudEl}
    ${catEl}
  </g>
</svg>
`;
  return { svg, fraction, transform };
}

function pixelAt(decoded, u, v) {
  const x = Math.min(decoded.width - 1, Math.max(0, Math.round(u * (decoded.width - 1))));
  const y = Math.min(decoded.height - 1, Math.max(0, Math.round(v * (decoded.height - 1))));
  const i = (y * decoded.width + x) * 4;
  return [decoded.rgba[i], decoded.rgba[i + 1], decoded.rgba[i + 2], decoded.rgba[i + 3]];
}

function isCloud(rgb) {
  return rgb[2] > rgb[0] + 40 && rgb[1] > 160;
}

function isBackground(rgb) {
  return rgb.slice(0, 3).every((channel, index) => Math.abs(channel - BACKGROUND[index]) <= 2);
}

function assertRendered(decoded) {
  const corner = pixelAt(decoded, 0, 0);
  if (!isBackground(corner) || corner[3] !== 255) {
    throw new Error(`corner pixel is ${corner.join(',')} ; expected opaque background #1C3859`);
  }
  const cloud = pixelAt(decoded, 580 / 1254, 800 / 1254);
  if (!isCloud(cloud)) {
    throw new Error(`cloud sample is ${cloud.join(',')} ; expected the light-blue cloud`);
  }
  // The outline sits on x=0, so the edge pixel is often a blend with the navy field.
  const left = pixelAt(decoded, 0, 947 / 1254);
  const touches =
    left[0] > BACKGROUND[0] && left[1] > BACKGROUND[1] + 40 && left[2] > BACKGROUND[2] + 40;
  if (!touches) {
    throw new Error(`left edge is ${left.join(',')} ; full-bleed cloud should touch it`);
  }
}

function nearBackground(rgba, i) {
  return (
    Math.abs(rgba[i] - BACKGROUND[0]) <= 10 &&
    Math.abs(rgba[i + 1] - BACKGROUND[1]) <= 10 &&
    Math.abs(rgba[i + 2] - BACKGROUND[2]) <= 10
  );
}

function assertMaskable(decoded) {
  const corner = pixelAt(decoded, 0, 0);
  if (!isBackground(corner) || corner[3] !== 255) {
    throw new Error(`maskable corner is ${corner.join(',')} ; expected opaque background #1C3859`);
  }
  const edge = pixelAt(decoded, 0, 0.5);
  if (!isBackground(edge)) {
    throw new Error(`maskable left edge is ${edge.join(',')} ; the cloud should be inset`);
  }
  const center = pixelAt(decoded, 0.5, 0.5);
  if (!isCloud(center)) {
    throw new Error(`maskable centre is ${center.join(',')} ; expected the light-blue cloud`);
  }
  const { rgba, width, height } = decoded;
  const cx = width / 2;
  const cy = height / 2;
  let max = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (nearBackground(rgba, i)) continue;
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (dist > max) max = dist;
    }
  }
  const fraction = max / width;
  if (fraction > SAFE_LIMIT) {
    throw new Error(
      `maskable art reaches ${fraction.toFixed(4)} of the icon, past the ${SAFE_LIMIT} safe zone`,
    );
  }
  if (fraction < 0.34) {
    throw new Error(`maskable art only reaches ${fraction.toFixed(4)}; expected about ${SAFE_AIM}`);
  }
  console.log(
    `maskable content radius ${fraction.toFixed(4)} of the icon (aim ${SAFE_AIM}, limit ${SAFE_LIMIT})`,
  );
}

function scaled(decoded, size) {
  if (decoded.width === size && decoded.height === size) return decoded;
  const rgba = resizeArea(decoded.rgba, decoded.width, decoded.height, size, size);
  return { width: size, height: size, rgba };
}

async function writeSquare(name, decoded, size) {
  const image = scaled(decoded, size);
  if (size <= 32) {
    const cloud = pixelAt(image, 580 / 1254, 800 / 1254);
    if (!isCloud(cloud)) {
      throw new Error(`${name} cloud sample is ${cloud.join(',')} ; the downscale lost the cloud`);
    }
  }
  const png = encodePng(image.width, image.height, image.rgba);
  const dim = pngSize(png);
  if (dim.width !== size || dim.height !== size) {
    throw new Error(`${name} encoded as ${dim.width}x${dim.height}`);
  }
  const file = path.join(assetsDir, name);
  await writeFile(file, png);
  console.log(`wrote ${path.relative(root, file)} ${dim.width}x${dim.height}`);
}

async function main() {
  const source = await readFile(svgPath, 'utf8');
  const view = readViewSize(source);
  const cloudEl = element(source, 'cloud', 'path');
  const catEl = element(source, 'cat-face', 'g');
  const cloud = measureCloud(pathData(cloudEl));
  const mask = maskableSvg(source, view, cloudEl, catEl, cloud);
  console.log(
    `cloud bbox ${cloud.minX.toFixed(2)},${cloud.minY.toFixed(2)} ${cloud.maxX.toFixed(2)},${cloud.maxY.toFixed(2)} centre ${cloud.bx.toFixed(2)},${cloud.by.toFixed(2)}`,
  );
  console.log(`maskable transform ${mask.transform} (geometry ${mask.fraction.toFixed(4)})`);

  const full = await renderMaster(source);
  assertRendered(full.decoded);
  for (const [name, size] of FULL_BLEED) await writeSquare(name, full.decoded, size);

  const masked = await renderMaster(mask.svg);
  const maskIcon = scaled(masked.decoded, MASKABLE);
  assertMaskable(maskIcon);
  const maskPng = encodePng(maskIcon.width, maskIcon.height, maskIcon.rgba);
  const maskFile = path.join(assetsDir, 'maskable-icon.png');
  await writeFile(maskFile, maskPng);
  const maskDim = pngSize(maskPng);
  if (maskDim.width !== MASKABLE || maskDim.height !== MASKABLE) {
    throw new Error(`maskable-icon.png encoded as ${maskDim.width}x${maskDim.height}`);
  }
  console.log(`wrote ${path.relative(root, maskFile)} ${maskDim.width}x${maskDim.height}`);
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
