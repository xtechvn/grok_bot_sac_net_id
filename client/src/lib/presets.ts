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
  notes: string;
  allowBlueBg: boolean;
  perSheet: number;
  sizeVariants?: SizeVariant[];
}

export const SIZE_VARIANTS: Record<SizeVariant, { label: string; aspect: DocPreset["aspect"]; perSheet: number }> = {
  "3x4": { label: "3×4 cm", aspect: "3:4", perSheet: 8 },
  "4x6": { label: "4×6 cm", aspect: "2:3", perSheet: 4 },
};

export const PRESETS: DocPreset[] = [
  {
    id: "gplx",
    name: "Đổi GPLX Online (Cổng DVC)",
    sizeLabel: "3×4 cm",
    aspect: "3:4",
    notes: "Nền trắng · < 700 KB · tên tệp ≤ 20 ký tự · 8 ảnh / tờ 10×15",
    allowBlueBg: false,
    perSheet: 8,
  },
  {
    id: "hochieu",
    name: "Hộ chiếu Online (Cổng DVC)",
    sizeLabel: "4×6 cm",
    aspect: "2:3",
    notes: "Nền trắng · tỷ lệ đầu 70–80% · nhìn thẳng · 4 ảnh / tờ 10×15",
    allowBlueBg: false,
    perSheet: 4,
  },
  {
    id: "visa_us",
    name: "Visa Mỹ (DS-160)",
    sizeLabel: "5×5 cm",
    aspect: "1:1",
    notes: "600×600 px · < 240 KB · đầu 50–69% · mắt 56–69% · không kính · 2 ảnh / tờ",
    allowBlueBg: false,
    perSheet: 2,
  },
  {
    id: "visa_asia",
    name: "Visa Nhật / Hàn / Schengen",
    sizeLabel: "3.5×4.5 cm",
    aspect: "7:9",
    notes: "Nền trắng chuẩn · 6 ảnh / tờ 10×15",
    allowBlueBg: false,
    perSheet: 6,
  },
  {
    id: "anh_the",
    name: "Ảnh thẻ phổ thông (3×4 / 4×6)",
    sizeLabel: "3×4 / 4×6 cm",
    aspect: "3:4",
    notes: "Chọn cỡ 3×4 (8 ảnh/tờ) hoặc 4×6 (4 ảnh/tờ) · nền trắng hoặc xanh",
    allowBlueBg: true,
    perSheet: 8,
    sizeVariants: ["3x4", "4x6"],
  },
];

export const OUTFITS: { id: OutfitId; label: string }[] = [
  { id: "original", label: "Giữ áo gốc" },
  { id: "shirt_white", label: "Sơ mi trắng có cổ" },
  { id: "vest", label: "Vest công sở" },
  { id: "ao_dai", label: "Áo dài truyền thống" },
];

export const ASPECT_CSS: Record<string, number> = {
  "1:1": 1,
  "3:4": 3 / 4,
  "2:3": 2 / 3,
  "7:9": 7 / 9,
};
