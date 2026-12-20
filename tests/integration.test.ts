import { describe, expect, it } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createTestApp, makeTestPortrait } from "./helpers.js";

describe("API integration flow", () => {
  it("upload → process → export → order happy path", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const portrait = await makeTestPortrait();

      const upload = await request(app)
        .post("/api/upload")
        .attach("photo", portrait, "test.jpg")
        .expect(200);

      expect(upload.body.sessionId).toBeTruthy();
      expect(upload.body.previewUrl).toMatch(/^\/api\/media\//);

      const media = await request(app).get(upload.body.previewUrl).expect(200);
      expect(media.headers["content-type"]).toMatch(/image/);

      const processed = await request(app)
        .post("/api/process")
        .send({
          sessionId: upload.body.sessionId,
          presetId: "visa_us",
          outfit: "shirt_white",
          bg: "#FFFFFF",
          studioLight: true,
          autoFix: true,
          logPreset: true,
          logOutfit: true,
          logBg: true,
        })
        .expect(200);

      expect(processed.body.compliance.score).toBe(5);

      const exported = await request(app)
        .post("/api/export")
        .send({ sessionId: upload.body.sessionId, presetId: "visa_us" })
        .expect(200);

      expect(exported.body.filename).toBe("visa_us_5x5.jpg");
      expect(exported.body.bytes).toBeLessThan(240 * 1024);
      expect(exported.body.width).toBe(600);
      expect(exported.body.height).toBe(600);

      const file = await request(app).get(exported.body.url).expect(200);
      const meta = await sharp(file.body).metadata();
      expect(meta.width).toBe(600);
      expect(meta.height).toBe(600);

      const order = await request(app)
        .post("/api/orders")
        .send({
          sessionId: upload.body.sessionId,
          deliveryMode: "ship_30min",
          area: "Văn Quán",
          address: "12 Đường ABC",
          quantity: 1,
          recipientName: "Tran B",
          phone: "84987654321",
          idempotencyKey: "flow-1",
        });
      expect([200, 201]).toContain(order.status);
      expect(order.body.order.phone).toBe("0987654321");
      expect(order.body.sheet.widthPx).toBe(1181);
      expect(order.body.sheet.heightPx).toBe(1772);

      const sheet = await request(app).get(order.body.printSheetUrl).expect(200);
      const sheetMeta = await sharp(sheet.body).metadata();
      expect(sheetMeta.width).toBe(1181);
      expect(sheetMeta.height).toBe(1772);
    } finally {
      await cleanup();
    }
  });

  it("rejects invalid upload types with Vietnamese guidance", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const res = await request(app)
        .post("/api/upload")
        .attach("photo", Buffer.from("%PDF-1.7 spoof"), "fake.jpg");
      expect(res.status).toBe(400);
      expect(String(res.body.error)).toMatch(/ảnh hợp lệ|JPG|PNG|WEBP|HEIC/i);
    } finally {
      await cleanup();
    }
  });
});
