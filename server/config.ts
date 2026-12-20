import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Repo root = nearest folder (walking up) containing package.json — works for tsx and dist/server. */
function findRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(start, "..");
}
const root = findRoot(__dirname);

/** TRUST_PROXY: unset/false → false (use socket address); true; hop count (e.g. 1); or Express preset/IP list. */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (raw == null || raw.trim() === "" || raw.trim().toLowerCase() === "false" || raw.trim() === "0") {
    return false;
  }
  const v = raw.trim();
  if (v.toLowerCase() === "true") return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

/** Documented local-dev default — ALWAYS set ADMIN_PASSWORD in production. */
export const DEV_ADMIN_PASSWORD = "sacnet-admin-local";

export const config = {
  port: Number(process.env.PORT || 3780),
  root,
  sessionDir:
    process.env.SESSION_DIR || path.join(os.tmpdir(), "sac-net-id-sessions"),
  dataDir: process.env.DATA_DIR || path.join(root, ".tmp-data"),
  hmacSecret:
    process.env.HMAC_SECRET || "sac-net-id-dev-secret-change-in-production",
  signedUrlTtlMs: 10 * 60 * 1000,
  sessionTtlMs: 15 * 60 * 1000,
  maxUploadBytes: 10 * 1024 * 1024,
  turnstileSecret: process.env.TURNSTILE_SECRET_KEY || "",
  rateLimitWindowMs: 60 * 1000,
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 60),
  timezone: "Asia/Ho_Chi_Minh",
  modelsDir: process.env.MODELS_DIR || path.join(root, "models"),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || process.env.VITE_TURNSTILE_SITE_KEY || "",
  adminPassword: process.env.ADMIN_PASSWORD || DEV_ADMIN_PASSWORD,
  /** Optional static bearer token for scripts/integrations (Authorization: Bearer <ADMIN_TOKEN>). */
  adminToken: process.env.ADMIN_TOKEN || "",
  adminSessionTtlMs: Number(process.env.ADMIN_SESSION_TTL_MS || 12 * 60 * 60 * 1000),
  /** Ordered print sheets are kept separately from the 15-min session TTL (default 24h). */
  orderPrintTtlMs: Number(process.env.ORDER_PRINT_TTL_MS || 24 * 60 * 60 * 1000),
  /** Optional MongoDB (orders + KPI). Empty → local JSON file store. */
  mongodbUri: process.env.MONGODB_URI || "",
  mongodbDb: process.env.MONGODB_DB || "sac_net_id",
  /** Optional Redis (rate limit). Empty → in-memory rate limit. */
  redisHost: process.env.REDIS_HOST || "",
  redisPort: Number(process.env.REDIS_PORT || 6379),
  redisPassword: process.env.REDIS_PASSWORD || "",
  redisPrefix: process.env.REDIS_PREFIX || "sacnet:",
};

export type DocPresetId =
  | "gplx"
  | "hochieu"
  | "visa_us"
  | "visa_asia"
  | "anh_the";

export type OutfitId = "original" | "shirt_white" | "vest" | "ao_dai";
export type BgColor = "#FFFFFF" | "#1F6FD1";
export type SizeVariant = "3x4" | "4x6";

export interface DocPreset {
  id: DocPresetId;
  name: string;
  sizeLabel: string;
  aspect: "1:1" | "3:4" | "2:3" | "7:9";
  aspectRatio: number;
  widthMm: number;
  heightMm: number;
  /** Output pixel size for digital export (at ~300 DPI when applicable). */
  widthPx: number;
  heightPx: number;
  bg: BgColor;
  allowBlueBg: boolean;
  maxKb: number | null;
  maxFilenameChars: number | null;
  filename: string;
  perSheet: number;
  /** Head height (crown → chin) as a fraction of frame height. */
  headRatioMin: number;
  headRatioMax: number;
  /** Eye line height measured from the bottom edge, as a fraction of frame height. */
  eyeRatioMin: number;
  eyeRatioMax: number;
  /** Size variants the customer can toggle (only "Ảnh thẻ phổ thông"). */
  sizeVariants?: SizeVariant[];
  sizeVariant?: SizeVariant;
  notes: string;
}

