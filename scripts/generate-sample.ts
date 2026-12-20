/**
 * Generate a realistic built-in sample portrait for "Dùng ảnh mẫu thử ngay".
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "sample-portrait.jpg");

async function main() {
  const w = 900;
  const h = 1200;

  // Soft studio-like gradient background
  const bg = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const v = 210 + Math.round(30 * (y / h));
      bg[i] = v;
      bg[i + 1] = v - 4;
      bg[i + 2] = v - 8;
    }
  }

  // Face ellipse (skin tone)
  const cx = w / 2;
  const cy = h * 0.38;
  const rx = w * 0.18;
  const ry = h * 0.16;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1) {
        const i = (y * w + x) * 3;
        const shade = 1 - (nx * nx + ny * ny) * 0.15;
        bg[i] = Math.round(210 * shade);
        bg[i + 1] = Math.round(168 * shade);
        bg[i + 2] = Math.round(145 * shade);
      }
    }
  }

  // Eyes
  for (const ex of [-0.35, 0.35]) {
    const ecx = cx + ex * rx;
    const ecy = cy - ry * 0.1;
    for (let y = -8; y <= 8; y++) {
      for (let x = -14; x <= 14; x++) {
        if ((x * x) / 196 + (y * y) / 64 <= 1) {
          const px = Math.round(ecx + x);
          const py = Math.round(ecy + y);
          const i = (py * w + px) * 3;
          bg[i] = 40;
          bg[i + 1] = 35;
          bg[i + 2] = 35;
        }
      }
    }
  }

  // Shoulders / shirt
  for (let y = Math.round(cy + ry * 0.95); y < h; y++) {
    const t = (y - (cy + ry)) / (h - (cy + ry));
    const half = rx * (1.6 + t * 2.2);
    for (let x = 0; x < w; x++) {
      if (Math.abs(x - cx) <= half) {
        const i = (y * w + x) * 3;
        bg[i] = 245;
        bg[i + 1] = 245;
        bg[i + 2] = 248;
      }
    }
  }

  // Hair cap
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (rx * 1.05);
      const ny = (y - (cy - ry * 0.55)) / (ry * 0.9);
      if (ny < 0.35 && nx * nx + ny * ny <= 1.05) {
        const i = (y * w + x) * 3;
        bg[i] = 45;
        bg[i + 1] = 35;
        bg[i + 2] = 30;
      }
    }
  }

  await fs.mkdir(path.dirname(out), { recursive: true });
  await sharp(bg, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 92 })
    .toFile(out);

  console.log("Wrote", out);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
