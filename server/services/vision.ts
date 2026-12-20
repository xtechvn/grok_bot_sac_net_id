import path from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import type * as OrtNs from "onnxruntime-node";
import { config } from "../config.js";

/**
 * 100% local computer vision (no cloud):
 *  - YuNet (OpenCV Zoo) ONNX → face boxes + 5 landmarks (eyes, nose tip, mouth corners)
 *  - MODNet ONNX → portrait alpha matte (hair / shoulder edges) for background replacement
 * Both run on CPU via onnxruntime-node (Linux / Windows x64 / macOS).
 */

export interface Point {
  x: number;
  y: number;
}

export interface FaceDetection {
  /** Face box in source pixel coords (forehead → chin, cheek → cheek). */
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  /** Viewer-left eye (person's right eye). */
  eyeL: Point;
  /** Viewer-right eye (person's left eye). */
  eyeR: Point;
  nose: Point;
  mouthL: Point;
  mouthR: Point;
}

type ModelName = "yunet" | "modnet";

interface EnsureModule {
  ensureModel(name: ModelName, opts?: { log?: (m: string) => void }): Promise<string>;
}

let ortPromise: Promise<typeof OrtNs> | null = null;
function ort(): Promise<typeof OrtNs> {
  if (!ortPromise) ortPromise = import("onnxruntime-node");
  return ortPromise;
}

const sessions = new Map<ModelName, Promise<OrtNs.InferenceSession>>();

/** Bound concurrent ONNX inferences (CPU + RAM stay flat under many simultaneous requests). */
const MAX_CONCURRENT = Math.max(1, Number(process.env.ONNX_MAX_CONCURRENCY || 2));
let active = 0;
const waiters: Array<() => void> = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

function disposeAll(out: Record<string, { dispose?: () => void }>, input?: { dispose?: () => void }) {
  input?.dispose?.();
  for (const t of Object.values(out)) t.dispose?.();
}

async function ensureModelFile(name: ModelName): Promise<string> {
  const scriptUrl = pathToFileURL(path.join(config.root, "scripts", "ensure-models.mjs")).href;
  const mod = (await import(scriptUrl)) as EnsureModule;
  return mod.ensureModel(name, { log: (m) => console.log(m) });
}

function getSession(name: ModelName): Promise<OrtNs.InferenceSession> {
  let s = sessions.get(name);
  if (!s) {
    s = (async () => {
      const fp = await ensureModelFile(name);
      const o = await ort();
      return o.InferenceSession.create(fp, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
      });
    })();
    s.catch(() => sessions.delete(name));
    sessions.set(name, s);
  }
  return s;
}

/** Pre-load both models (used at server start so the first customer is fast). */
export async function warmUpModels(): Promise<void> {
  await Promise.all([getSession("yunet"), getSession("modnet")]);
}

// ---------------------------------------------------------------- YuNet

const YUNET_SIZE = 640;
const STRIDES = [8, 16, 32] as const;

function iou(a: FaceDetection, b: FaceDetection): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uni = a.width * a.height + b.width * b.height - inter;
  return uni > 0 ? inter / uni : 0;
}

/**
 * Detect faces with YuNet. Input: any image buffer sharp can read (already EXIF-rotated).
 * Returns detections sorted by score (desc) in source pixel coordinates.
 */