export const DOC_PRESETS: Record<DocPresetId, DocPreset> = {
  gplx: {
    id: "gplx",
    name: "Đổi GPLX Online (Cổng DVC)",
    sizeLabel: "3×4 cm",
    aspect: "3:4",
    aspectRatio: 3 / 4,
    widthMm: 30,
    heightMm: 40,
    widthPx: 354,
    heightPx: 472,
    bg: "#FFFFFF",
    allowBlueBg: false,
    maxKb: 700,
    maxFilenameChars: 20,
    filename: "gplx_3x4_chuan.jpg",
    perSheet: 8,
    headRatioMin: 0.55,
    headRatioMax: 0.75,
    eyeRatioMin: 0.5,
    eyeRatioMax: 0.7,
    notes: "Nền trắng, dung lượng < 700 KB, tên tệp ≤ 20 ký tự",
  },
  hochieu: {
    id: "hochieu",
    name: "Hộ chiếu Online (Cổng DVC)",
    sizeLabel: "4×6 cm",
    aspect: "2:3",
    aspectRatio: 2 / 3,
    widthMm: 40,
    heightMm: 60,
    widthPx: 472,
    heightPx: 709,
    bg: "#FFFFFF",
    allowBlueBg: false,
    maxKb: null,
    maxFilenameChars: null,
    filename: "hochieu_4x6.jpg",
    perSheet: 4,
    headRatioMin: 0.7,
    headRatioMax: 0.8,
    eyeRatioMin: 0.52,
    eyeRatioMax: 0.68,
    notes: "Nền trắng, tỷ lệ đầu 70–80%, nhìn thẳng",
  },
  visa_us: {
    id: "visa_us",
    name: "Visa Mỹ (DS-160)",
    sizeLabel: "5×5 cm",
    aspect: "1:1",
    aspectRatio: 1,
    widthMm: 50,
    heightMm: 50,
    widthPx: 600,
    heightPx: 600,
    bg: "#FFFFFF",
    allowBlueBg: false,
    maxKb: 240,
    maxFilenameChars: null,
    filename: "visa_us_5x5.jpg",
    perSheet: 2,
    headRatioMin: 0.5,
    headRatioMax: 0.69,
    eyeRatioMin: 0.56,
    eyeRatioMax: 0.69,
    notes: "600×600 px, < 240 KB, đầu 50–69%, mắt 56–69% từ đáy (DS-160)",
  },
  visa_asia: {
    id: "visa_asia",
    name: "Visa Nhật / Hàn / Schengen",
    sizeLabel: "3.5×4.5 cm",
    aspect: "7:9",
    aspectRatio: 7 / 9,
    widthMm: 35,
    heightMm: 45,
    widthPx: 413,
    heightPx: 531,
    bg: "#FFFFFF",
    allowBlueBg: false,
    maxKb: null,
    maxFilenameChars: null,
    filename: "visa_nhat_35x45.jpg",
    perSheet: 6,
    headRatioMin: 0.71,
    headRatioMax: 0.8,
    eyeRatioMin: 0.52,
    eyeRatioMax: 0.68,
    notes: "Nền trắng, đầu 32–36 mm (71–80%)",
  },
  anh_the: {
    id: "anh_the",
    name: "Ảnh thẻ phổ thông (3×4 / 4×6)",
    sizeLabel: "3×4 cm",
    aspect: "3:4",
    aspectRatio: 3 / 4,
    widthMm: 30,
    heightMm: 40,
    widthPx: 354,
    heightPx: 472,
    bg: "#FFFFFF",
    allowBlueBg: true,
    maxKb: null,
    maxFilenameChars: null,
    filename: "anh_the_chuan.jpg",
    perSheet: 8,
    headRatioMin: 0.55,
    headRatioMax: 0.75,
    eyeRatioMin: 0.5,
    eyeRatioMax: 0.7,
    sizeVariants: ["3x4", "4x6"],
    sizeVariant: "3x4",
    notes: "Chọn cỡ 3×4 hoặc 4×6, nền trắng hoặc xanh dương",
  },
};

/** Normalise any client value to a supported size variant for a preset (undefined if none). */
export function normalizeSizeVariant(presetId: DocPresetId, raw: unknown): SizeVariant | undefined {
  const preset = DOC_PRESETS[presetId];
  if (!preset?.sizeVariants) return undefined;
  return raw === "4x6" ? "4x6" : "3x4";
}

/**
 * Effective spec for a preset + optional size variant.
 * "Ảnh thẻ phổ thông" supports 3×4 cm (8-up sheet) and 4×6 cm (4-up sheet).
 */
export function resolvePreset(presetId: DocPresetId, size?: SizeVariant | string | null): DocPreset {
  const base = DOC_PRESETS[presetId];
  if (!base) throw new Error("Unknown preset " + presetId);
  if (!base.sizeVariants) return { ...base };
  const variant = normalizeSizeVariant(presetId, size)!;
  if (variant === "3x4") return { ...base, sizeVariant: "3x4" };
  return {
    ...base,
    sizeVariant: "4x6",
    sizeLabel: "4×6 cm",
    aspect: "2:3",
    aspectRatio: 2 / 3,
    widthMm: 40,
    heightMm: 60,
    widthPx: 472,
    heightPx: 709,
    filename: "anh_the_4x6.jpg",
    perSheet: 4,
    headRatioMin: 0.6,
    headRatioMax: 0.8,
    eyeRatioMin: 0.52,
    eyeRatioMax: 0.7,
  };
}

export const PRINT_SHEET = {
  widthMm: 100,
  heightMm: 150,
  dpi: 300,
  widthPx: 1181,
  heightPx: 1772,
} as const;
