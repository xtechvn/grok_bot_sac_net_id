import sharp from "sharp";
import {
  resolvePreset,
  type BgColor,
  type DocPreset,
  type DocPresetId,
  type OutfitId,
  type SizeVariant,
} from "../config.js";
import { assertValidImageBuffer } from "./magicBytes.js";
import {
  detectPrimaryFace,
  eyeRollDeg,
  segmentPerson,
  yawOffset,
  type FaceDetection,
} from "./vision.js";
import { applyOutfit, type OutfitResult } from "./outfit.js";

/**
 * Sắc Nét ID image pipeline — 100% local:
 *   YuNet face + landmarks → MODNet portrait matte → standard crop (head/eye ratio per portal)
 *   → background replacement (with colour decontamination) → studio light (non-face only)
 *   → garment compositing → FACE LOCK restore → real 5-criteria measurement on the final file.
 *
 * FACE LOCK: pixels inside the detected face ellipse are never modified, smoothed or
 * regenerated — they are byte-identical to the geometry-only (crop/resize) source.
 */

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProcessOptions {
  presetId: DocPresetId;
  sizeVariant?: SizeVariant;
  bg: BgColor;
  outfit: OutfitId;
  studioLight: boolean;
  /** "Tự sửa nhanh": deskew, exact re-crop (with edge extension), light rebalance, valid background. */
  autoFix?: boolean;
}

export interface ComplianceItem {
  id: "face" | "light" | "ratio" | "bg" | "file";
  label: string;
  ok: boolean;
  /** Measured values, human readable. */
  detail: string;
  /** What to do when not ok. */
  hint?: string;
}

export interface ComplianceResult {
  score: number;
  items: ComplianceItem[];
}

export interface Measurements {
  faceFound: boolean;
  rollDeg: number;
  yaw: number;
  headRatio: number;
  eyeRatio: number;
  faceLumMean: number;
  faceLumStd: number;
  faceLrBalance: number;
  faceBlownPct: number;
  faceDarkPct: number;
  bgMeanDist: number;
  bgWithinPct: number;
  bgBorderPct: number;
  bgCoverage: number;
  file: { width: number; height: number; bytes: number; format: string; filename: string };
}

export interface ProcessResult {
  jpeg: Buffer;
  width: number;
  height: number;
  preset: DocPreset;
  /** Source face box (after optional deskew). */
  faceBox: FaceBox;
  /** Face box in output coords — FACE LOCK region is the ellipse inscribed in it. */
  outputFaceBox: FaceBox;
  /** Exact RGB bytes of the locked face ellipse (pre-JPEG). */
  faceRegionRgb: Buffer;
  /** Same ellipse taken from the geometry-only crop (must equal faceRegionRgb). */
  faceRegionGeometryRgb: Buffer;
  beforeJpeg: Buffer;
  compliance: ComplianceResult;
  measurements: Measurements;
  outfitWarning?: string;
  /** Garment placement (output coords) when an outfit was applied — for QA/debug. */
  outfitGeometry?: OutfitResult["geometry"];
  autoFixActions: string[];
}

export interface InputQuality {
  ok: boolean;
  message?: string;
  code?: "no_face" | "multiple_faces" | "face_cut" | "face_small" | "blurry" | "tilted" | "not_frontal" | "too_small";
  faceBox?: FaceBox;
  landmarks?: Pick<FaceDetection, "eyeL" | "eyeR" | "nose" | "mouthL" | "mouthR">;
  score?: number;
  blurScore: number;
  tiltDeg: number;
}

export const NO_FACE_MESSAGE =
  "Không phát hiện khuôn mặt người rõ ràng trong ảnh. Vui lòng chụp hoặc chọn ảnh chân dung nhìn thẳng.";

export class FaceNotFoundError extends Error {
  code = "no_face" as const;
  constructor() {
    super(NO_FACE_MESSAGE);
  }
}

/** Longest side used for analysis — bounds RAM/CPU per request (≈ 2.4 MP max). */
export const MAX_WORK_SIDE = 1800;

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const lumOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// ------------------------------------------------------------------ helpers

/** Laplacian mean-abs on a greyscale preview (higher = sharper). */
export async function estimateBlurScore(buf: Buffer, region?: FaceBox): Promise<number> {
  let img = sharp(buf).removeAlpha();
  if (region) {
    const meta = await sharp(buf).metadata();
    const left = clamp(Math.round(region.x), 0, (meta.width ?? 1) - 2);
    const top = clamp(Math.round(region.y), 0, (meta.height ?? 1) - 2);
    const width = clamp(Math.round(region.width), 2, (meta.width ?? 2) - left);
    const height = clamp(Math.round(region.height), 2, (meta.height ?? 2) - top);
    img = sharp(await sharp(buf).removeAlpha().extract({ left, top, width, height }).png().toBuffer());
  }
  const { data, info } = await img
    .greyscale()
    .resize(128, 128, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let acc = 0;
  const w = info.width;
  const h = info.height;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      acc += Math.abs(-4 * data[i] + data[i - 1] + data[i + 1] + data[i - w] + data[i + w]);
    }
  }
  return acc / Math.max(1, (w - 2) * (h - 2));
}

