import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  estimateFaceBox,
  processPortrait,
  restoreFacePixels,
  buildPersonMatte,
} from "../server/services/imageProcess.js";
import { makeTestPortrait } from "./helpers.js";
// sharp used for metadata in e2e face-lock case

describe("face lock — 0% facial pixel modification", () => {
  it("restoreFacePixels copies original face bytes exactly", () => {
    const w = 20;
    const h = 20;
    const rgba = Buffer.alloc(w * h * 4, 10);
    const rgb = Buffer.alloc(w * h * 3, 200);
    // mark face region in original
    for (let y = 5; y < 15; y++) {
      for (let x = 5; x < 15; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 11;
        rgba[i + 1] = 22;
        rgba[i + 2] = 33;
        rgba[i + 3] = 255;
      }
    }
    restoreFacePixels(rgb, rgba, w, h, { x: 5, y: 5, width: 10, height: 10 });
    for (let y = 5; y < 15; y++) {
      for (let x = 5; x < 15; x++) {
        const i = (y * w + x) * 3;
        expect(rgb[i]).toBe(11);
        expect(rgb[i + 1]).toBe(22);
        expect(rgb[i + 2]).toBe(33);
      }
    }
  });

  it("person matte keeps face fully opaque", () => {
    const face = { x: 40, y: 30, width: 80, height: 100 };
    const matte = buildPersonMatte(200, 260, face);
    for (let y = face.y; y < face.y + face.height; y++) {
      for (let x = face.x; x < face.x + face.width; x++) {
        expect(matte[y * 200 + x]).toBe(255);
      }
    }
  });

  it("end-to-end processing preserves face-mask region pixels", async () => {
    const portrait = await makeTestPortrait({ width: 600, height: 800 });
    const meta = await sharp(portrait).metadata();
    const faceSrc = estimateFaceBox(meta.width!, meta.height!);

    // Geometry-only baseline: process with no bg/outfit/light changes that could
    // alter non-protected regions, then compare protected output face box.
    const baseline = await processPortrait(portrait, {
      presetId: "gplx",
      bg: "#FFFFFF",
      outfit: "original",
      studioLight: false,
      faceBox: faceSrc,
    });

    const heavilyProcessed = await processPortrait(portrait, {
      presetId: "gplx",
      bg: "#1F6FD1",
      outfit: "vest",
      studioLight: true,
      faceBox: faceSrc,
    });

    // Pre-JPEG locked face RGB must be byte-identical (0% face modification)
    expect(heavilyProcessed.outputFaceBox).toEqual(baseline.outputFaceBox);
    expect(Buffer.compare(baseline.faceRegionRgb, heavilyProcessed.faceRegionRgb)).toBe(
      0
    );
  });
});
