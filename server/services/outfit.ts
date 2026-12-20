import sharp from "sharp";
import type { OutfitId } from "../config.js";
import type { FaceDetection } from "./vision.js";

/**
 * Realistic garment compositing for ID photos (100% local, deterministic):
 *  - high-resolution vector garment templates (shading gradients, collars, lapels,
 *    plackets, buttons, soft drop shadows) rendered with librsvg at output resolution,
 *  - anchored to the detected chin / neck / mouth landmarks and the person's real
 *    shoulder silhouette (MODNet matte),
 *  - kept BEHIND the face lock region and long hair (hair occlusion mask),
 *  - with real fit / occlusion warnings.
 */

export interface OutfitContext {
  width: number;
  height: number;
  /** Foreground estimate (RGB, mutated in place). */
  fg: Buffer;
  /** Geometry-only original pixels (RGB). */
  geom: Buffer;
  /** Person matte 0..255. */
  matte: Buffer;
  /** Face lock mask (1 = locked face pixel, never modified). */
  faceLock: Uint8Array;
  /** Face detection in output coordinates. */
  face: FaceDetection;
  /** Top of head (y) in output coordinates. */
  crownY: number;
  rollDeg: number;
}

export interface OutfitResult {
  applied: boolean;
  warning?: string;
  /** Fraction (0..1) of the collar/shoulder zone covered by hair. */
  hairCoverage: number;
  /** Debug geometry (output coords). */
  geometry?: { cx: number; chinY: number; neckHalf: number; collarTop: number; vBottom: number };
}

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const dist3 = (a: number[], r: number, g: number, b: number) =>
  Math.sqrt((a[0] - r) ** 2 + (a[1] - g) ** 2 + (a[2] - b) ** 2);

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function f(n: number): string {
  return n.toFixed(1);
}

/** Median colour of person pixels in a rectangle of the geometry image. */
function sampleColor(
  ctx: OutfitContext,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minMatte = 200
): number[] | null {
  const { width, height, geom, matte } = ctx;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(height, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(width, Math.ceil(x1)); x++) {
      const i = y * width + x;
      if (matte[i] < minMatte) continue;
      rs.push(geom[i * 3]);
      gs.push(geom[i * 3 + 1]);
      bs.push(geom[i * 3 + 2]);
    }
  }
  if (rs.length < 12) return null;
  return [median(rs), median(gs), median(bs)];
}

/** Hair colour from the hair cap between crown and the top of the face box. */
function estimateHairColor(ctx: OutfitContext): { color: number[]; lum: number } | null {
  const { width, height, geom, matte, face } = ctx;
  const y0 = Math.max(0, Math.floor(ctx.crownY + 1));
  const y1 = Math.min(height, Math.floor(face.y + face.height * 0.04));
  const x0 = Math.max(0, Math.floor(face.x + face.width * 0.12));
  const x1 = Math.min(width, Math.ceil(face.x + face.width * 0.88));
  const px: number[][] = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * width + x;
      if (matte[i] < 200) continue;
      px.push([geom[i * 3], geom[i * 3 + 1], geom[i * 3 + 2]]);
    }
  }
  if (px.length < 30) return null;
  const lums = px.map((p) => lum(p[0], p[1], p[2]));
  const med = median(lums);
  const dark = px.filter((_, k) => lums[k] <= med);
  const color = [0, 1, 2].map((c) => dark.reduce((s, p) => s + p[c], 0) / dark.length);
  return { color, lum: lum(color[0], color[1], color[2]) };
}

/**
 * Hair occlusion mask: hair-coloured person pixels connected (flood fill) to the hair that
 * hangs beside the face — so long hair falling over the shoulders stays IN FRONT of the garment.
 */
