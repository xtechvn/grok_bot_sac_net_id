import sharp from "sharp";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OutfitId } from "../config.js";
import type { FaceDetection } from "./vision.js";

/**
 * Photographic garment compositing for ID photos (100% local, deterministic):
 *  - real studio photos of each garment (chroma-keyed offline by scripts/build-outfit-assets.mjs
 *    into RGBA PNGs with measured anchors: neck cavity, collar top, V-notch, shoulder tips),
 *  - scaled from the person's real shoulder width (MODNet matte) / neck width and aligned on
 *    the chin + neck centre (YuNet landmarks),
 *  - the customer's OLD torso and collar are painted out first (they become background), the
 *    garment is composited, and only the real face, jaw, neck skin and hair are kept on top,
 *  - the neck cavity of the collar is filled with the collar's own inner shade (like a real
 *    shirt worn on a neck), exposure gently matched to the portrait,
 *  - real fit / occlusion warnings. FACE LOCK pixels are never touched.
 */

export interface OutfitContext {
  width: number;
  height: number;
  /** Foreground estimate (RGB, mutated in place). */
  fg: Buffer;
  /** Geometry-only original pixels (RGB). */
  geom: Buffer;
  /** Person matte 0..255 (mutated in place: becomes the final foreground coverage). */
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
  geometry?: { cx: number; chinY: number; scale: number; collarTop: number; notchY: number; shoulderW: number; neckW: number; clothingStart: number };
}

export type GarmentId = Exclude<OutfitId, "original">;

export interface GarmentAnchors {
  width: number;
  height: number;
  cavityCx: number;
  collarTopY: number;
  cavityTopY: number;
  notchY: number;
  cavityL: number;
  cavityR: number;
  shoulderY: number;
  shoulderL: number;
  shoulderR: number;
}

interface GarmentTemplate {
  rgba: Buffer;
  /** 255 where the garment is BEHIND the neck (collar opening + back collar band), 0 = in front. */
  behind: Buffer;
  width: number;
  height: number;
  anchors: GarmentAnchors;
}

/** Per-garment placement: where the back-collar top sits relative to the chin (× face height). */
const COLLAR_TOP_FROM_CHIN: Record<GarmentId, number> = {
  shirt_white: -0.06,
  vest: -0.04,
  ao_dai: -0.06,
};

/** Collar opening width relative to the real neck width (a standing áo dài collar is snug). */
const NECK_FIT: Record<GarmentId, number> = {
  shirt_white: 1.1,
  vest: 1.1,
  ao_dai: 0.85,
};

function assetsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "..", "assets", "outfits"), // server/services → server/assets (tsx) | dist/server/services → dist/server/assets
    resolve(process.cwd(), "server", "assets", "outfits"),
    resolve(process.cwd(), "dist", "server", "assets", "outfits"),
  ];
  for (const c of candidates) if (existsSync(join(c, "anchors.json"))) return c;
  throw new Error("Outfit templates not found (server/assets/outfits)");
}

let anchorsCache: Record<GarmentId, GarmentAnchors> | null = null;
const templateCache = new Map<GarmentId, Promise<GarmentTemplate>>();

export function getGarmentAnchors(id: GarmentId): GarmentAnchors {
  if (!anchorsCache) anchorsCache = JSON.parse(readFileSync(join(assetsDir(), "anchors.json"), "utf8"));
  return anchorsCache![id];
}