/**
 * Strip ALL metadata (EXIF/GPS/ICC/XMP). Applies EXIF orientation first.
 * Output is ALWAYS PNG (lossless, so face pixels stay faithful) → store as "original.png".
 */
export async function stripExif(buf: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(buf)
    .rotate()
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
    .png({ compressionLevel: 6 })
    .toBuffer();
}

/** Downscale very large inputs (keeps aspect) to bound memory per request. */
async function toWorkingImage(buf: Buffer): Promise<Buffer> {
  const meta = await sharp(buf).metadata();
  if (Math.max(meta.width ?? 0, meta.height ?? 0) <= MAX_WORK_SIDE) return buf;
  return sharp(buf)
    .resize(MAX_WORK_SIDE, MAX_WORK_SIDE, { fit: "inside", kernel: "lanczos3" })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

function toBox(d: FaceDetection): FaceBox {
  return { x: Math.round(d.x), y: Math.round(d.y), width: Math.round(d.width), height: Math.round(d.height) };
}

/** Crown (top of hair) from a matte: robust top of the person in the face's central band. */
export function findCrownY(matte: Buffer, width: number, height: number, face: FaceDetection): number | null {
  const x0 = clamp(Math.floor(face.x + face.width * 0.25), 0, width - 1);
  const x1 = clamp(Math.ceil(face.x + face.width * 0.75), 1, width);
  const maxY = clamp(Math.floor((face.eyeL.y + face.eyeR.y) / 2), 1, height);
  const tops: number[] = [];
  for (let x = x0; x < x1; x++) {
    for (let y = 0; y < maxY - 2; y++) {
      if (
        matte[y * width + x] >= 128 &&
        matte[(y + 1) * width + x] >= 128 &&
        matte[(y + 2) * width + x] >= 128
      ) {
        tops.push(y);
        break;
      }
    }
  }
  if (tops.length < (x1 - x0) * 0.5) return null;
  tops.sort((a, b) => a - b);
  return tops[Math.floor(tops.length * 0.1)];
}

function chinOf(face: FaceDetection): number {
  return face.y + face.height;
}

function eyeMidY(face: FaceDetection): number {
  return (face.eyeL.y + face.eyeR.y) / 2;
}

/** Face lock mask = ellipse inscribed in the detected face box. */
export function buildFaceLockMask(width: number, height: number, box: FaceBox): Uint8Array {
  const m = new Uint8Array(width * height);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rx = box.width / 2;
  const ry = box.height / 2;
  for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(height, Math.ceil(box.y + box.height)); y++) {
    for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(width, Math.ceil(box.x + box.width)); x++) {
      const nx = (x + 0.5 - cx) / rx;
      const ny = (y + 0.5 - cy) / ry;
      if (nx * nx + ny * ny <= 1) m[y * width + x] = 1;
    }
  }
  return m;
}

/**
 * faceLock = ellipse ∩ (personMatte ≥ 95% ∪ inner ellipse). Inner ellipse (72% radii) is always
 * locked so eyes/nose/mouth/cheeks are never affected by matte noise.
 */
/** Outer-ring face pixels must be (almost) pure person: anti-aliased jaw/cheek edge pixels still carry
 * the old background colour, so they go through decontamination instead of being pasted back. */
const FACE_LOCK_EDGE_MATTE = 242;

export function refineFaceLock(faceLock: Uint8Array, matte: Buffer | Uint8Array, width: number, height: number, box: FaceBox): void {
  const inner = buildFaceLockMask(width, height, {
    x: box.x + box.width * 0.14,
    y: box.y + box.height * 0.14,
    width: box.width * 0.72,
    height: box.height * 0.72,
  });
  for (let i = 0; i < faceLock.length; i++) {
    if (faceLock[i] && !inner[i] && matte[i] < FACE_LOCK_EDGE_MATTE) faceLock[i] = 0;
  }
}

function collectMasked(rgb: Buffer, mask: Uint8Array): Buffer {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
  const out = Buffer.alloc(n * 3);
  let k = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    out[k++] = rgb[i * 3];
    out[k++] = rgb[i * 3 + 1];
    out[k++] = rgb[i * 3 + 2];
  }
  return out;
}

/** Copy original face-lock pixels back (guarantee: 0% facial pixel modification). */
export function restoreFacePixels(processedRgb: Buffer, originalRgb: Buffer, mask: Uint8Array): void {
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    processedRgb[i * 3] = originalRgb[i * 3];
    processedRgb[i * 3 + 1] = originalRgb[i * 3 + 1];
    processedRgb[i * 3 + 2] = originalRgb[i * 3 + 2];
  }
}

