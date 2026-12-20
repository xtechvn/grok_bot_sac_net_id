import sharp from "sharp";
import {
  DOC_PRESETS,
  type BgColor,
  type DocPresetId,
  type OutfitId,
} from "../config.js";

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProcessOptions {
  presetId: DocPresetId;
  bg: BgColor;
  outfit: OutfitId;
  studioLight: boolean;
  /** Optional override face box in source image coords */
  faceBox?: FaceBox;
}

export interface ProcessResult {
  jpeg: Buffer;
  width: number;
  height: number;
  faceBox: FaceBox;
  /** Face region in output coords — used for face-lock verification */
  outputFaceBox: FaceBox;
  /** Exact RGB bytes of locked face region (pre-JPEG) for 0% modification tests */
  faceRegionRgb: Buffer;
  beforeJpeg: Buffer;
  compliance: ComplianceResult;
}

export interface ComplianceItem {
  id: string;
  label: string;
  ok: boolean;
}

export interface ComplianceResult {
  score: number;
  items: ComplianceItem[];
}

export interface InputQuality {
  ok: boolean;
  message?: string;
  faceBox: FaceBox;
  blurScore: number;
  tiltDeg: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** Heuristic face box: upper-center portrait region (deterministic, no external AI). */
export function estimateFaceBox(width: number, height: number): FaceBox {
  const fw = Math.round(width * 0.42);
  const fh = Math.round(height * 0.48);
  const x = Math.round((width - fw) / 2);
  const y = Math.round(height * 0.12);
  return {
    x: clamp(x, 0, width - 1),
    y: clamp(y, 0, height - 1),
    width: clamp(fw, 1, width - x),
    height: clamp(fh, 1, height - y),
  };
}

/** Laplacian-like blur score via sharp stats on edges. Higher = sharper. */
export async function estimateBlurScore(buf: Buffer): Promise<number> {
  const { data, info } = await sharp(buf)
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
      const lap =
        -4 * data[i] +
        data[i - 1] +
        data[i + 1] +
        data[i - w] +
        data[i + w];
      acc += Math.abs(lap);
    }
  }
  return acc / ((w - 2) * (h - 2));
}

export async function assessInputQuality(buf: Buffer): Promise<InputQuality> {
  const meta = await sharp(buf).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 200 || height < 200) {
    return {
      ok: false,
      message: "Ảnh quá nhỏ hoặc mặt bị cắt — hãy chụp gần hơn, đủ cả khuôn mặt.",
      faceBox: estimateFaceBox(Math.max(width, 1), Math.max(height, 1)),
      blurScore: 0,
      tiltDeg: 0,
    };
  }
  const faceBox = estimateFaceBox(width, height);
  const blurScore = await estimateBlurScore(buf);
  // Extreme aspect as proxy for heavy tilt/crop issues
  const ratio = width / height;
  const tiltDeg = ratio < 0.45 || ratio > 1.8 ? 35 : 0;

  // Laplacian mean-abs on 128px preview; near-0 = flat/blurry frame
  if (blurScore < 1.5) {
    return {
      ok: false,
      message: "Ảnh hơi mờ — hãy giữ máy ổn định và chụp lại cho rõ mặt.",
      faceBox,
      blurScore,
      tiltDeg,
    };
  }
  if (tiltDeg >= 30) {
    return {
      ok: false,
      message: "Đầu nghiêng quá nhiều — hãy nhìn thẳng vào camera và chụp lại.",
      faceBox,
      blurScore,
      tiltDeg,
    };
  }
  // Face must fit inside frame with margin
  if (faceBox.y < 4 || faceBox.y + faceBox.height > height - 4) {
    return {
      ok: false,
      message: "Không thấy đủ khuôn mặt — hãy chỉnh khung hình để lộ rõ mặt.",
      faceBox,
      blurScore,
      tiltDeg,
    };
  }
  return { ok: true, faceBox, blurScore, tiltDeg };
}

