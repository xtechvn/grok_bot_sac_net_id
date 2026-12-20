import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  expectedPhotoPx,
  generatePrintSheet,
  mmToPx,
} from "../server/services/printSheet.js";
import { PRINT_SHEET } from "../server/config.js";
import { makeTestPortrait } from "./helpers.js";
import { processPortrait } from "../server/services/imageProcess.js";

describe("print sheet 10×15 @ 300 DPI", () => {
  it("is exactly 1181×1772 px", async () => {
    expect(PRINT_SHEET.widthPx).toBe(1181);
    expect(PRINT_SHEET.heightPx).toBe(1772);
    expect(mmToPx(100)).toBe(1181);
    expect(mmToPx(150)).toBe(1772);

    const portrait = await makeTestPortrait();
    const processed = await processPortrait(portrait, {
      presetId: "gplx",
      bg: "#FFFFFF",
      outfit: "original",
      studioLight: false,
    });
    const sheet = await generatePrintSheet(processed.jpeg, "gplx", 1);
    const meta = await sharp(sheet.png).metadata();
    expect(meta.width).toBe(1181);
    expect(meta.height).toBe(1772);
  });

  it("uses exact millimeter photo sizes", async () => {
    const cases = [
      ["gplx", 30, 40],
      ["hochieu", 40, 60],
      ["visa_us", 50, 50],
      ["visa_asia", 35, 45],
    ] as const;

    const portrait = await makeTestPortrait();
    for (const [id, wMm, hMm] of cases) {
      const processed = await processPortrait(portrait, {
        presetId: id,
        bg: "#FFFFFF",
        outfit: "original",
        studioLight: false,
      });
      const sheet = await generatePrintSheet(processed.jpeg, id, 1);
      const expected = expectedPhotoPx(id);
      expect(expected.widthPx).toBe(mmToPx(wMm));
      expect(expected.heightPx).toBe(mmToPx(hMm));
      expect(sheet.photoWidthPx).toBe(expected.widthPx);
      expect(sheet.photoHeightPx).toBe(expected.heightPx);
    }
  });
});