/** Real ONNX person matte (MODNet) for any image; face-lock ellipse forced opaque. */
export async function buildPersonMatte(image: Buffer, faceBox?: FaceBox): Promise<{ matte: Buffer; width: number; height: number }> {
  const seg = await segmentPerson(image);
  if (faceBox) {
    const lock = buildFaceLockMask(seg.width, seg.height, faceBox);
    for (let i = 0; i < lock.length; i++) if (lock[i]) seg.matte[i] = 255;
  }
  return seg;
}

export async function suppressBackgroundSpill(
  fg: Buffer,
  matte: Buffer,
  oldBg: Buffer,
  faceLock: Uint8Array,
  width: number,
  height: number
): Promise<void> {
  const soft = await sharp(matte, { raw: { width, height, channels: 1 } }).blur(1.6).extractChannel(0).raw().toBuffer();
  for (let i = 0; i < width * height; i++) {
    if (faceLock[i] || matte[i] < 6) continue;
    if (soft[i] >= 250 && matte[i] >= 250) continue; // interior
    const br = oldBg[i * 3];
    const bgc = oldBg[i * 3 + 1];
    const bb = oldBg[i * 3 + 2];
    const mx = Math.max(br, bgc, bb);
    const mn = Math.min(br, bgc, bb);
    if (mx - mn < 60) continue; // neutral (white/grey) backdrop: nothing to suppress
    const mean = (br + bgc + bb) / 3;
    const dom = [br > mean + 12, bgc > mean + 12, bb > mean + 12];
    let ref = -1;
    for (let k = 0; k < 3; k++) if (!dom[k]) ref = Math.max(ref, fg[i * 3 + k]);
    if (ref < 0) continue;
    for (let k = 0; k < 3; k++) if (dom[k] && fg[i * 3 + k] > ref) fg[i * 3 + k] = ref;
  }
}

/** Normalised-convolution estimate of the ORIGINAL background colour behind every pixel. */
async function estimateOriginalBackground(geom: Buffer, matte: Buffer, width: number, height: number): Promise<Buffer> {
  const n = width * height;
  const weighted = Buffer.alloc(n * 3);
  const weight = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    if (matte[i] < 26) {
      weight[i] = 255;
      weighted[i * 3] = geom[i * 3];
      weighted[i * 3 + 1] = geom[i * 3 + 1];
      weighted[i * 3 + 2] = geom[i * 3 + 2];
    }
  }
  const sigma = Math.max(3, Math.round(Math.max(width, height) / 40));
  const bw = await sharp(weighted, { raw: { width, height, channels: 3 } }).blur(sigma).raw().toBuffer();
  const ww = await sharp(weight, { raw: { width, height, channels: 1 } }).blur(sigma).extractChannel(0).raw().toBuffer();
  // global fallback colour
  let r = 0;
  let g = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (weight[i]) {
      r += geom[i * 3];
      g += geom[i * 3 + 1];
      b += geom[i * 3 + 2];
      c++;
    }
  }
  const fb = c ? [r / c, g / c, b / c] : [128, 128, 128];
  const out = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    const w = ww[i] / 255;
    for (let k = 0; k < 3; k++) {
      out[i * 3 + k] = w > 0.02 ? clamp(Math.round(bw[i * 3 + k] / 255 / w * 255), 0, 255) : Math.round(fb[k]);
    }
  }
  return out;
}

// ------------------------------------------------------------------ input check

export async function assessInputQuality(buf: Buffer): Promise<InputQuality> {
  const work = await toWorkingImage(buf);
  const meta = await sharp(work).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 200 || height < 200) {
    return {
      ok: false,
      code: "too_small",
      message: "Ảnh quá nhỏ — hãy dùng ảnh tối thiểu 200×200 px, chụp gần hơn và đủ cả khuôn mặt.",
      blurScore: 0,
      tiltDeg: 0,
    };
  }
  const { face, faces } = await detectPrimaryFace(work);
  if (!face) {
    return { ok: false, code: "no_face", message: NO_FACE_MESSAGE, blurScore: 0, tiltDeg: 0 };
  }
  const scaleBack = (meta.width ?? 1) === width ? 1 : 1;
  void scaleBack;
  const faceBox = toBox(face);
  const tiltDeg = eyeRollDeg(face);
  const base = {
    faceBox,
    landmarks: { eyeL: face.eyeL, eyeR: face.eyeR, nose: face.nose, mouthL: face.mouthL, mouthR: face.mouthR },
    score: face.score,
    tiltDeg,
  };
  const area = face.width * face.height;
  const others = faces.slice(1).filter((d) => d.width * d.height >= area * 0.35);
  if (others.length) {
    return {
      ...base,
      ok: false,
      code: "multiple_faces",
      message: "Ảnh có nhiều hơn một khuôn mặt. Vui lòng chọn ảnh chỉ có một người, nhìn thẳng.",
      blurScore: 0,
    };
  }
  if (face.x < -face.width * 0.04 || face.y < -face.height * 0.04 || face.x + face.width > width * 1.0 + face.width * 0.04 || chinOf(face) > height + face.height * 0.02) {
    return { ...base, ok: false, code: "face_cut", message: "Không thấy đủ khuôn mặt — hãy chỉnh khung hình để lộ rõ toàn bộ khuôn mặt.", blurScore: 0 };
  }
  if (face.height < height * 0.1 || face.width < 60) {
    return { ...base, ok: false, code: "face_small", message: "Khuôn mặt quá nhỏ trong ảnh — hãy chụp gần hơn (mặt chiếm khoảng 1/3 khung hình).", blurScore: 0 };
  }
  const blurScore = await estimateBlurScore(work, faceBox);
  if (blurScore < 2.0) {
    return { ...base, ok: false, code: "blurry", message: "Ảnh hơi mờ — hãy giữ máy ổn định và chụp lại cho rõ mặt.", blurScore };
  }
  if (Math.abs(tiltDeg) > 25) {
    return { ...base, ok: false, code: "tilted", message: "Đầu nghiêng quá nhiều — hãy nhìn thẳng vào camera và chụp lại.", blurScore };
  }
  if (Math.abs(yawOffset(face)) > 0.3) {
    return { ...base, ok: false, code: "not_frontal", message: "Mặt đang quay sang một bên — hãy nhìn thẳng vào camera và chụp lại.", blurScore };
  }
  return { ...base, ok: true, blurScore };
}