function buildHairMask(ctx: OutfitContext): Uint8Array {
  const { width, height, geom, matte, face } = ctx;
  const mask = new Uint8Array(width * height);
  const hair = estimateHairColor(ctx);
  if (!hair) return mask;
  const maxLum = Math.max(hair.lum + 40, 75);
  const isHair = (i: number) => {
    if (matte[i] < 128 || ctx.faceLock[i]) return false;
    const r = geom[i * 3];
    const g = geom[i * 3 + 1];
    const b = geom[i * 3 + 2];
    return dist3(hair.color, r, g, b) < 52 && lum(r, g, b) < maxLum;
  };
  const chinY = face.y + face.height;
  const xMin = Math.max(0, Math.floor(face.x - face.width * 1.6));
  const xMax = Math.min(width - 1, Math.ceil(face.x + face.width * 2.6));
  const yMax = Math.min(height - 1, Math.ceil(chinY + face.height * 1.6));
  const stack: number[] = [];
  const seedY0 = Math.max(0, Math.floor(face.y + face.height * 0.3));
  const seedY1 = Math.min(height - 1, Math.floor(chinY));
  const band = face.width * 0.4;
  for (let y = seedY0; y <= seedY1; y++) {
    for (let x = Math.max(0, Math.floor(face.x - band)); x < Math.min(width, Math.ceil(face.x + face.width + band)); x++) {
      if (x > face.x && x < face.x + face.width) continue;
      const i = y * width + x;
      if (!mask[i] && isHair(i)) {
        mask[i] = 1;
        stack.push(i);
      }
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width;
    const y = (i - x) / width;
    const nb = [
      x > xMin ? i - 1 : -1,
      x < xMax ? i + 1 : -1,
      y > 0 ? i - width : -1,
      y < yMax ? i + width : -1,
    ];
    for (const j of nb) {
      if (j >= 0 && !mask[j] && isHair(j)) {
        mask[j] = 1;
        stack.push(j);
      }
    }
  }
  return mask;
}

/** First row below the chin where the neck stops being skin (original clothing starts). */
function findClothingStart(ctx: OutfitContext, cx: number, skin: number[] | null): number {
  const { width, height, geom, face } = ctx;
  const chinY = face.y + face.height;
  if (!skin) return chinY + face.height * 0.25;
  const half = Math.max(2, face.width * 0.08);
  let run = 0;
  for (let y = Math.floor(chinY + face.height * 0.05); y < height; y++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let x = Math.max(0, Math.floor(cx - half)); x < Math.min(width, Math.ceil(cx + half)); x++) {
      const i = (y * width + x) * 3;
      r += geom[i];
      g += geom[i + 1];
      b += geom[i + 2];
      n++;
    }
    if (!n) continue;
    if (dist3(skin, r / n, g / n, b / n) > 55) {
      run++;
      if (run >= 3) return y - 2;
    } else {
      run = 0;
    }
  }
  return height;
}

/** Top of the shoulder (first person pixel below the chin that is not hair) at column x. */
function shoulderTopAt(ctx: OutfitContext, x: number, hair: Uint8Array): number | null {
  const { width, height, matte, face } = ctx;
  const xi = Math.round(x);
  if (xi < 1 || xi >= width - 1) return null;
  const startY = Math.max(0, Math.floor(face.y + face.height * 0.6));
  for (let y = startY; y < height; y++) {
    const i = y * width + xi;
    if (matte[i] >= 128 && !hair[i]) return y;
  }
  return null;
}

interface Geo {
  W: number;
  H: number;
  cx: number;
  fw: number;
  fh: number;
  chinY: number;
  N: number;
  y0: number;
  vB: number;
  ys: number;
}

