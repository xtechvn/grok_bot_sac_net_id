import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { computeSheetLayout, expectedPhotoPx, generatePrintSheet, mmToPx } from "../server/services/printSheet.js";
import { PRINT_SHEET, type DocPresetId, type SizeVariant } from "../server/config.js";
import { makeTestPortrait } from "./helpers.js";

const VARIANTS: Array<[DocPresetId, SizeVariant | undefined, number, number, number, boolean]> = [
  ["gplx", undefined, 354, 472, 8, true],
  ["anh_the", "3x4", 354, 472, 8, true],
  ["anh_the", "4x6", 472, 709, 4, false],
  ["hochieu", undefined, 472, 709, 4, false],
  ["visa_asia", undefined, 413, 531, 6, false],
  ["visa_us", undefined, 591, 591, 2, false],
];

describe("print sheet 10×15 cm @ 300 DPI", () => {
  it("canvas is exactly 1181×1772 px", () => {
    expect([PRINT_SHEET.widthPx, PRINT_SHEET.heightPx]).toEqual([1181, 1772]);
    expect(mmToPx(100)).toBe(1181);
    expect(mmToPx(150)).toBe(1772);
  });

  for (const [presetId, size, pw, ph, count, rotated] of VARIANTS) {
    it(presetId + (size ? " " + size : "") + ": exact mm size, positive margins/gaps, no overlap, density 300", async () => {
      expect(expectedPhotoPx(presetId, size)).toEqual({ widthPx: pw, heightPx: ph });
      const L = computeSheetLayout(presetId, size);
      expect(L.tiles.length).toBe(count);
      expect(L.rotated).toBe(rotated);
      expect(L.marginX).toBeGreaterThan(0);
      expect(L.marginY).toBeGreaterThan(0);
      expect(L.gapX).toBeGreaterThan(0);
      expect(L.gapY).toBeGreaterThan(0);
      for (const t of L.tiles) {
        expect([t.width, t.height]).toEqual(rotated ? [ph, pw] : [pw, ph]);
        expect(t.left).toBeGreaterThan(0);
        expect(t.top).toBeGreaterThan(0);
        expect(t.left + t.width).toBeLessThan(PRINT_SHEET.widthPx);
        expect(t.top + t.height).toBeLessThan(PRINT_SHEET.heightPx);
      }
      for (let i = 0; i < L.tiles.length; i++)
        for (let j = i + 1; j < L.tiles.length; j++) {
          const a = L.tiles[i];
          const b = L.tiles[j];
          const overlap = a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
          expect(overlap).toBe(false);
        }
      const sheet = await generatePrintSheet(await makeTestPortrait({ width: pw, height: ph }), presetId, 1, size);
      const meta = await sharp(sheet.png).metadata();
      expect([meta.width, meta.height]).toEqual([1181, 1772]);
      expect(meta.density).toBe(300);
      expect(sheet.count).toBe(count);
      // gutters stay white (tiles really do not touch): pixel between first two rows/cols
      const t0 = L.tiles[0];
      const gx = t0.left + t0.width + Math.floor(L.gapX / 2);
      const gy = t0.top + Math.floor(t0.height / 2);
      const px = await sharp(sheet.png).extract({ left: Math.min(gx, 1180), top: gy, width: 1, height: 1 }).raw().toBuffer();
      expect(px[0]).toBeGreaterThan(240);
    });
  }
});
