'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');

// Precompute CRC32 table (IEEE 802.3)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(entries) {
  // entries: Array<{ size: number, png: Buffer }>
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const entry of entries) {
    const dim = entry.size >= 256 ? 0 : entry.size;
    const dir = Buffer.alloc(16);
    dir[0] = dim; // width
    dir[1] = dim; // height
    dir[2] = 0; // color palette
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += entry.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixColor(c1, c2, t) {
  return [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
    lerp(c1[3], c2[3], t),
  ];
}

function blendOver(dst, src) {
  const sa = clamp01(src[3]);
  const da = clamp01(dst[3]);
  const outA = sa + da * (1 - sa);
  if (outA <= 1e-6) return [0, 0, 0, 0];
  return [
    (src[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (src[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (src[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Signed distance to a rounded box centered at origin
function sdRoundedBox(x, y, bx, by, r) {
  const qx = Math.abs(x) - bx + r;
  const qy = Math.abs(y) - by + r;
  const dx = Math.max(qx, 0);
  const dy = Math.max(qy, 0);
  return Math.hypot(dx, dy) + Math.min(Math.max(qx, qy), 0) - r;
}

// Signed distance to a capsule segment from (ax,ay) to (bx,by)
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function renderImage(size, sampleFn, supersample = 2) {
  const rgba = Buffer.alloc(size * size * 4);
  const invTotal = 1 / (supersample * supersample);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < supersample; sy++) {
        for (let sx = 0; sx < supersample; sx++) {
          // Normalized coords in [-1, 1]
          const u = ((px + (sx + 0.5) / supersample) / size) * 2 - 1;
          const v = ((py + (sy + 0.5) / supersample) / size) * 2 - 1;
          const col = sampleFn(u, v, size);
          const ca = clamp01(col[3]);
          r += col[0] * ca;
          g += col[1] * ca;
          b += col[2] * ca;
          a += ca;
        }
      }
      const outA = a * invTotal;
      const idx = (py * size + px) * 4;
      if (outA > 1e-6) {
        rgba[idx] = Math.round(clamp01(r / a) * 255);
        rgba[idx + 1] = Math.round(clamp01(g / a) * 255);
        rgba[idx + 2] = Math.round(clamp01(b / a) * 255);
        rgba[idx + 3] = Math.round(clamp01(outA) * 255);
      }
    }
  }
  return rgba;
}

// App Icon: Vibrant rounded-squircle with warm sun/indigo-dusk split & aperture sun emblem
function sampleAppIcon(u, v, size) {
  const aa = Math.max(0.015, 2.2 / size);
  const boxDist = sdRoundedBox(u, v, 0.88, 0.88, 0.42);
  if (boxDist > aa * 2) return [0, 0, 0, 0];

  const bgAlpha = 1 - smoothstep(-aa, aa, boxDist);

  // Diagonal gradient blending deep violet-indigo (dark mode) with warm amber-coral (light mode)
  const diag = clamp01((u * 0.55 - v * 0.45 + 0.85) / 1.7);
  let bg = mixColor([0.14, 0.14, 0.34, 1], [0.36, 0.25, 0.68, 1], smoothstep(0, 0.52, diag));
  bg = mixColor(bg, [0.98, 0.63, 0.24, 1], smoothstep(0.45, 1, diag));

  // Subtle radial glow behind the sun emblem
  const dist = Math.hypot(u, v);
  const glow = Math.exp(-dist * dist * 3.2) * 0.34;
  bg = blendOver(bg, [1.0, 0.9, 0.68, glow]);

  // Subtle top highlight sheen on squircle
  const sheen = clamp01((-v - 0.15) * 0.9) * 0.14;
  bg = blendOver(bg, [1, 1, 1, sheen]);

  // Outer subtle rim border
  const rimAlpha = (1 - smoothstep(0, aa * 1.8, Math.abs(boxDist + 0.025))) * 0.28;
  bg = blendOver(bg, [1, 1, 1, rimAlpha]);

  let color = [bg[0], bg[1], bg[2], bgAlpha];

  // 8 stylized sun/aperture rays
  const numRays = 8;
  const innerRay = 0.44;
  const outerRay = 0.62;
  const rayWidth = size <= 24 ? 0.068 : 0.052;
  let rayMask = 0;
  for (let i = 0; i < numRays; i++) {
    const angle = (i * Math.PI * 2) / numRays - Math.PI / 2;
    const ax = Math.cos(angle) * innerRay;
    const ay = Math.sin(angle) * innerRay;
    const bx = Math.cos(angle) * outerRay;
    const by = Math.sin(angle) * outerRay;
    const d = sdSegment(u, v, ax, ay, bx, by) - rayWidth;
    rayMask = Math.max(rayMask, 1 - smoothstep(-aa, aa, d));
  }
  if (rayMask > 0) {
    color = blendOver(color, [1.0, 0.96, 0.84, rayMask * bgAlpha]);
  }

  // Outer aperture ring
  const ringR = 0.34;
  const ringHalfW = size <= 24 ? 0.062 : 0.05;
  const ringDist = Math.abs(dist - ringR) - ringHalfW;
  const ringMask = 1 - smoothstep(-aa, aa, ringDist);
  if (ringMask > 0) {
    color = blendOver(color, [1.0, 0.99, 0.96, ringMask * bgAlpha]);
  }

  // Split day/night core inside aperture (left crescent dark indigo, right bright gold)
  const coreR = 0.21;
  const coreMask = 1 - smoothstep(-aa, aa, dist - coreR);
  if (coreMask > 0) {
    const isDay = smoothstep(-aa, aa, u + v * 0.18);
    const nightCol = [0.16, 0.16, 0.36, 1];
    const dayCol = [1.0, 0.86, 0.34, 1];
    const coreCol = mixColor(nightCol, dayCol, isDay);
    color = blendOver(color, [coreCol[0], coreCol[1], coreCol[2], coreMask * bgAlpha]);

    // Tiny gleaming lens highlight on the top-left
    const specDist = Math.hypot(u - 0.06, v + 0.07);
    const specMask = (1 - smoothstep(0, 0.07, specDist)) * 0.72 * coreMask;
    color = blendOver(color, [1, 1, 1, specMask * bgAlpha]);
  }

  return color;
}

// Tray Light: Warm golden sun with crisp dark halo for visibility on both dark and light taskbars
function sampleTrayLight(u, v, size) {
  const aa = 2.0 / size;
  const dist = Math.hypot(u, v);
  let color = [0, 0, 0, 0];

  // Soft dark backdrop disk for crisp legibility on light taskbars
  const halo = 1 - smoothstep(-aa, aa, dist - 0.84);
  if (halo > 0) {
    color = blendOver(color, [0.12, 0.11, 0.16, halo * 0.88]);
  }

  // 8 Sun rays
  let rayMask = 0;
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI * 2) / 8;
    const d = sdSegment(
      u, v,
      Math.cos(angle) * 0.50, Math.sin(angle) * 0.50,
      Math.cos(angle) * 0.68, Math.sin(angle) * 0.68
    ) - 0.065;
    rayMask = Math.max(rayMask, 1 - smoothstep(-aa, aa, d));
  }
  if (rayMask > 0) {
    color = blendOver(color, [1.0, 0.82, 0.25, rayMask]);
  }

  // Sun core
  const core = 1 - smoothstep(-aa, aa, dist - 0.34);
  if (core > 0) {
    const grad = clamp01((-v + 0.34) / 0.68);
    const sunCol = mixColor([0.99, 0.63, 0.16, 1], [1.0, 0.90, 0.38, 1], grad);
    color = blendOver(color, [sunCol[0], sunCol[1], sunCol[2], core]);
  }

  return color;
}

// Tray Dark: Luminous indigo-periwinkle crescent moon + aperture star inside crisp badge
function sampleTrayDark(u, v, size) {
  const aa = 2.0 / size;
  const dist = Math.hypot(u, v);
  let color = [0, 0, 0, 0];

  const halo = 1 - smoothstep(-aa, aa, dist - 0.84);
  if (halo > 0) {
    color = blendOver(color, [0.09, 0.10, 0.20, halo * 0.94]);
  }

  // Moon crescent = outer circle minus shifted inner circle
  const outer = Math.hypot(u + 0.06, v) - 0.52;
  const inner = Math.hypot(u - 0.20, v + 0.14) - 0.42;
  const crescentDist = Math.max(outer, -inner);
  const moonMask = 1 - smoothstep(-aa, aa, crescentDist);
  if (moonMask > 0) {
    const t = clamp01((-v + 0.5) / 1.0);
    const moonCol = mixColor([0.55, 0.62, 0.98, 1], [0.85, 0.88, 1.0, 1], t);
    color = blendOver(color, [moonCol[0], moonCol[1], moonCol[2], moonMask]);
  }

  // Subtle star dot
  const starDist = Math.hypot(u - 0.36, v + 0.28) - 0.09;
  const starMask = 1 - smoothstep(-aa, aa, starDist);
  if (starMask > 0) {
    color = blendOver(color, [1.0, 0.91, 0.58, starMask]);
  }

  return color;
}

// Tray Paused: Muted slate aperture ring with dual pause bars
function sampleTrayPaused(u, v, size) {
  const aa = 2.0 / size;
  const dist = Math.hypot(u, v);
  let color = [0, 0, 0, 0];

  const halo = 1 - smoothstep(-aa, aa, dist - 0.84);
  if (halo > 0) {
    color = blendOver(color, [0.16, 0.17, 0.21, halo * 0.9]);
  }

  // Outer muted ring
  const ringDist = Math.abs(dist - 0.60) - 0.075;
  const ringMask = 1 - smoothstep(-aa, aa, ringDist);
  if (ringMask > 0) {
    color = blendOver(color, [0.68, 0.72, 0.78, ringMask]);
  }

  // Two vertical pause bars
  const leftBar = sdRoundedBox(u + 0.18, v, 0.095, 0.29, 0.045);
  const rightBar = sdRoundedBox(u - 0.18, v, 0.095, 0.29, 0.045);
  const barsMask = Math.max(
    1 - smoothstep(-aa, aa, leftBar),
    1 - smoothstep(-aa, aa, rightBar)
  );
  if (barsMask > 0) {
    color = blendOver(color, [0.92, 0.94, 0.97, barsMask]);
  }

  return color;
}

function generate() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  // 256x256 app PNG
  const png256 = encodePng(256, 256, renderImage(256, sampleAppIcon, 2));
  fs.writeFileSync(path.join(ASSETS_DIR, 'icon.png'), png256);

  // Multi-size ICO (16, 32, 48, 256)
  const icoSizes = [16, 32, 48, 256];
  const icoEntries = icoSizes.map((size) => {
    const png = size === 256
      ? png256
      : encodePng(size, size, renderImage(size, sampleAppIcon, size <= 32 ? 4 : 3));
    return { size, png };
  });
  fs.writeFileSync(path.join(ASSETS_DIR, 'icon.ico'), encodeIco(icoEntries));

  // Tray icons (32x32)
  const trayLight = encodePng(32, 32, renderImage(32, sampleTrayLight, 4));
  const trayDark = encodePng(32, 32, renderImage(32, sampleTrayDark, 4));
  const trayPaused = encodePng(32, 32, renderImage(32, sampleTrayPaused, 4));

  fs.writeFileSync(path.join(ASSETS_DIR, 'tray-light.png'), trayLight);
  fs.writeFileSync(path.join(ASSETS_DIR, 'tray-dark.png'), trayDark);
  fs.writeFileSync(path.join(ASSETS_DIR, 'tray-paused.png'), trayPaused);

  console.log('Generated PipLux icons in', ASSETS_DIR);
}

generate();