function shirtCollar(g: Geo, scale = 1): string {
  const { cx, fw, fh, N, y0, vB } = g;
  const s = scale;
  const wing = (dir: 1 | -1) => {
    const sx = (v: number) => cx + dir * v;
    return [
      "M", f(sx(N + 0.03 * fw * s)), f(y0 - 0.07 * fh),
      "C", f(sx(N - 0.02 * fw)), f(y0 + 0.08 * fh), f(sx(0.10 * fw)), f(vB - 0.06 * fh), f(sx(0.005 * fw)), f(vB + 0.01 * fh),
      "L", f(sx(N * 0.55 + 0.16 * fw * s)), f(vB + 0.13 * fh * s),
      "Q", f(sx(N + 0.2 * fw * s)), f(y0 + 0.16 * fh * s), f(sx(N + 0.2 * fw * s)), f(y0 + 0.0 * fh),
      "Q", f(sx(N + 0.13 * fw * s)), f(y0 - 0.06 * fh), f(sx(N + 0.03 * fw * s)), f(y0 - 0.07 * fh),
      "Z",
    ].join(" ");
  };
  return (
    '<g filter="url(#shadow)" opacity="0.55"><path d="' + wing(-1) + '" fill="#000" transform="translate(0,' + f(fh * 0.02) + ')"/>' +
    '<path d="' + wing(1) + '" fill="#000" transform="translate(0,' + f(fh * 0.02) + ')"/></g>' +
    '<path d="' + wing(-1) + '" fill="url(#collarL)" stroke="#b9bfc8" stroke-width="' + f(Math.max(0.6, fw * 0.006)) + '"/>' +
    '<path d="' + wing(1) + '" fill="url(#collarR)" stroke="#b9bfc8" stroke-width="' + f(Math.max(0.6, fw * 0.006)) + '"/>' +
    // collar stitching
    '<path d="' + wing(-1) + '" fill="none" stroke="#d5d9df" stroke-dasharray="' + f(fw * 0.012) + ' ' + f(fw * 0.01) + '" stroke-width="' + f(Math.max(0.4, fw * 0.003)) + '" transform="translate(' + f(fw * 0.012) + ',' + f(fh * 0.006) + ') scale(1)" opacity="0.7"/>' +
    '<path d="' + wing(1) + '" fill="none" stroke="#d5d9df" stroke-dasharray="' + f(fw * 0.012) + ' ' + f(fw * 0.01) + '" stroke-width="' + f(Math.max(0.4, fw * 0.003)) + '" transform="translate(' + f(-fw * 0.012) + ',' + f(fh * 0.006) + ')" opacity="0.7"/>'
  );
}

function commonDefs(g: Geo): string {
  const blur = Math.max(1, g.fw * 0.02);
  return (
    '<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="' + f(blur) + '"/></filter>' +
    '<filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="' + f(blur * 2.2) + '"/></filter>' +
    '<linearGradient id="collarL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4e7ec"/></linearGradient>' +
    '<linearGradient id="collarR" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4e7ec"/></linearGradient>'
  );
}

function bodyPath(g: Geo, neckLine: string): string {
  const { W, H, cx, fw, fh, N, y0, ys, chinY } = g;
  // The collar band wraps the neck sides up to just under the jaw so no original clothing shows.
  const bandY = Math.min(y0, chinY + 0.02 * fh);
  return [
    "M", f(-10), f(ys),
    "L", f(cx - N - 0.1 * fw), f(bandY),
    "Q", f(cx - N), f(bandY), f(cx - N), f(y0),
    neckLine,
    "Q", f(cx + N), f(bandY), f(cx + N + 0.1 * fw), f(bandY),
    "L", f(W + 10), f(ys),
    "L", f(W + 10), f(H + 10), "L", f(-10), f(H + 10), "Z",
  ].join(" ");
}

