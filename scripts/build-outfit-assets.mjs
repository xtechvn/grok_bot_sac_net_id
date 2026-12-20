#!/usr/bin/env node
/**
 * Build the photographic garment templates used by server/services/outfit.ts.
 *
 *   node scripts/build-outfit-assets.mjs <shirt_white.jpg> <vest.jpg> <ao_dai.jpg>
 *
 * Input: studio photos of each garment on a bright chroma-key green background.
 * Output: server/assets/outfits/{id}.png (RGBA, ~800 px wide, tight crop) + anchors.json.
 *  - alpha = linear green-screen unmix (smooth edges), then foreground colour is
 *    un-mixed from the key colour and green spill is suppressed (g <= max(r, b)),
 *    so there is no green halo on white cotton or dark wool.
 *  - anchors (neck cavity centre/extent, collar top, V-notch, shoulder tips) are measured
 *    from the final alpha so the runtime alignment is geometric, not guessed.
 */
import sharp from "sharp";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "server", "assets", "outfits");
const IDS = ["shirt_white", "vest", "ao_dai"];
const TARGET_W = 800;

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

/** Bottom fraction dropped before keying: ID photos only show down to mid-chest, and it removes the
 * generator's corner sparkle watermark. */
const CROP_BOTTOM = 0.15;

async function key(file) {
  const meta = await sharp(file).metadata();
  const keepH = Math.round(meta.height * (1 - CROP_BOTTOM));
  const { data, info } = await sharp(file)
    .removeAlpha()
    .toColourspace("srgb")
    .extract({ left: 0, top: 0, width: meta.width, height: keepH })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  // key colour = median of the 2 top corner patches (bottom corners may be sleeves)
  const rs = [], gs = [], bs = [];
  for (const [cx, cy] of [[0, 0], [w - 24, 0]]) {
    for (let y = cy; y < cy + 24; y++) for (let x = cx; x < cx + 24; x++) {
      const i = (y * w + x) * 3;
      rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
    }
  }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  const kc = [med(rs), med(gs), med(bs)];
  const kS = kc[1] - Math.max(kc[0], kc[2]);
  const lo = 14;
  const hi = kS * 0.8;
  const rgba = Buffer.alloc(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const r = data[p * 3], g = data[p * 3 + 1], b = data[p * 3 + 2];
    const s = g - Math.max(r, b);
    let a = 1 - clamp((s - lo) / (hi - lo), 0, 1);
    let fr = r, fg = g, fb = b;
    if (a < 1 && a > 0.02) {
      fr = (r - (1 - a) * kc[0]) / a;
      fg = (g - (1 - a) * kc[1]) / a;
      fb = (b - (1 - a) * kc[2]) / a;
    }
    // green spill suppression (neutral despill) on every pixel
    fg = Math.min(fg, Math.max(fr, fb));
    if (a <= 0.02) { a = 0; fr = fg = fb = 0; }
    rgba[p * 4] = clamp(Math.round(fr), 0, 255);
    rgba[p * 4 + 1] = clamp(Math.round(fg), 0, 255);
    rgba[p * 4 + 2] = clamp(Math.round(fb), 0, 255);
    rgba[p * 4 + 3] = Math.round(a * 255);
  }
  return { rgba, w, h };
}

function anchors(rgba, w, h) {
  const A = (x, y) => rgba[(y * w + x) * 4 + 3];
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (A(x, y) >= 128) {
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  let cx = Math.round((minX + maxX) / 2);
  let res = null;
  for (let iter = 0; iter < 3; iter++) {
    let collarTopY = -1;
    for (let y = 0; y < h; y++) if (A(cx, y) >= 128) { collarTopY = y; break; }
    let cavityTopY = -1, notchY = -1;
    for (let y = collarTopY; y < h; y++) {
      const t = A(cx, y) < 128;
      if (t && cavityTopY < 0) cavityTopY = y;
      if (!t && cavityTopY >= 0) { notchY = y; break; }
    }
    // widest cavity row
    let best = { wd: 0, L: cx, R: cx, y: cavityTopY };
    const mids = [];
    for (let y = cavityTopY; y < notchY; y++) {
      let L = cx, R = cx;
      while (L > 0 && A(L - 1, y) < 128) L--;
      while (R < w - 1 && A(R + 1, y) < 128) R++;
      if (L === 0 || R === w - 1) continue; // open to the outside: not cavity
      mids.push((L + R) / 2);
      if (R - L > best.wd) best = { wd: R - L, L, R, y };
    }
    const ncx = mids.length ? Math.round(mids.reduce((s, v) => s + v, 0) / mids.length) : cx;
    res = { cavityCx: ncx, collarTopY, cavityTopY, notchY, cavityL: best.L, cavityR: best.R };
    if (ncx === cx) break;
    cx = ncx;
  }
  // shoulders
  const widths = [];
  for (let y = 0; y < h; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < w; x++) if (A(x, y) >= 128) { if (l < 0) l = x; r = x; }
    widths.push(l < 0 ? [0, 0, 0] : [r - l, l, r]);
  }
  // reference width well below the shoulder line, then the first row reaching 92% of it = shoulder tips
  const refW = widths[Math.min(h - 1, res.collarTopY + Math.round(w * 0.45))][0];
  let shoulderY = res.notchY;
  for (let y = res.collarTopY; y < h; y++) if (widths[y][0] >= refW * 0.92) { shoulderY = y; break; }
  return { width: w, height: h, ...res, shoulderY, shoulderL: widths[shoulderY][1], shoulderR: widths[shoulderY][2] };
}

async function main() {
  const files = process.argv.slice(2);
  if (files.length !== IDS.length) {
    console.error("usage: node scripts/build-outfit-assets.mjs <shirt_white.jpg> <vest.jpg> <ao_dai.jpg>");
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });
  const all = {};
  for (let k = 0; k < IDS.length; k++) {
    const { rgba, w, h } = await key(files[k]);
    const trimmed = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 10 }).png().toBuffer();
    const { data, info } = await sharp(trimmed)
      .resize({ width: TARGET_W, kernel: "lanczos3" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // clean near-zero alpha dust
    for (let p = 0; p < info.width * info.height; p++) if (data[p * 4 + 3] < 8) { data[p * 4] = data[p * 4 + 1] = data[p * 4 + 2] = data[p * 4 + 3] = 0; }
    const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 9, adaptiveFiltering: true, palette: true, quality: 95, colours: 256, dither: 0.6, effort: 10 })
      .toBuffer();
    writeFileSync(join(OUT, IDS[k] + ".png"), png);
    all[IDS[k]] = anchors(data, info.width, info.height);
    console.log(IDS[k], info.width + "x" + info.height, Math.round(png.length / 1024) + " KB", JSON.stringify(all[IDS[k]]));
  }
  writeFileSync(join(OUT, "anchors.json"), JSON.stringify(all, null, 2) + "\n");
}

main().catch((e) => { console.error(e); process.exit(1); });
