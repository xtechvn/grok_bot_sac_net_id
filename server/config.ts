import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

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
};

export type DocPresetId =
  | "gplx"
  | "hochieu"
  | "visa_us"
  | "visa_asia"
  | "anh_the";

export type OutfitId = "original" | "shirt_white" | "vest" | "ao_dai";
export type BgColor = "#FFFFFF" | "#1F6FD1";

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
  headRatioMin?: number;
  headRatioMax?: number;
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
    perSheet: 4,
    notes: "600×600 px, < 240 KB, mắt đúng dải DS-160, không kính",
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
    notes: "Nền trắng chuẩn",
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
    notes: "Chọn nền trắng hoặc xanh dương",
  },
};

export const PRINT_SHEET = {
  widthMm: 100,
  heightMm: 150,
  dpi: 300,
  widthPx: 1181,
  heightPx: 1772,
} as const;