function shirtSvg(g: Geo): string {
  const { W, H, cx, fw, fh, N, y0, vB } = g;
  const neck = ["L", f(cx), f(vB), "L", f(cx + N), f(y0)].join(" ");
  const buttons: string[] = [];
  for (let y = vB + 0.3 * fh; y < H + fh * 0.1; y += 0.42 * fh) {
    const r = Math.max(1.2, fw * 0.028);
    buttons.push(
      '<circle cx="' + f(cx) + '" cy="' + f(y) + '" r="' + f(r) + '" fill="#fbfbfb" stroke="#a7adb6" stroke-width="' + f(Math.max(0.5, fw * 0.005)) + '"/>' +
        '<circle cx="' + f(cx - r * 0.35) + '" cy="' + f(y) + '" r="' + f(r * 0.16) + '" fill="#9aa0a9"/>' +
        '<circle cx="' + f(cx + r * 0.35) + '" cy="' + f(y) + '" r="' + f(r * 0.16) + '" fill="#9aa0a9"/>'
    );
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '"><defs>' +
    commonDefs(g) +
    '<linearGradient id="body" x1="0" y1="0" x2="' + W + '" y2="0" gradientUnits="userSpaceOnUse">' +
    '<stop offset="0" stop-color="#d3d8df"/><stop offset="' + (Math.max(0.05, (cx - 1.4 * fw) / W)).toFixed(3) + '" stop-color="#e9ecf0"/>' +
    '<stop offset="' + (cx / W).toFixed(3) + '" stop-color="#fdfdfd"/><stop offset="' + (Math.min(0.95, (cx + 1.4 * fw) / W)).toFixed(3) + '" stop-color="#e9ecf0"/><stop offset="1" stop-color="#d3d8df"/></linearGradient>' +
    '<linearGradient id="vshade" x1="0" y1="' + f(y0) + '" x2="0" y2="' + f(H) + '" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#000" stop-opacity="0.10"/><stop offset="0.35" stop-color="#000" stop-opacity="0"/></linearGradient>' +
    "</defs>" +
    '<path d="' + bodyPath(g, neck) + '" fill="url(#body)"/>' +
    '<path d="' + bodyPath(g, neck) + '" fill="url(#vshade)"/>' +
    // soft chest folds
    '<g filter="url(#soft)" opacity="0.22" stroke="#7d8591" fill="none" stroke-width="' + f(fw * 0.03) + '">' +
    '<path d="M ' + f(cx - 0.9 * fw) + " " + f(vB + 0.5 * fh) + " Q " + f(cx - 0.6 * fw) + " " + f(vB + 0.9 * fh) + " " + f(cx - 0.75 * fw) + " " + f(H) + '"/>' +
    '<path d="M ' + f(cx + 0.9 * fw) + " " + f(vB + 0.5 * fh) + " Q " + f(cx + 0.6 * fw) + " " + f(vB + 0.9 * fh) + " " + f(cx + 0.75 * fw) + " " + f(H) + '"/></g>' +
    // placket
    '<path d="M ' + f(cx - 0.055 * fw) + " " + f(vB) + " L " + f(cx - 0.055 * fw) + " " + f(H + 5) + " M " + f(cx + 0.055 * fw) + " " + f(vB) + " L " + f(cx + 0.055 * fw) + " " + f(H + 5) + '" stroke="#cdd2d9" stroke-width="' + f(Math.max(0.6, fw * 0.007)) + '" fill="none"/>' +
    buttons.join("") +
    shirtCollar(g) +
    "</svg>"
  );
}

