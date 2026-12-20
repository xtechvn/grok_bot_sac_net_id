import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { detectPrimaryFace, eyeRollDeg, segmentPerson } from "../server/services/vision.js";
import { assessInputQuality, NO_FACE_MESSAGE, processPortrait, FaceNotFoundError } from "../server/services/imageProcess.js";
import { makeNoFaceImages, readFixture } from "./helpers.js";

describe("real ONNX face detection (YuNet) + landmarks", () => {
  for (const name of ["woman", "man", "nasa"] as const) {
    it("detects the face and 5 landmarks in " + name, async () => {
      const buf = await readFixture(name);
      const { face } = await detectPrimaryFace(buf);
      expect(face).not.toBeNull();
      const f = face!;
      expect(f.score).toBeGreaterThan(0.8);
      expect(f.eyeL.x).toBeLessThan(f.nose.x);
      expect(f.nose.x).toBeLessThan(f.eyeR.x);
      expect((f.eyeL.y + f.eyeR.y) / 2).toBeLessThan(f.nose.y);
      expect(f.nose.y).toBeLessThan((f.mouthL.y + f.mouthR.y) / 2);
      expect(Math.abs(eyeRollDeg(f))).toBeLessThan(3);
      const q = await assessInputQuality(buf);
      expect(q.ok).toBe(true);
    });
  }

  it("measures head roll on a rotated portrait (±10°)", async () => {
    const buf = await readFixture("nasa");
    const rotated = await sharp(buf).rotate(10, { background: "#808080" }).jpeg().toBuffer();
    const { face } = await detectPrimaryFace(rotated);
    expect(eyeRollDeg(face!)).toBeGreaterThan(7);
    expect(eyeRollDeg(face!)).toBeLessThan(13);
  });

  it("rejects every non-face image with the Vietnamese message and never scores it", async () => {
    const imgs = await makeNoFaceImages();
    for (const [name, buf] of Object.entries(imgs)) {
      const q = await assessInputQuality(buf);
      expect(q.ok, name).toBe(false);
      expect(q.code, name).toBe("no_face");
      expect(q.message).toBe(NO_FACE_MESSAGE);
      await expect(processPortrait(buf, { presetId: "visa_us", bg: "#FFFFFF", outfit: "original", studioLight: true, autoFix: true })).rejects.toBeInstanceOf(FaceNotFoundError);
    }
  });
});

describe("real ONNX portrait segmentation (MODNet)", () => {
  it("separates person from background (busy flag background)", async () => {
    const buf = await readFixture("nasa");
    const { face } = await detectPrimaryFace(buf);
    const seg = await segmentPerson(buf);
    const at = (x: number, y: number) => seg.matte[Math.round(y) * seg.width + Math.round(x)];
    expect(at(face!.x + face!.width / 2, face!.y + face!.height / 2)).toBeGreaterThan(230);
    expect(at(10, 10)).toBeLessThan(25);
    expect(at(seg.width - 10, 10)).toBeLessThan(25);
    expect(at(face!.x + face!.width / 2, face!.y + face!.height * 1.8)).toBeGreaterThan(200); // neck/chest
  });
});