export async function detectFaces(
  image: Buffer,
  opts: { scoreThreshold?: number; nmsThreshold?: number } = {}
): Promise<FaceDetection[]> {
  const scoreThreshold = opts.scoreThreshold ?? 0.6;
  const nmsThreshold = opts.nmsThreshold ?? 0.3;
  const meta = await sharp(image).metadata();
  const srcW = meta.width ?? 0;
  const srcH = meta.height ?? 0;
  if (!srcW || !srcH) return [];
  const scale = YUNET_SIZE / Math.max(srcW, srcH);
  const rw = Math.max(1, Math.round(srcW * scale));
  const rh = Math.max(1, Math.round(srcH * scale));
  const { data } = await sharp(image)
    .removeAlpha()
    .resize(rw, rh, { fit: "fill", kernel: "lanczos3" })
    .extend({ right: YUNET_SIZE - rw, bottom: YUNET_SIZE - rh, background: { r: 0, g: 0, b: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const plane = YUNET_SIZE * YUNET_SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    // YuNet expects BGR, 0..255, NCHW
    input[i] = data[i * 3 + 2];
    input[plane + i] = data[i * 3 + 1];
    input[2 * plane + i] = data[i * 3];
  }
  const o = await ort();
  const session = await getSession("yunet");
  const tensor = new o.Tensor("float32", input, [1, 3, YUNET_SIZE, YUNET_SIZE]);
  const out = await limited(() => session.run({ input: tensor }));

  const dets: FaceDetection[] = [];
  const sx = srcW / rw;
  const sy = srcH / rh;
  for (const s of STRIDES) {
    const cls = out["cls_" + s].data as Float32Array;
    const obj = out["obj_" + s].data as Float32Array;
    const bbox = out["bbox_" + s].data as Float32Array;
    const kps = out["kps_" + s].data as Float32Array;
    const cols = YUNET_SIZE / s;
    const rows = YUNET_SIZE / s;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const clsScore = Math.min(1, Math.max(0, cls[idx]));
        const objScore = Math.min(1, Math.max(0, obj[idx]));
        const score = Math.sqrt(clsScore * objScore);
        if (score < scoreThreshold) continue;
        const cx = (c + bbox[idx * 4]) * s;
        const cy = (r + bbox[idx * 4 + 1]) * s;
        const w = Math.exp(bbox[idx * 4 + 2]) * s;
        const h = Math.exp(bbox[idx * 4 + 3]) * s;
        const kp = (n: number): Point => ({
          x: (kps[idx * 10 + 2 * n] + c) * s * sx,
          y: (kps[idx * 10 + 2 * n + 1] + r) * s * sy,
        });
        dets.push({
          x: (cx - w / 2) * sx,
          y: (cy - h / 2) * sy,
          width: w * sx,
          height: h * sy,
          score,
          eyeL: kp(0),
          eyeR: kp(1),
          nose: kp(2),
          mouthL: kp(3),
          mouthR: kp(4),
        });
      }
    }
  }
  disposeAll(out as never, tensor as never);
  dets.sort((a, b) => b.score - a.score);
  const kept: FaceDetection[] = [];
  for (const d of dets) {
    if (kept.every((k) => iou(k, d) < nmsThreshold)) kept.push(d);
  }
  return kept;
}

/** Geometric sanity of a detection: landmarks must form a real frontal-ish face layout. */
export function isPlausibleFace(d: FaceDetection): boolean {
  const eyeDist = Math.hypot(d.eyeR.x - d.eyeL.x, d.eyeR.y - d.eyeL.y);
  if (eyeDist < d.width * 0.22 || eyeDist > d.width * 0.75) return false;
  const eyeMidY = (d.eyeL.y + d.eyeR.y) / 2;
  const mouthMidY = (d.mouthL.y + d.mouthR.y) / 2;
  if (!(d.eyeL.x < d.eyeR.x)) return false;
  if (!(eyeMidY < d.nose.y && d.nose.y < mouthMidY)) return false;
  const inside = (p: Point) =>
    p.x >= d.x - d.width * 0.1 &&
    p.x <= d.x + d.width * 1.1 &&
    p.y >= d.y - d.height * 0.1 &&
    p.y <= d.y + d.height * 1.1;
  return [d.eyeL, d.eyeR, d.nose, d.mouthL, d.mouthR].every(inside);
}

/** Roll angle (degrees) of the eye line; positive = viewer-right eye lower. */
export function eyeRollDeg(d: FaceDetection): number {
  return (Math.atan2(d.eyeR.y - d.eyeL.y, d.eyeR.x - d.eyeL.x) * 180) / Math.PI;
}

/**
 * Horizontal yaw proxy: nose-tip offset from the eye midpoint, normalised by eye distance
 * (0 = perfectly frontal). Mouth-centre offset is averaged in for robustness.
 */
export function yawOffset(d: FaceDetection): number {
  const eyeMidX = (d.eyeL.x + d.eyeR.x) / 2;
  const eyeDist = Math.max(1, Math.hypot(d.eyeR.x - d.eyeL.x, d.eyeR.y - d.eyeL.y));
  const mouthMidX = (d.mouthL.x + d.mouthR.x) / 2;
  const nose = (d.nose.x - eyeMidX) / eyeDist;
  const mouth = (mouthMidX - eyeMidX) / eyeDist;
  return nose * 0.7 + mouth * 0.3;
}

function mirrorDetection(d: FaceDetection, width: number): FaceDetection {
  const m = (p: Point): Point => ({ x: width - p.x, y: p.y });
  return {
    ...d,
    x: width - d.x - d.width,
    eyeL: m(d.eyeR),
    eyeR: m(d.eyeL),
    nose: m(d.nose),
    mouthL: m(d.mouthR),
    mouthR: m(d.mouthL),
  };
}

const avg = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Minimum YuNet confidence for a "clear" human face. */
export const CLEAR_FACE_SCORE = 0.8;