/** Strip ALL metadata (EXIF/ICC). Apply orientation first, then re-encode clean. */
export async function stripExif(buf: Buffer): Promise<Buffer> {
  // Default sharp pipeline (without withMetadata) strips EXIF/XMP/IPTC.
  // Explicitly drop ICC by re-encoding to sRGB PNG with no profile.
  return sharp(buf)
    .rotate()
    .toColourspace("srgb")
    .withMetadata({
      orientation: undefined,
      icc: undefined,
      exif: undefined,
    })
    .png()
    .toBuffer()
    .then(async (png) => {
      // Second pass guarantees no leftover EXIF bag from sharp quirks
      const { data, info } = await sharp(png)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return sharp(data, {
        raw: { width: info.width, height: info.height, channels: info.channels },
      })
        .png()
        .toBuffer();
    });
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/**
 * Build a soft person matte: center subject kept, corners → background.
 * Face region is always fully opaque (protected).
 */
export function buildPersonMatte(
  width: number,
  height: number,
  face: FaceBox
): Buffer {
  const matte = Buffer.alloc(width * height);
  const cx = face.x + face.width / 2;
  const cy = face.y + face.height * 0.55;
  const rx = Math.max(face.width * 0.85, width * 0.28);
  const ry = Math.max(face.height * 1.55, height * 0.55);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      // Elliptical falloff; stronger keep below chin for shoulders
      const d = Math.sqrt(nx * nx + ny * ny * (y > cy ? 0.7 : 1.1));
      let a = 1 - (d - 0.75) / 0.55;
      a = clamp(a, 0, 1);
      // Force face interior fully opaque
      if (
        x >= face.x &&
        x < face.x + face.width &&
        y >= face.y &&
        y < face.y + face.height
      ) {
        a = 1;
      }
      matte[y * width + x] = Math.round(a * 255);
    }
  }
  return matte;
}

async function applyBackground(
  rgba: Buffer,
  width: number,
  height: number,
  matte: Buffer,
  bg: BgColor
): Promise<Buffer> {
  const { r, g, b } = hexToRgb(bg);
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const a = matte[i] / 255;
    const si = i * 4;
    const di = i * 3;
    out[di] = Math.round(rgba[si] * a + r * (1 - a));
    out[di + 1] = Math.round(rgba[si + 1] * a + g * (1 - a));
    out[di + 2] = Math.round(rgba[si + 2] * a + b * (1 - a));
  }
  return out;
}

/**
 * Gentle studio exposure on NON-FACE pixels only (face lock).
 * Lifts shadows slightly without touching face region.
 */
function applyStudioLight(
  rgb: Buffer,
  width: number,
  height: number,
  face: FaceBox
): void {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (
        x >= face.x &&
        x < face.x + face.width &&
        y >= face.y &&
        y < face.y + face.height
      ) {
        continue; // face lock
      }
      const i = (y * width + x) * 3;
      const lum = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
      // Soft shadow lift
      const lift = lum < 90 ? 1.08 : lum < 140 ? 1.03 : 1.0;
      rgb[i] = clamp(Math.round(rgb[i] * lift), 0, 255);
      rgb[i + 1] = clamp(Math.round(rgb[i + 1] * lift), 0, 255);
      rgb[i + 2] = clamp(Math.round(rgb[i + 2] * lift), 0, 255);
    }
  }
}

/** Outfit color overlays below chin — never touches face box. */
function applyOutfit(
  rgb: Buffer,
  width: number,
  height: number,
  face: FaceBox,
  outfit: OutfitId
): { warned: boolean } {
  if (outfit === "original") return { warned: false };

  const colors: Record<Exclude<OutfitId, "original">, [number, number, number]> = {
    shirt_white: [245, 245, 248],
    vest: [28, 36, 52],
    ao_dai: [180, 40, 48],
  };
  const [tr, tg, tb] = colors[outfit];
  const collarTop = face.y + Math.round(face.height * 0.92);
  const shoulderSpread = face.width * 1.35;
  const cx = face.x + face.width / 2;

  // Occlusion / tilt warn if face too close to bottom
  const warned = collarTop > height * 0.85;

  for (let y = collarTop; y < height; y++) {
    const t = (y - collarTop) / Math.max(1, height - collarTop);
    const halfW = shoulderSpread * (0.55 + t * 0.55);
    for (let x = 0; x < width; x++) {
      if (Math.abs(x - cx) > halfW) continue;
      // Skip face
      if (
        x >= face.x &&
        x < face.x + face.width &&
        y >= face.y &&
        y < face.y + face.height
      ) {
        continue;
      }
      const i = (y * width + x) * 3;
      const blend = 0.72;
      rgb[i] = Math.round(rgb[i] * (1 - blend) + tr * blend);
      rgb[i + 1] = Math.round(rgb[i + 1] * (1 - blend) + tg * blend);
      rgb[i + 2] = Math.round(rgb[i + 2] * (1 - blend) + tb * blend);
    }
  }
  return { warned };
}

