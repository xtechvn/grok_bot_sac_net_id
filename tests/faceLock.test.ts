import { describe, expect, it } from "vitest";
import { buildFaceLockMask, processPortrait, restoreFacePixels } from "../server/services/imageProcess.js";
import { makeTestPortrait } from "./helpers.js";

describe("face lock — 0% facial pixel modification", () => {
  it("restoreFacePixels copies original face bytes exactly inside the mask", () => {
    const w = 20;
    const h = 20;
    const orig = Buffer.alloc(w * h * 3, 33);
    const out = Buffer.alloc(w * h * 3, 200);
    const mask = buildFaceLockMask(w, h, { x: 5, y: 5, width: 10, height: 10 });
    restoreFacePixels(out, orig, mask);
    let locked = 0;
    for (let i = 0; i < w * h; i++) {
      if (mask[i]) {
        locked++;
        expect(out[i * 3]).toBe(33);
      } else expect(out[i * 3]).toBe(200);
    }
    expect(locked).toBeGreaterThan(60);
  });

  it("bg / outfit / studio light never change locked face pixels (real YuNet face)", async () => {
    const portrait = await makeTestPortrait({ fixture: "woman" });
    const baseline = await processPortrait(portrait, { presetId: "anh_the", bg: "#FFFFFF", outfit: "original", studioLight: false });
    const heavy = await processPortrait(portrait, { presetId: "anh_the", bg: "#1F6FD1", outfit: "vest", studioLight: true });
    expect(heavy.outputFaceBox).toEqual(baseline.outputFaceBox);
    expect(baseline.faceRegionRgb.length).toBeGreaterThan(3 * 5000);
    expect(Buffer.compare(baseline.faceRegionRgb, heavy.faceRegionRgb)).toBe(0);
    // and identical to the geometry-only crop (no smoothing / beautify / regeneration)
    expect(Buffer.compare(heavy.faceRegionRgb, heavy.faceRegionGeometryRgb)).toBe(0);
  });
});
