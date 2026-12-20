import sharp from "sharp";
import { DOC_PRESETS, PRINT_SHEET, type DocPresetId } from "../config.js";

/** mm → px at given DPI */
export function mmToPx(mm: number, dpi: number = PRINT_SHEET.dpi): number {
  return Math.round((mm / 25.4) * dpi);
}

export interface PrintSheetResult {
  png: Buffer;
  widthPx: number;
  heightPx: number;
  photoWidthPx: number;
  photoHeightPx: number;
  count: number;
}

/**
 * Generate a 300 DPI 10×15 cm (1181×1772 px) print-ready sheet
 * with exact millimeter photo sizes and subtle cut marks.
 */
export async function generatePrintSheet(
  portraitJpeg: Buffer,
  presetId: DocPresetId,
  quantitySheets: 1 | 2 = 1
): Promise<PrintSheetResult> {
  const preset = DOC_PRESETS[presetId];
  const sheetW = PRINT_SHEET.widthPx;
  const sheetH = PRINT_SHEET.heightPx;
  const photoW = mmToPx(preset.widthMm);
  const photoH = mmToPx(preset.heightMm);
  const count = preset.perSheet;

  // Layout grid
  const cols = presetId === "hochieu" || presetId === "visa_us" ? 2
    : presetId === "visa_asia" ? 2
    : 2;
  const rows = Math.ceil(count / cols);

  const gapX = Math.floor((sheetW - cols * photoW) / (cols + 1));
  const gapY = Math.floor((sheetH - rows * photoH) / (rows + 1));

  const photo = await sharp(portraitJpeg)
    .resize(photoW, photoH, { fit: "fill" })
    .jpeg({ quality: 95 })
    .toBuffer();

  // White canvas
  const composites: sharp.OverlayOptions[] = [];
  let placed = 0;
  for (let r = 0; r < rows && placed < count; r++) {
    for (let c = 0; c < cols && placed < count; c++) {
      const left = gapX + c * (photoW + gapX);
      const top = gapY + r * (photoH + gapY);
      composites.push({ input: photo, left, top });

      // Subtle cut marks (L-corners) as tiny black ticks
      const mark = await makeCutMark();
      const offsets = [
        [left - 4, top - 4],
        [left + photoW - 8, top - 4],
        [left - 4, top + photoH - 8],
        [left + photoW - 8, top + photoH - 8],
      ];
      for (const [mx, my] of offsets) {
        if (mx >= 0 && my >= 0 && mx + 12 <= sheetW && my + 12 <= sheetH) {
          composites.push({ input: mark, left: mx, top: my });
        }
      }
      placed += 1;
    }
  }

  // quantitySheets only affects order qty; each sheet file is one 10×15
  void quantitySheets;

  const png = await sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toBuffer();

  return {
    png,
    widthPx: sheetW,
    heightPx: sheetH,
    photoWidthPx: photoW,
    photoHeightPx: photoH,
    count,
  };
}

async function makeCutMark(): Promise<Buffer> {
  // 12×12 semi-transparent dark L mark
  const size = 12;
  const buf = Buffer.alloc(size * size * 4, 0);
  for (let i = 0; i < size; i++) {
    // top edge
    setPx(buf, size, i, 0, 40, 40, 40, 180);
    // left edge
    setPx(buf, size, 0, i, 40, 40, 40, 180);
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 4 } })
    .png()
    .toBuffer();
}

function setPx(
  buf: Buffer,
  stride: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number
): void {
  const i = (y * stride + x) * 4;
  buf[i] = r;
  buf[i + 1] = g;
  buf[i + 2] = b;
  buf[i + 3] = a;
}

/** Exact expected photo pixel size for a preset at 300 DPI. */
export function expectedPhotoPx(presetId: DocPresetId): {
  widthPx: number;
  heightPx: number;
} {
  const p = DOC_PRESETS[presetId];
  return { widthPx: mmToPx(p.widthMm), heightPx: mmToPx(p.heightMm) };
}