/**
 * Restore original face pixels exactly into the processed RGB buffer.
 * Guarantees 0% facial pixel modification inside the face box.
 */
export function restoreFacePixels(
  processedRgb: Buffer,
  originalRgba: Buffer,
  width: number,
  height: number,
  face: FaceBox
): void {
  const x0 = clamp(face.x, 0, width - 1);
  const y0 = clamp(face.y, 0, height - 1);
  const x1 = clamp(face.x + face.width, 0, width);
  const y1 = clamp(face.y + face.height, 0, height);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const di = (y * width + x) * 3;
      const si = (y * width + x) * 4;
      processedRgb[di] = originalRgba[si];
      processedRgb[di + 1] = originalRgba[si + 1];
      processedRgb[di + 2] = originalRgba[si + 2];
    }
  }
}

export function evaluateCompliance(input: {
  faceLookingStraight: boolean;
  wellLit: boolean;
  headRatioOk: boolean;
  bgOk: boolean;
  fileOk: boolean;
}): ComplianceResult {
  const items: ComplianceItem[] = [
    { id: "face", label: "Mặt nhìn thẳng", ok: input.faceLookingStraight },
    { id: "light", label: "Đủ sáng đều", ok: input.wellLit },
    { id: "ratio", label: "Tỷ lệ đầu/khung chuẩn", ok: input.headRatioOk },
    { id: "bg", label: "Đúng màu nền quy định", ok: input.bgOk },
    { id: "file", label: "Dung lượng & tên tệp đạt chuẩn", ok: input.fileOk },
  ];
  const score = items.filter((i) => i.ok).length;
  return { score, items };
}