function vestSvg(g: Geo): string {
  const { W, H, cx, fw, fh, N, y0, vB } = g;
  const sV = y0 + 1.55 * fh;
  const neck = ["L", f(cx), f(vB), "L", f(cx + N), f(y0)].join(" ");
  const lapel = (dir: 1 | -1) => {
    const sx = (v: number) => cx + dir * v;
    return [
      "M", f(sx(N * 1.02)), f(y0 - 0.02 * fh),
      "L", f(sx(0.03 * fw)), f(sV),
      "L", f(sx(0.36 * fw + N)), f(y0 + 1.0 * fh),
      "L", f(sx(N + 0.36 * fw)), f(y0 + 0.56 * fh),
      "L", f(sx(N + 0.22 * fw)), f(y0 + 0.47 * fh),
      "L", f(sx(N + 0.2 * fw)), f(y0 + 0.08 * fh),
      "Z",
    ].join(" ");
  };
  const shirtV = [
    "M", f(cx - N * 1.04), f(y0 - 0.02 * fh), "L", f(cx + N * 1.04), f(y0 - 0.02 * fh),
    "L", f(cx + 0.03 * fw), f(sV), "L", f(cx - 0.03 * fw), f(sV), "Z",
  ].join(" ");
  const sw = f(Math.max(0.6, fw * 0.007));
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '"><defs>' +
    commonDefs(g) +
    '<linearGradient id="navy" x1="0" y1="0" x2="' + W + '" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#0f1522"/>' +
    '<stop offset="' + (cx / W).toFixed(3) + '" stop-color="#243049"/><stop offset="1" stop-color="#0f1522"/></linearGradient>' +
    '<radialGradient id="shoulderHi" cx="' + f(cx) + '" cy="' + f(g.ys) + '" r="' + f(fw * 1.8) + '" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#5a6a8e" stop-opacity="0.35"/><stop offset="1" stop-color="#5a6a8e" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="lapelL" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f3c5c"/><stop offset="1" stop-color="#1b2438"/></linearGradient>' +
    '<linearGradient id="lapelR" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f3c5c"/><stop offset="1" stop-color="#1b2438"/></linearGradient>' +
    '<linearGradient id="shirtW" x1="0" y1="' + f(y0) + '" x2="0" y2="' + f(H) + '" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f2f4f7"/><stop offset="1" stop-color="#fdfdfd"/></linearGradient>' +
    "</defs>" +
    '<path d="' + bodyPath(g, neck) + '" fill="url(#navy)"/>' +
    '<path d="' + bodyPath(g, neck) + '" fill="url(#shoulderHi)"/>' +
    '<path d="' + shirtV + '" fill="url(#shirtW)"/>' +
    '<path d="M ' + f(cx) + " " + f(vB + 0.04 * fh) + " L " + f(cx) + " " + f(H + 5) + '" stroke="#d6dae0" stroke-width="' + sw + '"/>' +
    shirtCollar(g, 0.82) +
    '<g filter="url(#shadow)" opacity="0.6"><path d="' + lapel(-1) + '" fill="#000" transform="translate(' + f(-fw * 0.02) + ',' + f(fh * 0.015) + ')"/><path d="' + lapel(1) + '" fill="#000" transform="translate(' + f(fw * 0.02) + ',' + f(fh * 0.015) + ')"/></g>' +
    '<path d="' + lapel(-1) + '" fill="url(#lapelL)" stroke="#0b101a" stroke-width="' + sw + '"/>' +
    '<path d="' + lapel(1) + '" fill="url(#lapelR)" stroke="#0b101a" stroke-width="' + sw + '"/>' +
    '<path d="M ' + f(cx - N * 1.02) + " " + f(y0) + " L " + f(cx - 0.03 * fw) + " " + f(sV) + " M " + f(cx + N * 1.02) + " " + f(y0) + " L " + f(cx + 0.03 * fw) + " " + f(sV) + '" stroke="#4a5a7e" stroke-width="' + sw + '" opacity="0.8"/>' +
    "</svg>"
  );
}

