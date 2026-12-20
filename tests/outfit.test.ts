import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { join } from "node:path";
import { getGarmentAnchors, loadGarment } from "../server/services/outfit.js";
import { buildFaceLockMask, refineFaceLock } from "../server/services/imageProcess.js";

const IDS = ["shirt_white", "vest", "ao_dai"] as const;

describe("photographic garment templates", () => {
  it("are RGBA PNGs with measured anchors and zero green spill", async () => {
    for (const id of IDS) {
      const a = getGarmentAnchors(id);
      expect(a.notchY).toBeGreaterThan(a.cavityTopY);
      expect(a.cavityR - a.cavityL).toBeGreaterThan(40);
      expect(a.shoulderR - a.shoulderL).toBeGreaterThan((a.cavityR - a.cavityL) * 2);
      const { data, info } = await sharp(join("server/assets/outfits", id + ".png")).raw().toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(4);
      let spill = 0;
      let visible = 0;
      for (let p = 0; p < info.width * info.height; p++) {
        if (data[p * 4 + 3] < 16) continue;
        visible++;
        if (data[p * 4 + 1] > Math.max(data[p * 4], data[p * 4 + 2]) + 6) spill++;
      }
      expect(spill / visible).toBeLessThan(0.001);
      const t = await loadGarment(id);
      // neck opening is filled (opaque inner collar) for compositing
      expect(t.rgba[((a.cavityTopY + 4) * t.width + Math.round(a.cavityCx)) * 4 + 3]).toBe(255);
    }
  });

  it("face lock ∩ person matte releases old-background pixels but keeps the face interior", () => {
    const w = 40;
    const h = 40;
    const box = { x: 5, y: 5, width: 30, height: 30 };
    const lock = buildFaceLockMask(w, h, box);
    const before = lock.reduce((s, v) => s + v, 0);
    const matte = Buffer.alloc(w * h, 255);
    for (let y = 25; y < h; y++) for (let x = 0; x < 10; x++) matte[y * w + x] = 0; // background under the cheek
    refineFaceLock(lock, matte, w, h, box);
    for (let y = 25; y < h; y++) for (let x = 0; x < 10; x++) expect(lock[y * w + x]).toBe(0);
    expect(lock[20 * w + 20]).toBe(1);
    expect(lock.reduce((s, v) => s + v, 0)).toBeLessThan(before);
  });
});
