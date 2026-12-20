import sharp from "sharp";
import { PRINT_SHEET, resolvePreset, type DocPreset, type DocPresetId, type SizeVariant } from "../config.js";

/** mm → px at given DPI */
export function mmToPx(mm: number, dpi: number = PRINT_SHEET.dpi): number {
  return Math.round((mm / 25.4) * dpi);
}

export interface Tile {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SheetLayout {
  cols: number;
  rows: number;
  /** Photos rotated 90° on the sheet (3×4 cm 8-up). */
  rotated: boolean;
  /** Exact photo size in px (portrait orientation, before rotation). */
  photoWidthPx: number;
  photoHeightPx: number;
  /** Tile size on the sheet (after rotation). */
  tileWidthPx: number;
  tileHeightPx: number;
  marginX: number;
  marginY: number;
  /** Horizontal gap between columns (equals marginX when there is a single column). */
  gapX: number;
  gapY: number;
  tiles: Tile[];
}

export interface PrintSheetResult {
  png: Buffer;
  widthPx: number;
  heightPx: number;
  photoWidthPx: number;
  photoHeightPx: number;
  count: number;
  dpi: number;
  layout: SheetLayout;
}

/** Grid per photo size so every layout fits a 10×15 cm sheet with positive margins & gaps. */
function gridFor(preset: DocPreset): { cols: number; rows: number; rotated: boolean } {
  const key = preset.widthMm + "x" + preset.heightMm;
  switch (key) {
    case "30x40":
      return { cols: 2, rows: 4, rotated: true }; // 8 × (40×30 mm landscape tiles)
    case "40x60":
      return { cols: 2, rows: 2, rotated: false }; // 4-up
    case "35x45":
      return { cols: 2, rows: 3, rotated: false }; // 6-up
    case "50x50":
      return { cols: 1, rows: 2, rotated: false }; // 2-up
    default:
      throw new Error("No print layout for " + key);
  }
}

/** Evenly distribute free space: margin = gap = free / (n + 1); remainder goes to the outer margins. */
function distribute(total: number, n: number, size: number): { margin: number; gap: number } {
  const free = total - n * size;
  if (free <= 0) throw new Error("Layout overflow");
  const gap = Math.floor(free / (n + 1));
  const margin = Math.floor((free - gap * (n - 1)) / 2);
  return { margin, gap };
}

export function computeSheetLayout(presetId: DocPresetId, sizeVariant?: SizeVariant): SheetLayout {
  const preset = resolvePreset(presetId, sizeVariant);
  const photoW = mmToPx(preset.widthMm);
  const photoH = mmToPx(preset.heightMm);
  const { cols, rows, rotated } = gridFor(preset);
  const tileW = rotated ? photoH : photoW;
  const tileH = rotated ? photoW : photoH;
  const x = distribute(PRINT_SHEET.widthPx, cols, tileW);
  const y = distribute(PRINT_SHEET.heightPx, rows, tileH);
  const tiles: Tile[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({
        left: x.margin + c * (tileW + x.gap),
        top: y.margin + r * (tileH + y.gap),
        width: tileW,
        height: tileH,
      });
    }
  }
  return {
    cols,
    rows,
    rotated,
    photoWidthPx: photoW,
    photoHeightPx: photoH,
    tileWidthPx: tileW,
    tileHeightPx: tileH,
    marginX: x.margin,
    marginY: y.margin,
    gapX: cols > 1 ? x.gap : x.margin,
    gapY: rows > 1 ? y.gap : y.margin,
    tiles,
  };
}

/** Thin grey cut ticks drawn ONLY in the white gutters (never on a photo). */
function cutMarksSvg(layout: SheetLayout): string {
  const len = Math.max(6, Math.min(14, Math.floor(Math.min(layout.gapX, layout.gapY, layout.marginX, layout.marginY) / 2) - 2));
  const off = 3;
  const lines: string[] = [];
  for (const t of layout.tiles) {
    const corners: Array<[number, number, number, number]> = [
      [t.left, t.top, -1, -1],
      [t.left + t.width, t.top, 1, -1],
      [t.left, t.top + t.height, -1, 1],
      [t.left + t.width, t.top + t.height, 1, 1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      lines.push('<line x1="' + (cx + dx * off) + '" y1="' + cy + '" x2="' + (cx + dx * (off + len)) + '" y2="' + cy + '"/>');
      lines.push('<line x1="' + cx + '" y1="' + (cy + dy * off) + '" x2="' + cx + '" y2="' + (cy + dy * (off + len)) + '"/>');
    }
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + PRINT_SHEET.widthPx + '" height="' + PRINT_SHEET.heightPx + '">' +
    '<g stroke="#8a8a8a" stroke-width="1.5" shape-rendering="crispEdges">' + lines.join("") + "</g></svg>"
  );
}

/**
 * Generate a 300 DPI 10×15 cm (1181×1772 px) print-ready sheet with exact millimetre photo
 * sizes, strictly positive margins/gaps, zero overlap and density metadata = 300 DPI.
 */
export async function generatePrintSheet(
  portraitJpeg: Buffer,
  presetId: DocPresetId,
  quantitySheets: 1 | 2 = 1,
  sizeVariant?: SizeVariant
): Promise<PrintSheetResult> {
  void quantitySheets; // quantity = number of printed sheets; the file is one 10×15 sheet
  const layout = computeSheetLayout(presetId, sizeVariant);
  let photo = await sharp(portraitJpeg)
    .resize(layout.photoWidthPx, layout.photoHeightPx, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .png()
    .toBuffer();
  if (layout.rotated) photo = await sharp(photo).rotate(90).png().toBuffer();
  const composites: NonNullable<Parameters<ReturnType<typeof sharp>["composite"]>[0]> = layout.tiles.map((t) => ({ input: photo, left: t.left, top: t.top }));
  composites.push({ input: Buffer.from(cutMarksSvg(layout)), left: 0, top: 0 });
  const png = await sharp({
    create: {
      width: PRINT_SHEET.widthPx,
      height: PRINT_SHEET.heightPx,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .composite(composites)
    .withMetadata({ density: PRINT_SHEET.dpi })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return {
    png,
    widthPx: PRINT_SHEET.widthPx,
    heightPx: PRINT_SHEET.heightPx,
    photoWidthPx: layout.photoWidthPx,
    photoHeightPx: layout.photoHeightPx,
    count: layout.tiles.length,
    dpi: PRINT_SHEET.dpi,
    layout,
  };
}

/** Exact expected photo pixel size for a preset at 300 DPI. */
export function expectedPhotoPx(presetId: DocPresetId, sizeVariant?: SizeVariant): { widthPx: number; heightPx: number } {
  const p = resolvePreset(presetId, sizeVariant);
  return { widthPx: mmToPx(p.widthMm), heightPx: mmToPx(p.heightMm) };
}