function aoDaiSvg(g: Geo): string {
  const { W, H, cx, fw, fh, N, chinY } = g;
  const topSide = chinY + 0.08 * fh;
  const topMid = chinY + 0.14 * fh;
  const botSide = chinY + 0.25 * fh;
  const botMid = chinY + 0.3 * fh;
  const cw = N * 0.98;
  const collar = [
    "M", f(cx - cw), f(topSide), "Q", f(cx), f(topMid + 0.02 * fh), f(cx + cw), f(topSide),
    "L", f(cx + cw * 1.04), f(botSide), "Q", f(cx), f(botMid + 0.03 * fh), f(cx - cw * 1.04), f(botSide), "Z",
  ].join(" ");
  const gb: Geo = { ...g, y0: botSide - 0.02 * fh, N: cw * 1.04 };
  const neck = ["Q", f(cx), f(botMid + 0.03 * fh), f(cx + cw * 1.04), f(gb.y0)].join(" ");
  const closure = "M " + f(cx + cw * 0.35) + " " + f(botMid) + " Q " + f(cx + 0.95 * fw) + " " + f(botMid + 0.15 * fh) + " " + f(cx + 1.25 * fw) + " " + f(chinY + 1.25 * fh);
  const knots: string[] = [];
  for (let t = 0.12; t < 1; t += 0.22) {
    const x0 = cx + cw * 0.35;
    const y0 = botMid;
    const x1 = cx + 0.95 * fw;
    const y1 = botMid + 0.15 * fh;
    const x2 = cx + 1.25 * fw;
    const y2 = chinY + 1.25 * fh;
    const x = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * x1 + t * t * x2;
    const y = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * y1 + t * t * y2;
    knots.push('<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(Math.max(1, fw * 0.018)) + '" fill="#f3f1ec" stroke="#bdb6a8" stroke-width="' + f(Math.max(0.4, fw * 0.004)) + '"/>');
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '"><defs>' +
    commonDefs(g) +
    '<linearGradient id="silk" x1="0" y1="0" x2="' + W + '" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#d8d4cc"/>' +
    '<stop offset="' + (Math.max(0.05, (cx - 1.3 * fw) / W)).toFixed(3) + '" stop-color="#ece9e3"/><stop offset="' + (cx / W).toFixed(3) + '" stop-color="#fbfaf7"/>' +
    '<stop offset="' + (Math.min(0.95, (cx + 1.3 * fw) / W)).toFixed(3) + '" stop-color="#ece9e3"/><stop offset="1" stop-color="#d8d4cc"/></linearGradient>' +
    '<linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0.3" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.55"/><stop offset="0.7" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
    '<linearGradient id="collarG" x1="' + f(cx - cw) + '" y1="0" x2="' + f(cx + cw) + '" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#cfc9bd"/><stop offset="0.25" stop-color="#f1eee8"/><stop offset="0.5" stop-color="#fdfcf9"/><stop offset="0.75" stop-color="#f1eee8"/><stop offset="1" stop-color="#cfc9bd"/></linearGradient>' +
    "</defs>" +
    '<path d="' + bodyPath(gb, neck) + '" fill="url(#silk)"/>' +
    '<path d="' + bodyPath(gb, neck) + '" fill="url(#sheen)" opacity="0.6"/>' +
    '<g filter="url(#soft)" opacity="0.18" stroke="#8b8475" fill="none" stroke-width="' + f(fw * 0.035) + '">' +
    '<path d="M ' + f(cx - 1.0 * fw) + " " + f(botMid + 0.4 * fh) + " Q " + f(cx - 0.7 * fw) + " " + f(botMid + 0.8 * fh) + " " + f(cx - 0.85 * fw) + " " + f(H) + '"/></g>' +
    '<path d="' + closure + '" fill="none" stroke="#cbc4b6" stroke-width="' + f(Math.max(0.7, fw * 0.008)) + '"/>' +
    knots.join("") +
    '<g filter="url(#shadow)" opacity="0.45"><path d="' + collar + '" fill="#000" transform="translate(0,' + f(fh * 0.02) + ')"/></g>' +
    '<path d="' + collar + '" fill="url(#collarG)" stroke="#c9c2b4" stroke-width="' + f(Math.max(0.6, fw * 0.006)) + '"/>' +
    '<path d="M ' + f(cx) + " " + f(topMid + 0.01 * fh) + " L " + f(cx) + " " + f(botMid + 0.02 * fh) + '" stroke="#bdb5a6" stroke-width="' + f(Math.max(0.6, fw * 0.007)) + '"/>' +
    "</svg>"
  );
}

export function buildOutfitSvg(outfit: Exclude<OutfitId, "original">, g: Geo): string {
  if (outfit === "shirt_white") return shirtSvg(g);
  if (outfit === "vest") return vestSvg(g);
  return aoDaiSvg(g);
}

export async function applyOutfit(ctx: OutfitContext, outfit: OutfitId): Promise<OutfitResult> {
  if (outfit === "original") return { applied: false, hairCoverage: 0 };
  const { width: W, height: H, face } = ctx;
  const fw = face.width;
  const fh = face.height;
  const chinY = face.y + fh;
  const mouthX = (face.mouthL.x + face.mouthR.x) / 2;
  const cx = mouthX * 0.6 + (face.x + fw / 2) * 0.4;
  const N = 0.3 * fw;
  const y0 = chinY + 0.12 * fh;
  const ys = chinY + 0.0 * fh;

  const warnings: string[] = [];
  if (H - y0 < H * 0.12) {
    warnings.push("Cằm quá sát mép dưới khung — không đủ chỗ hiển thị cổ áo. Hãy bấm “Tự sửa nhanh” hoặc chụp lùi xa hơn.");
  }

  const skin = sampleColor(ctx, cx - fw * 0.12, chinY + fh * 0.03, cx + fw * 0.12, chinY + fh * 0.1);
  const clothingStart = findClothingStart(ctx, cx, skin);
  const vDefault = y0 + 0.3 * fh;
  const vB = Math.max(y0 + 0.08 * fh, Math.min(vDefault, clothingStart - 0.03 * fh));

  const hair = buildHairMask(ctx);

  const geo: Geo = { W, H, cx, fw, fh, chinY, N, y0, vB, ys };
  const svg = buildOutfitSvg(outfit, geo);
  const { data: layer } = await sharp(Buffer.from(svg))
    .resize(W, H, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Zone used for occlusion measurement: collar + shoulders.
  const zoneY0 = Math.floor(y0);
  const zoneY1 = Math.min(H, Math.ceil(chinY + fh * 1.0));
  let zone = 0;
  let zoneHair = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const a = layer[i * 4 + 3] / 255;
      if (a <= 0) continue;
      const inZone = y >= zoneY0 && y < zoneY1 && ctx.matte[i] >= 128;
      if (inZone) {
        zone++;
        if (hair[i]) zoneHair++;
      }
      if (ctx.faceLock[i]) continue; // FACE LOCK — never touch
      const ga = hair[i] ? 0 : a;
      if (ga <= 0) continue;
      const di = i * 3;
      ctx.fg[di] = Math.round(layer[i * 4] * ga + ctx.fg[di] * (1 - ga));
      ctx.fg[di + 1] = Math.round(layer[i * 4 + 1] * ga + ctx.fg[di + 1] * (1 - ga));
      ctx.fg[di + 2] = Math.round(layer[i * 4 + 2] * ga + ctx.fg[di + 2] * (1 - ga));
    }
  }
  const hairCoverage = zone ? zoneHair / zone : 0;
  if (hairCoverage > 0.1) {
    warnings.push(
      "Tóc dài đang che vai/cổ áo (" + Math.round(hairCoverage * 100) + "%) — trang phục được ghép phía sau tóc. Nếu chưa tự nhiên, hãy vén/buộc tóc gọn ra sau hoặc chọn “Giữ áo gốc”."
    );
  }

  const leftTop = shoulderTopAt(ctx, cx - fw * 1.15, hair);
  const rightTop = shoulderTopAt(ctx, cx + fw * 1.15, hair);
  if (leftTop != null && rightTop != null && Math.abs(leftTop - rightTop) > fh * 0.22) {
    warnings.push("Hai vai đang lệch/nghiêng — cổ áo có thể không cân. Hãy ngồi thẳng, hai vai ngang rồi chụp lại.");
  }
  if (Math.abs(ctx.rollDeg) > 6) {
    warnings.push("Đầu đang nghiêng " + Math.abs(ctx.rollDeg).toFixed(1) + "° — hãy bấm “Tự sửa nhanh” để chỉnh thẳng trước khi ghép trang phục.");
  }

  return {
    applied: true,
    warning: warnings.length ? warnings.join(" ") : undefined,
    hairCoverage,
    geometry: { cx, chinY, neckHalf: N, collarTop: y0, vBottom: vB },
  };
}