/** Load the RGBA template once; fill the neck cavity with the collar's inner shade. */
export function loadGarment(id: GarmentId): Promise<GarmentTemplate> {
  let p = templateCache.get(id);
  if (!p) {
    p = (async () => {
      const anchors = getGarmentAnchors(id);
      const { data, info } = await sharp(join(assetsDir(), id + ".png"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const behind = fillCavity(data, info.width, info.height, anchors);
      return { rgba: data, behind, width: info.width, height: info.height, anchors };
    })();
    p.catch(() => templateCache.delete(id));
    templateCache.set(id, p);
  }
  return p;
}

/** Inside of the collar (what a worn collar shows around the neck): darker collar colour, opaque. */
function fillCavity(rgba: Buffer, w: number, h: number, a: GarmentAnchors): Buffer {
  const behind = Buffer.alloc(w * h);
  const cavBottom = new Int32Array(w).fill(-1);
  const A = (x: number, y: number) => rgba[(y * w + x) * 4 + 3];
  const cx = Math.round(a.cavityCx);
  const y0 = Math.max(0, a.collarTopY);
  const y1 = Math.min(h - 1, a.notchY + 2);
  for (let y = y0; y <= y1; y++) {
    if (A(cx, y) >= 128) continue;
    let L = cx;
    let R = cx;
    while (L > 0 && A(L - 1, y) < 250) L--;
    while (R < w - 1 && A(R + 1, y) < 250) R++;
    if (L === 0 || R === w - 1) continue;
    // collar colour just outside the opening
    const ref = [0, 0, 0];
    let n = 0;
    for (const x of [L - 1, L - 2, L - 3, R + 1, R + 2, R + 3]) {
      if (x < 0 || x >= w) continue;
      const i = (y * w + x) * 4;
      ref[0] += rgba[i];
      ref[1] += rgba[i + 1];
      ref[2] += rgba[i + 2];
      n++;
    }
    if (!n) continue;
    const t = (y - y0) / Math.max(1, y1 - y0);
    const shade = 0.88 - 0.2 * t;
    for (let x = L; x <= R; x++) {
      const i = (y * w + x) * 4;
      const al = rgba[i + 3] / 255;
      // soft radial darkening toward the middle (neck shadow)
      const m = 1 - 0.12 * (1 - Math.abs((x - (L + R) / 2) / Math.max(1, (R - L) / 2)));
      for (let k = 0; k < 3; k++) {
        const s = (ref[k] / n) * shade * m;
        rgba[i + k] = Math.round(rgba[i + k] * al + s * (1 - al));
      }
      rgba[i + 3] = 255;
      cavBottom[x] = Math.max(cavBottom[x], y);
    }
  }
  // back collar band: everything above the opening in its columns is behind the neck
  for (let x = 0; x < w; x++) {
    for (let y = 0; y <= cavBottom[x]; y++) behind[y * w + x] = 255;
  }
  return behind;
}

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const dist3 = (a: number[], r: number, g: number, b: number) =>
  Math.sqrt((a[0] - r) ** 2 + (a[1] - g) ** 2 + (a[2] - b) ** 2);

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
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

interface SkinModel {
  rb: number;
  rg: number;
  lum: number;
}

/** Skin statistics from the locked face (cheek band), original pixels. */
function skinModel(ctx: OutfitContext): SkinModel | null {
  const { width, geom, faceLock, face } = ctx;
  const y0 = Math.floor(face.y + face.height * 0.45);
  const y1 = Math.ceil(face.y + face.height * 0.85);
  const rb: number[] = [];
  const rg: number[] = [];
  const ls: number[] = [];
  for (let y = Math.max(0, y0); y < Math.min(ctx.height, y1); y++) {
    for (let x = Math.max(0, Math.floor(face.x)); x < Math.min(width, Math.ceil(face.x + face.width)); x++) {
      const i = y * width + x;
      if (!faceLock[i]) continue;
      const r = geom[i * 3];
      const g = geom[i * 3 + 1];
      const b = geom[i * 3 + 2];
      rb.push(r - b);
      rg.push(r - g);
      ls.push(lum(r, g, b));
    }
  }
  if (ls.length < 50) return null;
  return { rb: median(rb), rg: median(rg), lum: median(ls) };
}

function isSkin(s: SkinModel, r: number, g: number, b: number): boolean {
  const l = lum(r, g, b);
  const rb = r - b;
  const rg = r - g;
  return (
    rb >= Math.max(8, s.rb * 0.3) && // shadowed jaw/neck skin picks up bounce light from a coloured backdrop
    rb <= s.rb * 2.2 + 30 &&
    rg >= Math.max(2, s.rg * 0.18) &&
    l >= s.lum * 0.3 &&
    l <= Math.min(255, s.lum * 1.3 + 25)
  );
}

/** Person width (matte) in a row: [left, right] or null. */
function rowExtent(ctx: OutfitContext, y: number): [number, number] | null {
  const yi = Math.max(0, Math.min(ctx.height - 1, Math.round(y)));
  let l = -1;
  let r = -1;
  for (let x = 0; x < ctx.width; x++) {
    if (ctx.matte[yi * ctx.width + x] >= 128) {
      if (l < 0) l = x;
      r = x;
    }
  }
  return l < 0 ? null : [l, r];
}

/** Neck width: contiguous skin run around cx just below the chin. */
function neckWidth(ctx: OutfitContext, cx: number, chinY: number, skin: SkinModel | null): number {
  const { width, geom, face } = ctx;
  if (!skin) return face.width * 0.55;
  const ws: number[] = [];
  for (const fy of [0.06, 0.1, 0.14]) {
    const y = Math.round(chinY + face.height * fy);
    if (y < 0 || y >= ctx.height) continue;
    const ok = (x: number) => {
      const i = (y * width + x) * 3;
      return isSkin(skin, geom[i], geom[i + 1], geom[i + 2]);
    };
    let L = Math.round(cx);
    let R = L;
    if (!ok(L)) continue;
    while (L > 0 && ok(L - 1)) L--;
    while (R < width - 1 && ok(R + 1)) R++;
    ws.push(R - L + 1);
  }
  const w = ws.length ? median(ws) : face.width * 0.55;
  return Math.max(face.width * 0.4, Math.min(face.width * 0.8, w));
}

/**
 * Real chin line: the strongest skin→shadow luminance edge below the mouth on the centre column
 * (the YuNet box bottom usually sits below the actual chin).
 */
export function findChinY(ctx: OutfitContext, cx: number): number {
  const { width, height, geom, face } = ctx;
  const eyeY = (face.eyeL.y + face.eyeR.y) / 2;
  const mouthY = (face.mouthL.y + face.mouthR.y) / 2;
  const E = Math.max(4, mouthY - eyeY);
  const boxChin = face.y + face.height;
  const y0 = Math.round(mouthY + 0.25 * E);
  const y1 = Math.round(Math.min(height - 3, mouthY + 1.0 * E, boxChin + 0.05 * face.height));
  const half = Math.max(2, Math.round(face.width * 0.12));
  const rowLum: number[] = [];
  for (let y = 0; y < height; y++) rowLum.push(0);
  for (let y = Math.max(0, y0 - 3); y <= Math.min(height - 1, y1 + 3); y++) {
    let s = 0;
    let n = 0;
    for (let x = Math.max(0, Math.round(cx) - half); x <= Math.min(width - 1, Math.round(cx) + half); x++) {
      const i = (y * width + x) * 3;
      s += lum(geom[i], geom[i + 1], geom[i + 2]);
      n++;
    }
    rowLum[y] = n ? s / n : 0;
  }
  let best = -1;
  let bestY = -1;
  for (let y = Math.max(2, y0); y <= y1; y++) {
    const d = (rowLum[y - 2] + rowLum[y - 1]) / 2 - (rowLum[y + 1] + rowLum[y + 2]) / 2;
    if (d > best) {
      best = d;
      bestY = y;
    }
  }
  if (bestY < 0 || best < 6) return Math.min(boxChin, mouthY + 0.55 * E);
  return bestY;
}

/** First row below the chin where the centre column stops being neck skin (old clothing starts). */
function findClothingStart(ctx: OutfitContext, cx: number, chinY: number, skin: SkinModel | null): number {
  const { width, height, geom, face } = ctx;
  if (!skin) return chinY + face.height * 0.25;
  const half = Math.max(2, Math.round(face.width * 0.08));
  let run = 0;
  for (let y = Math.floor(chinY + face.height * 0.03); y < height; y++) {
    let ok = 0;
    let n = 0;
    for (let x = Math.max(0, Math.round(cx) - half); x <= Math.min(width - 1, Math.round(cx) + half); x++) {
      const i = (y * width + x) * 3;
      if (isSkin(skin, geom[i], geom[i + 1], geom[i + 2])) ok++;
      n++;
    }
    if (n && ok / n < 0.5) {
      run++;
      if (run >= 3) return y - 2;
    } else run = 0;
  }
  return height;
}

export async function applyOutfit(ctx: OutfitContext, outfit: OutfitId): Promise<OutfitResult> {
  if (outfit === "original") return { applied: false, hairCoverage: 0 };
  const tpl = await loadGarment(outfit);
  const a = tpl.anchors;
  const { width: W, height: H, face, fg, matte, geom, faceLock } = ctx;
  const fw = face.width;
  const fh = face.height;
  const mouthX = (face.mouthL.x + face.mouthR.x) / 2;
  const cx = mouthX * 0.6 + (face.x + fw / 2) * 0.4;
  const chinY = findChinY(ctx, cx);

  const warnings: string[] = [];
  if (H - chinY < H * 0.14) {
    warnings.push("Cằm quá sát mép dưới khung — không đủ chỗ hiển thị cổ áo. Hãy bấm “Tự sửa nhanh” hoặc chụp lùi xa hơn.");
  }

  const skin = skinModel(ctx);
  const neckW = neckWidth(ctx, cx, chinY, skin);
  const clothingStart = findClothingStart(ctx, cx, chinY, skin);

  // Person shoulder width from the real matte (clamped to anatomical range; if the person
  // touches both frame edges the frame is narrower than the shoulders).
  const ext = rowExtent(ctx, chinY + fh * 0.85);
  let shoulderW = ext ? ext[1] - ext[0] : fw * 2.4;
  if (ext && ext[0] <= 1 && ext[1] >= W - 2) shoulderW = Math.max(shoulderW, fw * 2.4);
  shoulderW = Math.max(fw * 2.0, Math.min(fw * 3.0, shoulderW));

  const tplShoulder = a.shoulderR - a.shoulderL;
  const tplCavity = a.cavityR - a.cavityL;
  const sShoulder = shoulderW / tplShoulder;
  // The collar opening must hug the real neck: the neck decides the scale, the shoulders only nudge it.
  const sNeck = (neckW * NECK_FIT[outfit]) / tplCavity;
  const scale = Math.max(sNeck * 0.8, Math.min(sNeck * 1.15, sShoulder));

  // Vertical: back-collar top just under the chin, but lift the garment so its V-notch is no lower
  // than where the real neck skin ends (old collar) — no synthetic neck is ever generated.
  const defaultNotch = chinY + COLLAR_TOP_FROM_CHIN[outfit] * fh + (a.notchY - a.collarTopY) * scale;
  const notchTarget = Math.min(defaultNotch, Math.max(chinY + 0.14 * fh, clothingStart + 0.03 * fh));
  const rw = Math.max(8, Math.round(tpl.width * scale));
  const rh = Math.max(8, Math.round(tpl.height * scale));
  const ox = Math.round(cx - a.cavityCx * scale);
  const oy = Math.round(notchTarget - a.notchY * scale);
  const notchOut = oy + a.notchY * scale;
  const collarTopOut = oy + a.collarTopY * scale;
  const cavL = ox + a.cavityL * scale;
  const cavR = ox + a.cavityR * scale;

  const { data: layer } = await sharp(tpl.rgba, { raw: { width: tpl.width, height: tpl.height, channels: 4 } })
    .resize(rw, rh, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const behindL = await sharp(tpl.behind, { raw: { width: tpl.width, height: tpl.height, channels: 1 } })
    .resize(rw, rh, { fit: "fill", kernel: "nearest" })
    .extractChannel(0)
    .raw()
    .toBuffer();

  // Gentle exposure match: garments were shot at studio exposure; follow the portrait's key light.
  let gain = 1;
  if (skin) gain = Math.max(0.93, Math.min(1.04, Math.pow(skin.lum / 160, 0.25)));

  const hair = buildHairMask(ctx);
  // measured on the ORIGINAL silhouette (before the old clothing is painted out)
  const leftTop = shoulderTopAt(ctx, cx - fw * 1.15, hair);
  const rightTop = shoulderTopAt(ctx, cx + fw * 1.15, hair);

  // Which person pixels stay IN FRONT of the garment: face, hair, everything above the neckline,
  // and the real neck skin inside the collar opening. Everything else (old collar, old shirt,
  // old shoulders) is painted out — it becomes background or is covered by the new garment.
  const mouthY = (face.mouthL.y + face.mouthR.y) / 2;
  const headLine = Math.min(chinY, mouthY); // head + ears; below it only skin/hair are kept
  const headHalf = fw * 0.72;
  const neckColHalf = Math.max((cavR - cavL) / 2, neckW / 2) + 0.04 * fw;
  const over = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (faceLock[i] || hair[i] || (y <= headLine && Math.abs(x - cx) <= headHalf)) {
        over[i] = 255;
        continue;
      }
      // below the ears: only real skin (jaw, neck) inside the neck column stays in front
      // jaw → neck column: tapers from the jaw width (at the mouth line) to the real neck width
      const tJ = Math.max(0, Math.min(1, (y - headLine) / Math.max(1, chinY + 0.08 * fh - headLine)));
      const colHalf = fw * 0.5 * (1 - tJ) + neckColHalf * tJ;
      if (skin && y < notchOut + 0.02 * fh) {
        // The collar wraps the neck: skin is in front inside the opening / back band; where there is
        // no garment it is kept only in the jaw→neck column (never stray old-clothing colours).
        const u = x - ox;
        const v = y - oy;
        const inTpl = u >= 0 && u < rw && v >= 0 && v < rh;
        const garmentOpaque = inTpl && layer[(v * rw + u) * 4 + 3] >= 128;
        const behind = garmentOpaque && behindL[v * rw + u] > 0;
        const allowed = behind || (!garmentOpaque && Math.abs(x - cx) <= colHalf);
        // decontaminated colour (fg), so anti-aliased jaw edges are not rejected for old-bg tint
        if (allowed && isSkin(skin, fg[i * 3], fg[i * 3 + 1], fg[i * 3 + 2])) over[i] = 255;
      }
    }
  }
  // soft (1 px) edge between kept skin and the garment
  const overSoft = await sharp(over, { raw: { width: W, height: H, channels: 1 } }).blur(0.9).extractChannel(0).raw().toBuffer();

  let zone = 0;
  let zoneHair = 0;
  const zoneY0 = Math.floor(chinY);
  const zoneY1 = Math.min(H, Math.ceil(chinY + fh));
  for (let y = 0; y < H; y++) {
    const v = Math.min(rh - 1, y - oy); // replicate the bottom row if the frame is taller than the template
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (faceLock[i]) continue; // FACE LOCK — never touch
      const u = x - ox;
      let ga = 0;
      let gr = 0;
      let gg = 0;
      let gb = 0;
      if (u >= 0 && u < rw && v >= 0) {
        const t = (v * rw + u) * 4;
        ga = layer[t + 3] / 255;
        gr = Math.min(255, layer[t] * gain);
        gg = Math.min(255, layer[t + 1] * gain);
        gb = Math.min(255, layer[t + 2] * gain);
      }
      if (y >= zoneY0 && y < zoneY1 && ga > 0.5 && matte[i] >= 128) {
        zone++;
        if (hair[i]) zoneHair++;
      }
      const keep = hair[i] || (y <= headLine && Math.abs(x - cx) <= headHalf) ? 1 : overSoft[i] / 255;
      const pa = (matte[i] / 255) * keep;
      const A = pa + ga * (1 - pa);
      if (A <= 0.001) {
        matte[i] = 0;
        continue;
      }
      const di = i * 3;
      fg[di] = Math.round((fg[di] * pa + gr * ga * (1 - pa)) / A);
      fg[di + 1] = Math.round((fg[di + 1] * pa + gg * ga * (1 - pa)) / A);
      fg[di + 2] = Math.round((fg[di + 2] * pa + gb * ga * (1 - pa)) / A);
      matte[i] = Math.round(A * 255);
    }
  }

  const hairCoverage = zone ? zoneHair / zone : 0;
  if (hairCoverage > 0.1) {
    warnings.push(
      "Tóc dài đang che vai/cổ áo (" + Math.round(hairCoverage * 100) + "%) — trang phục được ghép phía sau tóc. Nếu chưa tự nhiên, hãy vén/buộc tóc gọn ra sau hoặc chọn “Giữ áo gốc”."
    );
  }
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
    geometry: { cx, chinY, scale, collarTop: collarTopOut, notchY: notchOut, shoulderW, neckW, clothingStart },
  };
}