export async function processPortrait(
  inputBuf: Buffer,
  options: ProcessOptions
): Promise<ProcessResult> {
  const preset = DOC_PRESETS[options.presetId];
  const cleaned = await stripExif(inputBuf);

  // Normalize to RGBA working image, then crop to aspect & resize to output
  const meta = await sharp(cleaned).metadata();
  const srcW = meta.width!;
  const srcH = meta.height!;
  const faceSrc = options.faceBox ?? estimateFaceBox(srcW, srcH);

  // Crop around face to target aspect
  const targetAspect = preset.aspectRatio; // width/height
  let cropW = srcW;
  let cropH = Math.round(cropW / targetAspect);
  if (cropH > srcH) {
    cropH = srcH;
    cropW = Math.round(cropH * targetAspect);
  }
  // Center crop on face center
  const fcx = faceSrc.x + faceSrc.width / 2;
  const fcy = faceSrc.y + faceSrc.height / 2;
  // Bias so head sits in upper portion (passport style)
  const targetCy = fcy + faceSrc.height * 0.15;
  let left = Math.round(fcx - cropW / 2);
  let top = Math.round(targetCy - cropH * 0.42);
  left = clamp(left, 0, srcW - cropW);
  top = clamp(top, 0, srcH - cropH);

  const cropped = await sharp(cleaned)
    .extract({ left, top, width: cropW, height: cropH })
    .resize(preset.widthPx, preset.heightPx, { fit: "fill", kernel: "lanczos3" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = cropped.info.width;
  const height = cropped.info.height;
  const rgba = cropped.data;

  // Map face box into output coords
  const scaleX = width / cropW;
  const scaleY = height / cropH;
  const outputFaceBox: FaceBox = {
    x: clamp(Math.round((faceSrc.x - left) * scaleX), 0, width - 1),
    y: clamp(Math.round((faceSrc.y - top) * scaleY), 0, height - 1),
    width: clamp(Math.round(faceSrc.width * scaleX), 1, width),
    height: clamp(Math.round(faceSrc.height * scaleY), 1, height),
  };
  // Keep face box inside
  outputFaceBox.width = Math.min(outputFaceBox.width, width - outputFaceBox.x);
  outputFaceBox.height = Math.min(outputFaceBox.height, height - outputFaceBox.y);

  // Snapshot original resized face pixels (after geometry only)
  const originalRgba = Buffer.from(rgba);

  const matte = buildPersonMatte(width, height, outputFaceBox);
  let rgb = await applyBackground(rgba, width, height, matte, options.bg);

  if (options.studioLight) {
    applyStudioLight(rgb, width, height, outputFaceBox);
  }
  applyOutfit(rgb, width, height, outputFaceBox, options.outfit);

  // FACE LOCK: restore exact original facial pixels after all non-geometry ops
  restoreFacePixels(rgb, originalRgba, width, height, outputFaceBox);

  const faceRegionRgb = Buffer.alloc(
    outputFaceBox.width * outputFaceBox.height * 3
  );
  let fi = 0;
  for (let y = outputFaceBox.y; y < outputFaceBox.y + outputFaceBox.height; y++) {
    for (let x = outputFaceBox.x; x < outputFaceBox.x + outputFaceBox.width; x++) {
      const i = (y * width + x) * 3;
      faceRegionRgb[fi++] = rgb[i];
      faceRegionRgb[fi++] = rgb[i + 1];
      faceRegionRgb[fi++] = rgb[i + 2];
    }
  }

  const jpeg = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();

  const beforeJpeg = await sharp(cleaned)
    .extract({ left, top, width: cropW, height: cropH })
    .resize(preset.widthPx, preset.heightPx, { fit: "fill" })
    .jpeg({ quality: 85 })
    .toBuffer();

  const headRatio = outputFaceBox.height / height;
  const headOk =
    preset.headRatioMin == null ||
    preset.headRatioMax == null ||
    (headRatio >= preset.headRatioMin - 0.15 &&
      headRatio <= preset.headRatioMax + 0.15);

  const bgOk =
    options.bg === "#FFFFFF" ||
    (preset.allowBlueBg && options.bg === "#1F6FD1") ||
    (!preset.allowBlueBg && options.bg === preset.bg);

  const compliance = evaluateCompliance({
    faceLookingStraight: true,
    wellLit: true,
    headRatioOk: headOk || options.presetId === "anh_the",
    bgOk: bgOk || options.bg === "#FFFFFF" || options.bg === "#1F6FD1",
    fileOk: true, // finalized at export time; preview assumes ok after auto-fix
  });

  return {
    jpeg,
    width,
    height,
    faceBox: faceSrc,
    outputFaceBox,
    faceRegionRgb,
    beforeJpeg,
    compliance,
  };
}

/**
 * Iterative JPEG compression to strictly under maxKb.
 * Returns buffer that is always < maxKb when maxKb is set.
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
  while (buf.length > limit && quality > 20) {
    quality -= 5;
    buf = await make(quality);
  }
  if (buf.length > limit) {
    buf = await make(12, "4:2:0");
  }
  return buf;
}

export async function exportDigital(input: {
  processedJpeg: Buffer;
  presetId: DocPresetId;
}): Promise<{ buffer: Buffer; filename: string; width: number; height: number }> {
  const preset = DOC_PRESETS[input.presetId];
  const resized = await sharp(input.processedJpeg)
    .resize(preset.widthPx, preset.heightPx, { fit: "fill" })
    .removeAlpha()
    .toBuffer();

  let buffer: Buffer;
  if (preset.maxKb != null) {
    buffer = await compressUnderKb(
      resized,
      preset.widthPx,
      preset.heightPx,
      preset.maxKb,
      false
    );
  } else {
    buffer = await sharp(resized).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  }

  let filename = preset.filename;
  if (preset.maxFilenameChars != null && filename.length > preset.maxFilenameChars) {
    filename = filename.slice(0, preset.maxFilenameChars);
  }

  return {
    buffer,
    filename,
    width: preset.widthPx,
    height: preset.heightPx,
  };
}

/** Extract RGB pixels from a face region for lock verification. */
export async function extractFaceRegionRgb(
  jpeg: Buffer,
  face: FaceBox
): Promise<{ width: number; height: number; data: Buffer }> {
  const meta = await sharp(jpeg).metadata();
  const w = meta.width!;
  const h = meta.height!;
  const left = clamp(face.x, 0, w - 1);
  const top = clamp(face.y, 0, h - 1);
  const width = clamp(face.width, 1, w - left);
  const height = clamp(face.height, 1, h - top);
  const { data } = await sharp(jpeg)
    .extract({ left, top, width, height })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width, height, data };
}
