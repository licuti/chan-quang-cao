// Tạo icon PNG cho extension bang Node thuần (không cần dependency).
// Chạy: node chrome-extension/tools/make-icons.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ICON_DIR = path.join(__dirname, '..', 'icons');
const SIZES = [16, 32, 48, 128];

const BG = [15, 15, 15, 255];     // #0f0f0f dark
const FG = [239, 68, 68, 255];    // #ef4444 red accent
const FG2 = [249, 250, 251, 255]; // #f9fafb white

function createCanvas(size) {
  const pixels = new Uint8Array(size * size * 4);
  // Fill dark background
  for (let i = 0; i < size * size; i++) {
    pixels[i * 4] = BG[0];
    pixels[i * 4 + 1] = BG[1];
    pixels[i * 4 + 2] = BG[2];
    pixels[i * 4 + 3] = BG[3];
  }
  // Rounded corners mask for nicer icon on dark themes
  const pad = Math.max(1, Math.round(size * 0.06));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(pad - x, 0);
      const dy = Math.max(pad - y, 0);
      const r = Math.max(1, pad);
      if (dx * dx + dy * dy > r * r) {
        // clear alpha outside rounded rect
        pixels[(y * size + x) * 4 + 3] = 0;
      }
    }
  }
  return pixels;
}

function setPixel(pixels, size, x, y, color) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const i = (y * size + x) * 4;
  pixels[i] = color[0];
  pixels[i + 1] = color[1];
  pixels[i + 2] = color[2];
  pixels[i + 3] = color[3];
}

function drawIcon(size) {
  const pixels = createCanvas(size);
  const scale = size / 128;

  // A play-button triangle (YouTube-style) if size >= 48, otherwise just a bar.
  // Draw "blocked" bar over it.
  const triangle = [
    // polygon vertices of a triangle inside the rounded rect
    { x: 38, y: 28 }, { x: 38, y: 100 }, { x: 98, y: 64 }
  ];

  // Fill triangle with white (point in polygon test) using scanline fill.
  const minY = Math.floor(28 * scale);
  const maxY = Math.floor(100 * scale);
  const minX = Math.floor(38 * scale);
  const maxX = Math.ceil(98 * scale);

  function pointInTriangle(px, py) {
    // coordinates in 128-space
    const ax = 38, ay = 28, bx = 38, by = 100, cx = 98, cy = 64;
    const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
    const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
    const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
    const neg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const pos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(neg && pos);
  }

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      if (pointInTriangle(px, py)) {
        setPixel(pixels, size, x, y, FG2);
      }
    }
  }

  // Draw red diagonal slash across (blocked ad symbol)
  const band = Math.max(2, Math.round(7 * scale));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      // line from (20, 108) to (112, 20) in 128-space
      const lx1 = 20 * scale, ly1 = 108 * scale, lx2 = 112 * scale, ly2 = 20 * scale;
      const dx = lx2 - lx1, dy = ly2 - ly1;
      const len = Math.hypot(dx, dy);
      const t = ((px - lx1) * dx + (py - ly1) * dy) / (len * len);
      if (t >= 0 && t <= 1) {
        const projX = lx1 + t * dx;
        const projY = ly1 + t * dy;
        const dist = Math.hypot(px - projX, py - projY);
        if (dist <= band / 2) {
          setPixel(pixels, size, x, y, FG);
        }
      }
    }
  }

  return pixels;
}

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      t[n] = c >>> 0;
    }
    return t;
  })());
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(size, pixels) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Raw scanlines: each row prefixed with filter byte 0 (None)
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy
      ? pixels.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4)
      : raw.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), rowStart + 1);
  }

  const idat = zlib.deflateSync(raw);
  const chunks = [
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ];
  return Buffer.concat(chunks);
}

if (!fs.existsSync(ICON_DIR)) fs.mkdirSync(ICON_DIR, { recursive: true });

for (const size of SIZES) {
  const pixels = drawIcon(size);
  const png = encodePNG(size, pixels);
  const out = path.join(ICON_DIR, `icon${size}.png`);
  fs.writeFileSync(out, png);
  console.log('wrote', out, png.length, 'bytes');
}