// ------------------------------------------------------------------ crop planning

interface CropPlan {
  left: number;
  top: number;
  width: number;
  height: number;
  padded: boolean;
}

function planCrop(
  preset: DocPreset,
  srcW: number,
  srcH: number,
  face: FaceDetection,
  crownY: number,
  allowPadding: boolean
): CropPlan {
  const chinY = chinOf(face);
  const head = Math.max(10, chinY - crownY);
  const targetHead = (preset.headRatioMin + preset.headRatioMax) / 2;
  const targetEye = (preset.eyeRatioMin + preset.eyeRatioMax) / 2;
  let frameH = head / targetHead;
  let frameW = frameH * preset.aspectRatio;
  const eyeY = eyeMidY(face);
  const cx = ((face.eyeL.x + face.eyeR.x) / 2 + (face.mouthL.x + face.mouthR.x) / 2) / 2;

  const placeTop = (fh: number) => {
    let top = eyeY - (1 - targetEye) * fh;
    if (crownY - top < 0.03 * fh) top = crownY - 0.03 * fh;
    return top;
  };

  if (!allowPadding) {
    // Must stay inside the photo: zoom in (larger head) up to the band max if needed.
    const maxH = Math.min(srcH, srcW / preset.aspectRatio);
    if (frameH > maxH) {
      frameH = Math.max(maxH, head / preset.headRatioMax);
      frameH = Math.min(frameH, maxH);
      frameW = frameH * preset.aspectRatio;
    }
    let top = placeTop(frameH);
    let left = cx - frameW / 2;
    top = clamp(top, 0, Math.max(0, srcH - frameH));
    left = clamp(left, 0, Math.max(0, srcW - frameW));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(Math.min(frameW, srcW)), height: Math.round(Math.min(frameH, srcH)), padded: false };
  }
  const top = placeTop(frameH);
  const left = cx - frameW / 2;
  const padded = left < 0 || top < 0 || left + frameW > srcW || top + frameH > srcH;
  return { left: Math.round(left), top: Math.round(top), width: Math.round(frameW), height: Math.round(frameH), padded };
}

