/// Raster composition for send-fax modes — `combine` (sender ⊕ recipient NFT
/// art = a two-party handshake sheet) and `glitch` (seeded transit corruption).
///
/// Both decode to RGBA, normalize onto a shared square canvas with nearest
/// neighbour (pixel-art edges stay crisp), apply a mask-gated XOR, and return
/// a PNG buffer. Nothing here throws — callers fall back to plainer modes.

import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

export interface RgbaImage { width: number; height: number; data: Buffer }

const CANVAS = 512;

export function decodeRaster(b64: string, format: 'png' | 'jpeg'): RgbaImage | null {
  try {
    const buf = Buffer.from(b64, 'base64');
    if (format === 'png') {
      const p = PNG.sync.read(buf);
      return { width: p.width, height: p.height, data: p.data };
    }
    const j = jpeg.decode(buf, { formatAsRGBA: true, useTArray: true });
    return { width: j.width, height: j.height, data: Buffer.from(j.data) };
  } catch { return null; }
}

function encodePng(img: RgbaImage): Buffer {
  const p = new PNG({ width: img.width, height: img.height });
  img.data.copy(p.data);
  return PNG.sync.write(p);
}

/// Letterboxed nearest-neighbour fit onto a size×size RGBA canvas.
function fitSquare(img: RgbaImage, size: number): RgbaImage {
  const out = Buffer.alloc(size * size * 4);
  const scale = Math.min(size / img.width, size / img.height);
  const dw = Math.max(1, Math.round(img.width * scale));
  const dh = Math.max(1, Math.round(img.height * scale));
  const ox = Math.floor((size - dw) / 2), oy = Math.floor((size - dh) / 2);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y / scale));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x / scale));
      const si = (sy * img.width + sx) * 4;
      const di = ((oy + y) * size + ox + x) * 4;
      out[di] = img.data[si]; out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2]; out[di + 3] = img.data[si + 3];
    }
  }
  return { width: size, height: size, data: out };
}

/// Which pixels the XOR applies to. `scanline-N` = every Nth row (the fax-y
/// interleave that keeps both silhouettes readable), `checker` = 8px blocks,
/// `full` = every pixel (maximum chaos easter egg).
function maskAt(mask: string, x: number, y: number): boolean {
  if (mask === 'full') return true;
  if (mask === 'checker') return ((x >> 3) + (y >> 3)) % 2 === 0;
  const m = /^scanline-(\d+)$/.exec(mask);
  return m ? y % Number(m[1]) === 0 : y % 4 === 0;
}

/// sender ⊕ recipient on a shared canvas — masked so both survive. On masked
/// pixels, sender RGB is XORed with recipient RGB and alpha takes the max, so
/// the recipient's silhouette bleeds through even where the sender is empty.
export function combineRasters(sender: RgbaImage, recipient: RgbaImage, mask: string, size = CANVAS): Buffer {
  const s = fitSquare(sender, size), r = fitSquare(recipient, size);
  const out = Buffer.from(s.data);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!maskAt(mask, x, y)) continue;
      const i = (y * size + x) * 4;
      out[i] ^= r.data[i];
      out[i + 1] ^= r.data[i + 1];
      out[i + 2] ^= r.data[i + 2];
      out[i + 3] = Math.max(s.data[i + 3], r.data[i + 3]);
    }
  }
  return encodePng({ width: size, height: size, data: out });
}

function mulberry32(a: number): () => number {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/// Seeded "jammed roller" corruption — masked rows get a horizontal smear
/// plus low-bit channel noise. Deterministic per seed so the artifact is
/// reproducible (and honest: same fax, same glitch).
export function glitchRaster(img: RgbaImage, seed: string, mask: string): Buffer {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(h, 31) + seed.charCodeAt(i)) | 0;
  const rand = mulberry32(h >>> 0);
  const { width, height } = img;
  const out = Buffer.from(img.data);
  for (let y = 0; y < height; y++) {
    if (!maskAt(mask, 0, y)) continue;
    const shift = Math.floor(rand() * 24);
    const noise = Math.floor(rand() * 0xffffffff);
    for (let x = 0; x < width; x++) {
      const src = (y * width + ((x + shift) % width)) * 4;
      const dst = (y * width + x) * 4;
      out[dst] = out[src] ^ (noise & 0x3f);
      out[dst + 1] = out[src + 1] ^ ((noise >> 8) & 0x3f);
      out[dst + 2] = out[src + 2] ^ ((noise >> 16) & 0x3f);
    }
  }
  return encodePng({ width, height, data: out });
}