export interface PrimaryFaceResult {
  face: FaceDetection | null;
  /** Every clear & plausible face found (for "multiple people" checks). */
  faces: FaceDetection[];
}

/**
 * Find the main face and refine its landmarks:
 *  1. YuNet on the whole frame → clear, geometrically plausible faces only.
 *  2. Re-run YuNet on a face-centred crop (more pixels per face) AND on its mirror image,
 *     then average the mirrored landmarks (flip test-time augmentation). This removes
 *     YuNet's left/right landmark bias so eye-roll is measured to within ~1–2°.
 */
export async function detectPrimaryFace(image: Buffer): Promise<PrimaryFaceResult> {
  const meta = await sharp(image).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  const all = await detectFaces(image, { scoreThreshold: 0.6 });
  const faces = all.filter(
    (d) => d.score >= CLEAR_FACE_SCORE && isPlausibleFace(d) && d.width >= 24 && d.height >= 24
  );
  if (!faces.length) return { face: null, faces: [] };
  faces.sort((a, b) => b.width * b.height - a.width * a.height);
  const d = faces[0];

  const side = Math.max(32, Math.round(Math.max(d.width, d.height) * 2));
  const left = Math.round(d.x + d.width / 2 - side / 2);
  const top = Math.round(d.y + d.height / 2 - side / 2);
  const padded = await sharp(image)
    .removeAlpha()
    .extend({ top: side, bottom: side, left: side, right: side, extendWith: "copy" })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const crop = await sharp(padded)
    .extract({ left: left + side, top: top + side, width: side, height: side })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const flopped = await sharp(crop).flop().png({ compressionLevel: 1 }).toBuffer();
  const [a] = (await detectFaces(crop, { scoreThreshold: 0.5 })).filter(isPlausibleFace);
  const [bRaw] = (await detectFaces(flopped, { scoreThreshold: 0.5 })).filter(isPlausibleFace);
  if (!a || !bRaw) return { face: d, faces };
  const b = mirrorDetection(bRaw, side);
  const sh = (p: Point): Point => ({ x: p.x + left, y: p.y + top });
  const bx = (a.x + b.x) / 2 + left;
  const by = (a.y + b.y) / 2 + top;
  const refined: FaceDetection = {
    x: bx,
    y: by,
    width: (a.width + b.width) / 2,
    height: (a.height + b.height) / 2,
    score: Math.max(d.score, (a.score + b.score) / 2),
    eyeL: sh(avg(a.eyeL, b.eyeL)),
    eyeR: sh(avg(a.eyeR, b.eyeR)),
    nose: sh(avg(a.nose, b.nose)),
    mouthL: sh(avg(a.mouthL, b.mouthL)),
    mouthR: sh(avg(a.mouthR, b.mouthR)),
  };
  void W;
  void H;
  return { face: refined, faces };
}

// ---------------------------------------------------------------- MODNet

const MODNET_REF = 512;

/**
 * Portrait matte with MODNet. Returns one byte per pixel (0 = background, 255 = person)
 * at exactly width × height of the input image.
 */
export async function segmentPerson(image: Buffer): Promise<{ matte: Buffer; width: number; height: number }> {
  const meta = await sharp(image).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const scale = MODNET_REF / Math.max(width, height);
  const rw = Math.max(32, Math.round((width * scale) / 32) * 32);
  const rh = Math.max(32, Math.round((height * scale) / 32) * 32);
  const { data } = await sharp(image)
    .removeAlpha()
    .resize(rw, rh, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const plane = rw * rh;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = data[i * 3] / 127.5 - 1;
    input[plane + i] = data[i * 3 + 1] / 127.5 - 1;
    input[2 * plane + i] = data[i * 3 + 2] / 127.5 - 1;
  }
  const o = await ort();
  const session = await getSession("modnet");
  const tensor = new o.Tensor("float32", input, [1, 3, rh, rw]);
  const out = await limited(() => session.run({ input: tensor }));
  const alpha = out[session.outputNames[0]].data as Float32Array;
  const small = Buffer.alloc(plane);
  for (let i = 0; i < plane; i++) small[i] = Math.round(Math.min(1, Math.max(0, alpha[i])) * 255);
  disposeAll(out as never, tensor as never);
  const matte = await sharp(small, { raw: { width: rw, height: rh, channels: 1 } })
    .resize(width, height, { fit: "fill", kernel: "cubic" })
    .extractChannel(0)
    .raw()
    .toBuffer();
  if (matte.length !== width * height) throw new Error("Unexpected matte size");
  return { matte, width, height };
}