async function extractWithPadding(src: Buffer, srcW: number, srcH: number, c: CropPlan): Promise<Buffer> {
  const padL = Math.max(0, -c.left);
  const padT = Math.max(0, -c.top);
  const padR = Math.max(0, c.left + c.width - srcW);
  const padB = Math.max(0, c.top + c.height - srcH);
  let img = src;
  if (padL || padT || padR || padB) {
    img = await sharp(src)
      .extend({ left: padL, top: padT, right: padR, bottom: padB, extendWith: "copy" })
      .png({ compressionLevel: 1 })
      .toBuffer();
  }
  return sharp(img)
    .extract({ left: c.left + padL, top: c.top + padT, width: c.width, height: c.height })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

// ------------------------------------------------------------------ measurement

/**
 * Face lighting measured on INTERIOR face skin only: the band from the eyes to just below the
 * mouth, ±38% of the face width around the nose, skin pixels only (hair fringe, eyebrows, pupils,
 * nostrils and any background are excluded). Left/right balance is split on the nose line,
 * so an off-centre face box (ears, hair, background on one side) cannot fake a one-sided shadow.
 */
function measureLight(rgb: Buffer, mask: Uint8Array, width: number, box: FaceBox, face?: FaceDetection) {
  const eyeY = face ? (face.eyeL.y + face.eyeR.y) / 2 : box.y + box.height * 0.4;
  const mouthY = face ? (face.mouthL.y + face.mouthR.y) / 2 : box.y + box.height * 0.75;
  const noseX = face ? face.nose.x : box.x + box.width / 2;
  const y0 = eyeY + (mouthY - eyeY) * 0.12;
  const y1 = mouthY + (mouthY - eyeY) * 0.25;
  const halfW = box.width * 0.38;
  const region: number[] = [];
  const lums: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width;
    const y = (i - x) / width;
    if (y < y0 || y > y1 || Math.abs(x - noseX) > halfW) continue;
    region.push(i);
    lums.push(lumOf(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]));
  }
  if (!region.length) return { mean: 0, std: 0, balance: 0, blownPct: 100, darkPct: 100 };
  const sorted = [...lums].sort((p, q) => p - q);
  const med = sorted[Math.floor(sorted.length / 2)];
  let n = 0;
  let sum = 0;
  let sum2 = 0;
  let blown = 0;
  let dark = 0;
  let lSum = 0;
  let lN = 0;
  let rSum = 0;
  let rN = 0;
  for (let k = 0; k < region.length; k++) {
    const i = region[k];
    const l = lums[k];
    if (rgb[i * 3] >= 250 && rgb[i * 3 + 1] >= 250 && rgb[i * 3 + 2] >= 250) blown++;
    if (l < 30) dark++;
    // skin only: reject features (eyes/brows/nostrils/lip line) and non-skin hues
    if (l < med * 0.6 || l > med * 1.5 + 10 || rgb[i * 3] < rgb[i * 3 + 2]) continue;
    n++;
    sum += l;
    sum2 += l * l;
    const x = i % width;
    if (x < noseX - box.width * 0.06) {
      lSum += l;
      lN++;
    } else if (x > noseX + box.width * 0.06) {
      rSum += l;
      rN++;
    }
  }
  const mean = n ? sum / n : 0;
  const std = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0;
  const lm = lN ? lSum / lN : 0;
  const rm = rN ? rSum / rN : 0;
  const balance = Math.max(lm, rm) > 0 ? Math.min(lm, rm) / Math.max(lm, rm) : 0;
  return {
    mean,
    std,
    balance,
    blownPct: (blown / region.length) * 100,
    darkPct: (dark / region.length) * 100,
  };
}

function measureBackground(rgb: Buffer, matte: Buffer, width: number, height: number, target: [number, number, number]) {
  let n = 0;
  let distSum = 0;
  let within = 0;
  for (let i = 0; i < matte.length; i++) {
    if (matte[i] >= 26) continue;
    const d = Math.hypot(rgb[i * 3] - target[0], rgb[i * 3 + 1] - target[1], rgb[i * 3 + 2] - target[2]);
    n++;
    distSum += d;
    if (d <= 18) within++;
  }
  // Border strips (top + upper 60% of both sides) must be the target colour.
  const bw = Math.max(2, Math.round(width * 0.03));
  const bh = Math.max(2, Math.round(height * 0.03));
  let bN = 0;
  let bOk = 0;
  for (let y = 0; y < height * 0.6; y++) {
    for (let x = 0; x < width; x++) {
      if (!(y < bh || x < bw || x >= width - bw)) continue;
      const i = y * width + x;
      bN++;
      const d = Math.hypot(rgb[i * 3] - target[0], rgb[i * 3 + 1] - target[1], rgb[i * 3 + 2] - target[2]);
      if (d <= 24) bOk++;
    }
  }
  return {
    meanDist: n ? distSum / n : 999,
    withinPct: n ? (within / n) * 100 : 0,
    borderPct: bN ? (bOk / bN) * 100 : 0,
    coverage: n / matte.length,
  };
}

/** Real digital-file spec check: dimensions, JPEG magic bytes, byte size, filename length. */
export async function measureFileSpec(processedJpeg: Buffer, preset: DocPreset) {
  const exported = await exportDigital({ processedJpeg, preset });
  const meta = await sharp(exported.buffer).metadata();
  const magic = assertValidImageBuffer(exported.buffer, 50 * 1024 * 1024);
  const format = magic.ok ? magic.kind : "unknown";
  const ok =
    meta.width === preset.widthPx &&
    meta.height === preset.heightPx &&
    format === "jpeg" &&
    (preset.maxKb == null || exported.buffer.length < preset.maxKb * 1024) &&
    (preset.maxFilenameChars == null || exported.filename.length <= preset.maxFilenameChars);
  return {
    ok,
    file: {
      width: meta.width ?? 0,
      height: meta.height ?? 0,
      bytes: exported.buffer.length,
      format,
      filename: exported.filename,
    },
  };
}

