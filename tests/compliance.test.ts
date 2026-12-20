import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { processPortrait } from "../server/services/imageProcess.js";
import { readFixture } from "./helpers.js";

const ids = (r: { compliance: { items: { id: string; ok: boolean }[] } }) =>
  Object.fromEntries(r.compliance.items.map((i) => [i.id, i.ok]));

describe("real 5-criteria compliance (no hardcoded checks)", () => {
  it("real portraits reach 5/5 for every portal after Tự sửa nhanh, with measured values", async () => {
    const buf = await readFixture("man");
    for (const presetId of ["gplx", "hochieu", "visa_us", "visa_asia", "anh_the"] as const) {
      const r = await processPortrait(buf, { presetId, bg: "#FFFFFF", outfit: "original", studioLight: true, autoFix: true });
      expect(r.compliance.score, presetId + JSON.stringify(r.compliance.items)).toBe(5);
      expect(r.measurements.headRatio).toBeGreaterThanOrEqual(r.preset.headRatioMin);
      expect(r.measurements.headRatio).toBeLessThanOrEqual(r.preset.headRatioMax);
      expect(r.measurements.eyeRatio).toBeGreaterThanOrEqual(r.preset.eyeRatioMin);
      expect(r.measurements.eyeRatio).toBeLessThanOrEqual(r.preset.eyeRatioMax);
      if (r.preset.maxKb) expect(r.measurements.file.bytes).toBeLessThan(r.preset.maxKb * 1024);
    }
  });

  it("tilted head fails 'Mặt nhìn thẳng'; Tự sửa nhanh really deskews and re-measures", async () => {
    const buf = await readFixture("nasa");
    const tilted = await sharp(buf).rotate(12, { background: "#808080" }).jpeg({ quality: 92 }).toBuffer();
    const plain = await processPortrait(tilted, { presetId: "visa_us", bg: "#FFFFFF", outfit: "vest", studioLight: true });
    expect(ids(plain).face).toBe(false);
    expect(plain.outfitWarning).toMatch(/nghiêng/);
    const fixed = await processPortrait(tilted, { presetId: "visa_us", bg: "#FFFFFF", outfit: "vest", studioLight: true, autoFix: true });
    expect(ids(fixed).face).toBe(true);
    expect(Math.abs(fixed.measurements.rollDeg)).toBeLessThan(3);
    expect(fixed.autoFixActions.join(" ")).toMatch(/Chỉnh thẳng/);
  });

  it("a badly under-exposed face fails 'Đủ sáng đều' and autoFix does NOT force 5/5 (face lock)", async () => {
    const buf = await readFixture("woman");
    const dark = await sharp(buf).linear(0.22, 0).jpeg({ quality: 92 }).toBuffer();
    const r = await processPortrait(dark, { presetId: "gplx", bg: "#FFFFFF", outfit: "original", studioLight: true, autoFix: true });
    expect(ids(r).light).toBe(false);
    expect(r.compliance.score).toBeLessThan(5);
    expect(r.compliance.items.find((i) => i.id === "light")!.hint).toBeTruthy();
  });

  it("tight crop without autoFix fails head ratio; autoFix re-crops to the DS-160 band", async () => {
    const buf = await readFixture("man");
    const meta = await sharp(buf).metadata();
    // crop tightly around the head so the standard frame cannot fit inside the photo
    const tight = await sharp(buf).extract({ left: 150, top: 120, width: meta.width! - 300, height: 560 }).jpeg().toBuffer();
    const plain = await processPortrait(tight, { presetId: "visa_us", bg: "#FFFFFF", outfit: "original", studioLight: false });
    expect(ids(plain).ratio).toBe(false);
    const fixed = await processPortrait(tight, { presetId: "visa_us", bg: "#FFFFFF", outfit: "original", studioLight: false, autoFix: true });
    expect(ids(fixed).ratio).toBe(true);
  });

  it("blue background is measured: not allowed for DS-160 → forced white; allowed for ảnh thẻ", async () => {
    const buf = await readFixture("man");
    const r = await processPortrait(buf, { presetId: "anh_the", bg: "#1F6FD1", outfit: "shirt_white", studioLight: true, autoFix: true });
    expect(ids(r).bg).toBe(true);
    expect(r.measurements.bgMeanDist).toBeLessThan(8);
    const us = await processPortrait(buf, { presetId: "visa_us", bg: "#1F6FD1", outfit: "original", studioLight: true, autoFix: true });
    expect(ids(us).bg).toBe(true);
    const px = await sharp(us.jpeg).extract({ left: 3, top: 3, width: 1, height: 1 }).raw().toBuffer();
    expect(px[0]).toBeGreaterThan(245);
    expect(px[2]).toBeGreaterThan(245);
  });

  it("4×6 size variant of Ảnh thẻ phổ thông outputs 472×709", async () => {
    const buf = await readFixture("woman");
    const r = await processPortrait(buf, { presetId: "anh_the", sizeVariant: "4x6", bg: "#FFFFFF", outfit: "ao_dai", studioLight: true, autoFix: true });
    expect([r.width, r.height]).toEqual([472, 709]);
    expect(r.compliance.score).toBe(5);
  });

  it("warm processing time is measured and logged for QA", async () => {
    const buf = await readFixture("man");
    await processPortrait(buf, { presetId: "gplx", bg: "#FFFFFF", outfit: "original", studioLight: true });
    const runs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      await processPortrait(buf, { presetId: "gplx", bg: "#FFFFFF", outfit: "vest", studioLight: true, autoFix: true });
      runs.push(performance.now() - t);
    }
    const avg = runs.reduce((a, b) => a + b, 0) / runs.length;
    console.log("[perf] warm processPortrait avg " + Math.round(avg) + " ms (runs: " + runs.map(Math.round).join(", ") + ")");
    expect(avg).toBeLessThan(5000);
  });
});
