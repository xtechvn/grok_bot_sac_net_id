import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { exportDigital, processPortrait } from "../server/services/imageProcess.js";
import { DOC_PRESETS } from "../server/config.js";
import { makeTestPortrait } from "./helpers.js";

describe("digital export dimensions & compression", () => {
  it("exports DS-160 at exact 600×600 and < 240 KB", async () => {
    const portrait = await makeTestPortrait({ width: 1000, height: 1000 });
    const processed = await processPortrait(portrait, {
      presetId: "visa_us",
      bg: "#FFFFFF",
      outfit: "original",
      studioLight: true,
    });
    const exported = await exportDigital({
      processedJpeg: processed.jpeg,
      presetId: "visa_us",
    });
    const meta = await sharp(exported.buffer).metadata();
    expect(meta.width).toBe(600);
    expect(meta.height).toBe(600);
    expect(exported.buffer.length).toBeLessThan(240 * 1024);
    expect(exported.filename).toBe("visa_us_5x5.jpg");
  });

  it("exports GPLX under 700 KB with filename ≤ 20 chars", async () => {
    const portrait = await makeTestPortrait();
    const processed = await processPortrait(portrait, {
      presetId: "gplx",
      bg: "#FFFFFF",
      outfit: "shirt_white",
      studioLight: true,
    });
    const exported = await exportDigital({
      processedJpeg: processed.jpeg,
      presetId: "gplx",
    });
    const preset = DOC_PRESETS.gplx;
    const meta = await sharp(exported.buffer).metadata();
    expect(meta.width).toBe(preset.widthPx);
    expect(meta.height).toBe(preset.heightPx);
    expect(exported.buffer.length).toBeLessThan(700 * 1024);
    expect(exported.filename.length).toBeLessThanOrEqual(20);
    expect(exported.filename).toBe("gplx_3x4_chuan.jpg");
  });
});