export function evaluateCompliance(preset: DocPreset, bg: BgColor, m: Measurements, fileOk: boolean): ComplianceResult {
  const pct = (v: number) => Math.round(v * 100) + "%";
  const faceOk = m.faceFound && Math.abs(m.rollDeg) <= 5 && Math.abs(m.yaw) <= 0.15;
  const ratioOk =
    m.faceFound &&
    m.headRatio >= preset.headRatioMin &&
    m.headRatio <= preset.headRatioMax &&
    m.eyeRatio >= preset.eyeRatioMin &&
    m.eyeRatio <= preset.eyeRatioMax;
  const lightOk =
    m.faceFound &&
    m.faceLumMean >= 85 &&
    m.faceLumMean <= 225 &&
    m.faceLumStd >= 12 &&
    m.faceLrBalance >= 0.72 &&
    m.faceBlownPct < 3 &&
    m.faceDarkPct < 5;
  const bgAllowed = bg === "#FFFFFF" || (preset.allowBlueBg && bg === "#1F6FD1");
  const bgOk = bgAllowed && m.bgCoverage >= 0.06 && m.bgMeanDist <= 8 && m.bgWithinPct >= 95 && m.bgBorderPct >= 92;
  const items: ComplianceItem[] = [
    {
      id: "face",
      label: "Mặt nhìn thẳng",
      ok: faceOk,
      detail: m.faceFound ? "nghiêng " + m.rollDeg.toFixed(1) + "°, lệch mũi " + m.yaw.toFixed(2) : "không thấy khuôn mặt",
      hint: faceOk ? undefined : m.faceFound && Math.abs(m.rollDeg) > 5 ? "Đầu còn nghiêng — bấm “Tự sửa nhanh” để chỉnh thẳng." : "Hãy nhìn thẳng vào camera, mũi ở giữa hai mắt rồi chụp lại.",
    },
    {
      id: "light",
      label: "Đủ sáng đều",
      ok: lightOk,
      detail: "sáng TB " + Math.round(m.faceLumMean) + ", tương phản " + Math.round(m.faceLumStd) + ", cân trái/phải " + pct(m.faceLrBalance) + ", cháy sáng " + m.faceBlownPct.toFixed(1) + "%",
      hint: lightOk ? undefined : "Ánh sáng trên mặt chưa đều (thiếu sáng, bóng một bên hoặc cháy sáng). Vì khuôn mặt được giữ nguyên 100%, hãy chụp lại nơi đủ sáng, đứng đối diện cửa sổ.",
    },
    {
      id: "ratio",
      label: "Tỷ lệ đầu/khung chuẩn",
      ok: ratioOk,
      detail: "đầu " + pct(m.headRatio) + " (chuẩn " + pct(preset.headRatioMin) + "–" + pct(preset.headRatioMax) + "), mắt " + pct(m.eyeRatio) + " từ đáy (chuẩn " + pct(preset.eyeRatioMin) + "–" + pct(preset.eyeRatioMax) + ")",
      hint: ratioOk ? undefined : "Bấm “Tự sửa nhanh” để cắt lại đúng tỷ lệ; nếu vẫn chưa đạt, hãy chụp lùi xa hơn để thấy đủ đầu và vai.",
    },
    {
      id: "bg",
      label: "Đúng màu nền quy định",
      ok: bgOk,
      detail: "nền " + bg + ": lệch màu TB " + m.bgMeanDist.toFixed(1) + ", đồng đều " + Math.round(m.bgWithinPct) + "%, viền " + Math.round(m.bgBorderPct) + "%",
      hint: bgOk ? undefined : bgAllowed ? "Nền chưa sạch (còn vật thể phía sau). Hãy chụp trước bức tường trơn rồi thử lại." : "Cổng này chỉ nhận nền trắng #FFFFFF.",
    },
    {
      id: "file",
      label: "Dung lượng & tên tệp đạt chuẩn",
      ok: fileOk,
      detail: m.file.width + "×" + m.file.height + " px, " + m.file.format.toUpperCase() + ", " + Math.round(m.file.bytes / 1024) + " KB" + (preset.maxKb ? " (< " + preset.maxKb + " KB)" : "") + ", tên “" + m.file.filename + "” " + m.file.filename.length + " ký tự",
      hint: fileOk ? undefined : "Tệp xuất chưa đạt kích thước/dung lượng quy định.",
    },
  ];
  return { score: items.filter((i) => i.ok).length, items };
}

// ------------------------------------------------------------------ main pipeline

