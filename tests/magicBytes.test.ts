import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  assertValidImageBuffer,
  detectImageKind,
  detectSpoofedPayload,
} from "../server/services/magicBytes.js";
import { stripExif } from "../server/services/imageProcess.js";

describe("magic-byte validation", () => {
  it("accepts real JPEG/PNG/WEBP", async () => {
    const jpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#112233" },
    })
      .jpeg()
      .toBuffer();
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#112233" },
    })
      .png()
      .toBuffer();
    const webp = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#112233" },
    })
      .webp()
      .toBuffer();

    expect(detectImageKind(jpeg)).toBe("jpeg");
    expect(detectImageKind(png)).toBe("png");
    expect(detectImageKind(webp)).toBe("webp");
    expect(assertValidImageBuffer(jpeg, 10_000_000).ok).toBe(true);
  });

  it("rejects spoofed SVG renamed .jpg", () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
    );
    expect(detectSpoofedPayload(svg)).toBe("svg");
    expect(detectImageKind(svg)).toBeNull();
    const res = assertValidImageBuffer(svg, 10_000_000);
    expect(res.ok).toBe(false);
  });

  it("rejects spoofed PDF renamed .jpg", () => {
    const pdf = Buffer.from("%PDF-1.4 fake content");
    expect(detectSpoofedPayload(pdf)).toBe("pdf");
    const res = assertValidImageBuffer(pdf, 10_000_000);
    expect(res.ok).toBe(false);
  });

  it("rejects script-like payloads", () => {
    const script = Buffer.from('<script>alert(1)</script>');
    expect(detectSpoofedPayload(script)).toBe("script");
    expect(assertValidImageBuffer(script, 10_000_000).ok).toBe(false);
  });

  it("strips EXIF metadata on upload processing", async () => {
    // Build JPEG then re-encode via stripExif — output must have no orientation/exif bag
    const jpeg = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#abcdef" },
    })
      .jpeg()
      .withMetadata({
        exif: {
          IFD0: { Copyright: "secret-should-go" },
        },
      })
      .toBuffer();

    const cleaned = await stripExif(jpeg);
    const meta = await sharp(cleaned).metadata();
    expect(meta.format).toBe("png");
    expect(meta.exif).toBeUndefined();
    expect(cleaned.toString("latin1").includes("secret-should-go")).toBe(false);
  });
});
