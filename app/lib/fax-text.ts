/// Text → fax-sheet PNG for the agent tool endpoint.
/// Renders a monochrome transmission sheet (header + wrapped body) as an
/// 8-bit greyscale PNG, hand-rolled so it needs no image dependencies.

import { deflateSync } from 'node:zlib';

// 5×7 bitmap font, standard charset.
const FONT: Record<string, string[]> = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  B: ['11110','10001','10001','11110','10001','10001','11110'],
  C: ['01110','10001','10000','10000','10000','10001','01110'],
  D: ['11110','10001','10001','10001','10001','10001','11110'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01110','10001','10000','10011','10001','10001','01110'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['01110','00100','00100','00100','00100','00100','01110'],
  J: ['00111','00010','00010','00010','00010','10010','01100'],
  K: ['10001','10010','10100','11000','10100','10010','10001'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  N: ['10001','11001','10101','10011','10001','10001','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','11011','10001'],
  X: ['10001','10001','01010','00100','01010','10001','10001'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  Z: ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00110','01000','10000','11111'],
  '3': ['11111','00010','00100','00010','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['00110','01000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000'],
  '.': ['00000','00000','00000','00000','00000','00110','00110'],
  ',': ['00000','00000','00000','00000','00110','00100','01000'],
  '?': ['01110','10001','00001','00010','00100','00000','00100'],
  '!': ['00100','00100','00100','00100','00100','00000','00100'],
  ':': ['00000','00110','00110','00000','00110','00110','00000'],
  '-': ['00000','00000','00000','01110','00000','00000','00000'],
  '_': ['00000','00000','00000','00000','00000','00000','11111'],
  '@': ['01110','10001','10111','10101','10111','10000','01110'],
  '#': ['01010','11111','01010','01010','11111','01010','01010'],
  '/': ['00001','00010','00010','00100','01000','01000','10000'],
  '(': ['00010','00100','01000','01000','01000','00100','00010'],
  ')': ['01000','00100','00010','00010','00010','00100','01000'],
  "'": ['00100','00100','01000','00000','00000','00000','00000'],
  '&': ['01100','10010','10100','01000','10101','10010','01101'],
  '*': ['00000','10101','01110','11111','01110','10101','00000'],
  '+': ['00000','00100','00100','11111','00100','00100','00000'],
  '=': ['00000','00000','11111','00000','11111','00000','00000'],
};

const SCALE = 2;
const COLS = 50;
const MARGIN = 16;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePngGray(width: number, height: number, pixels: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 0;  // greyscale
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++)
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawText(pixels: Uint8Array, width: number, x: number, y: number, text: string) {
  const chars = text.toUpperCase();
  for (let i = 0; i < chars.length; i++) {
    const glyph = FONT[chars[i]] || FONT['?'];
    for (let gy = 0; gy < 7; gy++)
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        for (let sy = 0; sy < SCALE; sy++)
          for (let sx = 0; sx < SCALE; sx++) {
            const px = x + i * 6 * SCALE + gx * SCALE + sx;
            const py = y + gy * SCALE + sy;
            if (px >= 0 && px < width && py * width + px < pixels.length)
              pixels[py * width + px] = 0;
          }
      }
  }
}

function wrap(text: string, cols: number): string[] {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    let line = raw;
    while (line.length > cols) {
      let cut = line.lastIndexOf(' ', cols);
      if (cut <= 0) cut = cols;
      lines.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
    }
    lines.push(line);
  }
  return lines;
}

/// Render a transmission sheet: greyscale PNG, fax-paper white with the
/// header block and wrapped body text in bitmap font.
export function renderFaxSheet(from: string, to: string, text: string): Buffer {
  const width = MARGIN * 2 + COLS * 6 * SCALE;
  const header = ['NFTFAX AGENT TRANSMISSION', '='.repeat(36), `FROM: ${from}`, `TO:   ${to}`,
    new Date().toISOString().replace('T', '  ').slice(0, 21), ''];
  const body = wrap(
    text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[—–]/g, '-').replace(/…/g, '...'),
    COLS,
  );
  const lines = [...header, ...body];
  const height = MARGIN * 2 + lines.length * 10 * SCALE;
  const pixels = new Uint8Array(width * height).fill(255);
  let y = MARGIN;
  for (const line of lines) {
    drawText(pixels, width, MARGIN, y, line.slice(0, COLS));
    y += 10 * SCALE;
  }
  return encodePngGray(width, height, pixels);
}