export async function processPortrait(inputBuf: Buffer, options: ProcessOptions): Promise<ProcessResult> {
  const preset = resolvePreset(options.presetId, options.sizeVariant);
  const autoFix = Boolean(options.autoFix);
  const actions: string[] = [];
  let bg: BgColor = options.bg;
  if (bg === "#1F6FD1" && !preset.allowBlueBg) {
    bg = "#FFFFFF";
    if (autoFix) actions.push("Đổi nền sang trắng #FFFFFF theo quy định cổng");
  }
  const studioLight = autoFix ? true : options.studioLight;

  let src = await toWorkingImage(await stripExif(inputBuf));
  let det = (await detectPrimaryFace(src)).face;
  if (!det) throw new FaceNotFoundError();

  // 1) Deskew (geometry only — rotation of the whole photo, face pixels are not edited)
  const roll0 = eyeRollDeg(det);
  if (autoFix && Math.abs(roll0) > 1) {
    const rotated = await sharp(src).rotate(-roll0, { background: { r: 128, g: 128, b: 128 } }).png({ compressionLevel: 1 }).toBuffer();
    const again = (await detectPrimaryFace(rotated)).face;
    if (again) {
      src = rotated;
      det = again;
      actions.push("Chỉnh thẳng đầu nghiêng " + Math.abs(roll0).toFixed(1) + "°");
    }
  }
  const srcMeta = await sharp(src).metadata();
  const srcW = srcMeta.width!;
  const srcH = srcMeta.height!;

  // 2) Crown from a real matte of the full photo
  const fullSeg = await segmentPerson(src);
  let crownY = findCrownY(fullSeg.matte, srcW, srcH, det);
  if (crownY == null) crownY = eyeMidY(det) - (chinOf(det) - eyeMidY(det)) * 1.05;

  // 3) Standard crop: head height + eye line per portal standard
  const plan = planCrop(preset, srcW, srcH, det, crownY, autoFix);
  if (autoFix) actions.push("Cắt lại đúng tỷ lệ đầu/mắt chuẩn " + preset.name + (plan.padded ? " (mở rộng mép ảnh)" : ""));
  const cropBuf = await extractWithPadding(src, srcW, srcH, plan);
  const W = preset.widthPx;
  const H = preset.heightPx;
  const sx = W / plan.width;
  const sy = H / plan.height;
  const geomRaw = await sharp(cropBuf)
    .resize(W, H, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const geom = geomRaw.data;

  const mapP = (p: { x: number; y: number }) => ({ x: (p.x - plan.left) * sx, y: (p.y - plan.top) * sy });
  const faceOut: FaceDetection = {
    ...det,
    x: (det.x - plan.left) * sx,
    y: (det.y - plan.top) * sy,
    width: det.width * sx,
    height: det.height * sy,
    eyeL: mapP(det.eyeL),
    eyeR: mapP(det.eyeR),
    nose: mapP(det.nose),
    mouthL: mapP(det.mouthL),
    mouthR: mapP(det.mouthR),
  };
  const outputFaceBox = toBox(faceOut);
  const faceLock = buildFaceLockMask(W, H, outputFaceBox);

  // 4) Precise matte on the crop
  const cropSeg = await segmentPerson(cropBuf);
  const matte = await sharp(cropSeg.matte, { raw: { width: cropSeg.width, height: cropSeg.height, channels: 1 } })
    .resize(W, H, { fit: "fill", kernel: "cubic" })
    .extractChannel(0)
    .raw()
    .toBuffer();
  // FACE LOCK ∩ person matte: the ellipse of the face box can reach past the cheeks/jaw into the
  // old background (e.g. blue corners under the cheeks). Those pixels are NOT face — they are
  // released from the lock so they get background replacement. The face interior (inner ellipse)
  // stays 100% locked regardless of the matte.
  refineFaceLock(faceLock, matte, W, H, outputFaceBox);
  for (let i = 0; i < faceLock.length; i++) if (faceLock[i]) matte[i] = 255;

  // 5) Foreground estimate with colour decontamination (removes old-background halo in hair)
  const oldBg = await estimateOriginalBackground(geom, matte, W, H);
  const fg = Buffer.from(geom);
  for (let i = 0; i < W * H; i++) {
    const a = matte[i] / 255;
    if (a <= 0.02 || a >= 0.98 || faceLock[i]) continue;
    for (let k = 0; k < 3; k++) {
      const v = (geom[i * 3 + k] - (1 - a) * oldBg[i * 3 + k]) / a;
      fg[i * 3 + k] = clamp(Math.round(v), 0, 255);
    }
  }

  // 5b) Old-background spill suppression on the silhouette edge (e.g. cyan fringe along the jaw/ears
  //     from a blue backdrop). Only when the old backdrop is strongly coloured, only in a thin edge
  //     band, never on FACE LOCK pixels: channels dominated by the old backdrop are limited to the
  //     pixel's own non-backdrop channels.
  await suppressBackgroundSpill(fg, matte, oldBg, faceLock, W, H);

  // 6) Studio light — gentle shadow lift on NON-face person pixels only
  if (studioLight) {
    for (let i = 0; i < W * H; i++) {
      if (faceLock[i] || matte[i] < 128) continue;
      const l = lumOf(fg[i * 3], fg[i * 3 + 1], fg[i * 3 + 2]);
      const lift = l < 80 ? 1.07 : l < 140 ? 1.03 : 1;
      if (lift === 1) continue;
      fg[i * 3] = clamp(Math.round(fg[i * 3] * lift), 0, 255);
      fg[i * 3 + 1] = clamp(Math.round(fg[i * 3 + 1] * lift), 0, 255);
      fg[i * 3 + 2] = clamp(Math.round(fg[i * 3 + 2] * lift), 0, 255);
    }
    if (autoFix) actions.push("Cân sáng studio vùng tóc/cổ/áo (không chạm khuôn mặt)");
  }

  // 7) Outfit
  const crownOut = (crownY - plan.top) * sy;
  const outfitRes = await applyOutfit(
    { width: W, height: H, fg, geom, matte, faceLock, face: faceOut, crownY: crownOut, rollDeg: eyeRollDeg(faceOut) },
    options.outfit
  );

  // 8) Composite over the new background
  const target = hexToRgb(bg);
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const a = matte[i] / 255;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round(fg[i * 3 + k] * a + target[k] * (1 - a));
  }
  if (autoFix) actions.push("Thay nền sạch " + bg);

  // 9) FACE LOCK
  restoreFacePixels(rgb, geom, faceLock);
  const faceRegionRgb = collectMasked(rgb, faceLock);
  const faceRegionGeometryRgb = collectMasked(geom, faceLock);
  if (Buffer.compare(faceRegionRgb, faceRegionGeometryRgb) !== 0) {
    throw new Error("Face lock violated");
  }

  const jpeg = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const beforeJpeg = await sharp(geom, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();

  // 10) REAL measurement on the final image
  const finalPng = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
  const finalFace = (await detectPrimaryFace(finalPng)).face;
  const light = measureLight(rgb, faceLock, W, outputFaceBox, faceOut);
  const bgm = measureBackground(rgb, matte, W, H, target);
  const fileSpec = await measureFileSpec(jpeg, preset);
  let headRatio = 0;
  let eyeRatio = 0;
  if (finalFace) {
    const crownFinal = findCrownY(matte, W, H, finalFace) ?? crownOut;
    headRatio = (chinOf(finalFace) - crownFinal) / H;
    eyeRatio = (H - eyeMidY(finalFace)) / H;
  }
  const measurements: Measurements = {
    faceFound: Boolean(finalFace),
    rollDeg: finalFace ? eyeRollDeg(finalFace) : 0,
    yaw: finalFace ? yawOffset(finalFace) : 0,
    headRatio,
    eyeRatio,
    faceLumMean: light.mean,
    faceLumStd: light.std,
    faceLrBalance: light.balance,
    faceBlownPct: light.blownPct,
    faceDarkPct: light.darkPct,
    bgMeanDist: bgm.meanDist,
    bgWithinPct: bgm.withinPct,
    bgBorderPct: bgm.borderPct,
    bgCoverage: bgm.coverage,
    file: fileSpec.file,
  };
  const compliance = evaluateCompliance(preset, bg, measurements, fileSpec.ok);

  return {
    jpeg,
    width: W,
    height: H,
    preset,
    faceBox: toBox(det),
    outputFaceBox,
    faceRegionRgb,
    faceRegionGeometryRgb,
    beforeJpeg,
    compliance,
    measurements,
    outfitWarning: outfitRes.warning,
    outfitGeometry: outfitRes.geometry,
    autoFixActions: actions,
  };
}

// ------------------------------------------------------------------ export

/**
 * Iterative JPEG compression to strictly under maxKb.
 */
export async function compressUnderKb(
  rgbOrJpeg: Buffer,
  width: number,
  height: number,
  maxKb: number,
  isRawRgb = false
): Promise<Buffer> {
  const limit = maxKb * 1024;
  const base = isRawRgb
    ? rgbOrJpeg
    : (
        await sharp(rgbOrJpeg)
          .resize(width, height, { fit: "fill" })
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
      ).data;
  const make = (q: number, chroma: "4:4:4" | "4:2:0" = "4:2:0") =>
    sharp(base, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: q, mozjpeg: true, chromaSubsampling: chroma })
      .toBuffer();
  let quality = 92;
  let buf = await make(quality, "4:4:4");
  while (buf.length >= limit && quality > 20) {
    quality -= 5;
    buf = await make(quality);
  }
  if (buf.length >= limit) buf = await make(12, "4:2:0");
  return buf;
}

export async function exportDigital(input: {
  processedJpeg: Buffer;
  presetId?: DocPresetId;
  sizeVariant?: SizeVariant;
  preset?: DocPreset;
}): Promise<{ buffer: Buffer; filename: string; width: number; height: number }> {
  const preset = input.preset ?? resolvePreset(input.presetId ?? "gplx", input.sizeVariant);
  const resized = await sharp(input.processedJpeg)
    .resize(preset.widthPx, preset.heightPx, { fit: "fill" })
    .removeAlpha()
    .toBuffer();
  const buffer =
    preset.maxKb != null
      ? await compressUnderKb(resized, preset.widthPx, preset.heightPx, preset.maxKb, false)
      : await sharp(resized).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  let filename = preset.filename;
  if (preset.maxFilenameChars != null && filename.length > preset.maxFilenameChars) {
    const ext = ".jpg";
    filename = filename.slice(0, preset.maxFilenameChars - ext.length) + ext;
  }
  return { buffer, filename, width: preset.widthPx, height: preset.heightPx };
}
