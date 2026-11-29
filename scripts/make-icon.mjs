// Generates build/icon.png (1024×1024), the source electron-builder converts to .ico/.icns.
// Dependency-free: draws a rounded square with three candlesticks and encodes the PNG by hand.
import { Buffer } from 'node:buffer';
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const SIZE = 1024;
const pixels = new Uint8Array(SIZE * SIZE * 4);

function fill(x0, y0, x1, y1, [r, g, b], radius = 0) {
  for (let y = Math.max(0, y0); y < Math.min(SIZE, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(SIZE, x1); x++) {
      if (radius > 0) {
        const dx = Math.max(x0 + radius - x, 0, x - (x1 - 1 - radius));
        const dy = Math.max(y0 + radius - y, 0, y - (y1 - 1 - radius));
        if (dx * dx + dy * dy > radius * radius) continue;
      }
      const i = (y * SIZE + x) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 255;
    }
  }
}

const BACKGROUND = [20, 27, 45];
const UP = [224, 62, 62];
const DOWN = [46, 160, 90];

fill(64, 64, SIZE - 64, SIZE - 64, BACKGROUND, 180);
// [centre x, wick top, wick bottom, body top, body bottom, colour]
const candles = [
  [312, 470, 800, 540, 740, DOWN],
  [512, 330, 720, 400, 640, UP],
  [712, 200, 600, 260, 520, UP],
];
for (const [cx, wickTop, wickBottom, bodyTop, bodyBottom, colour] of candles) {
  fill(cx - 10, wickTop, cx + 10, wickBottom, colour);
  fill(cx - 62, bodyTop, cx + 62, bodyBottom, colour, 14);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw.set(pixels.subarray(y * SIZE * 4, (y + 1) * SIZE * 4), y * (SIZE * 4 + 1) + 1);
}

mkdirSync('build', { recursive: true });
writeFileSync(
  'build/icon.png',
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]),
);
console.log('wrote build/icon.png');
