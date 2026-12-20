import { describe, expect, it } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createTestApp, makeNoFaceImages, makeTestPortrait } from "./helpers.js";

describe("API integration flow", () => {
  it("upload → process (real 5/5) → export → order happy path", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const upload = await request(app).post("/api/upload").attach("photo", await makeTestPortrait(), "test.jpg").expect(200);
      expect(upload.body.faceBox.width).toBeGreaterThan(100);
      const processed = await request(app)
        .post("/api/process")
        .send({ sessionId: upload.body.sessionId, presetId: "visa_us", outfit: "shirt_white", bg: "#FFFFFF", studioLight: true, autoFix: true, logOutfit: true })
        .expect(200);
      expect(processed.body.compliance.score).toBe(5);
      expect(processed.body.compliance.items.every((i: { detail: string }) => i.detail.length > 0)).toBe(true);
      expect(processed.body).toHaveProperty("outfitWarning");

      const exported = await request(app).post("/api/export").send({ sessionId: upload.body.sessionId, presetId: "visa_us" }).expect(200);
      expect(exported.body.filename).toBe("visa_us_5x5.jpg");
      expect(exported.body.bytes).toBeLessThan(240 * 1024);
      const file = await request(app).get(exported.body.url).buffer(true).expect(200);
      const meta = await sharp(file.body).metadata();
      expect([meta.width, meta.height]).toEqual([600, 600]);

      const order = await request(app).post("/api/orders").send({
        sessionId: upload.body.sessionId, deliveryMode: "ship_30min", area: "Văn Quán", address: "12 Đường ABC",
        quantity: 1, recipientName: "Tran B", phone: "84987654321", idempotencyKey: "flow-1",
      });
      expect(order.status).toBe(201);
      expect(order.body.order.phone).toBe("0987654321");
      expect(order.body.sheet).toMatchObject({ widthPx: 1181, heightPx: 1772, dpi: 300, count: 2, cols: 1, rows: 2 });
      const sheet = await request(app).get(order.body.printSheetUrl).buffer(true).expect(200);
      expect((await sharp(sheet.body).metadata()).density).toBe(300);
    } finally {
      await cleanup();
    }
  });

  it("Ảnh thẻ phổ thông 4×6 is wired through process → export → order (4-up sheet)", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const up = await request(app).post("/api/upload").attach("photo", await makeTestPortrait({ fixture: "woman" }), "w.jpg").expect(200);
      const pr = await request(app).post("/api/process").send({ sessionId: up.body.sessionId, presetId: "anh_the", sizeVariant: "4x6", outfit: "original", bg: "#1F6FD1", studioLight: true, autoFix: true }).expect(200);
      expect([pr.body.width, pr.body.height, pr.body.sizeVariant]).toEqual([472, 709, "4x6"]);
      const ex = await request(app).post("/api/export").send({ sessionId: up.body.sessionId, presetId: "anh_the", sizeVariant: "4x6" }).expect(200);
      expect([ex.body.width, ex.body.height, ex.body.filename]).toEqual([472, 709, "anh_the_4x6.jpg"]);
      const order = await request(app).post("/api/orders").send({
        sessionId: up.body.sessionId, deliveryMode: "pickup_15min", area: "Ao Sen", quantity: 2, recipientName: "Le C", phone: "0912345678", idempotencyKey: "flow-46",
      }).expect(201);
      expect(order.body.sheet).toMatchObject({ photoWidthPx: 472, photoHeightPx: 709, count: 4, cols: 2, rows: 2, rotated: false });
      expect(order.body.order.presetId).toBe("anh_the:4x6");
    } finally {
      await cleanup();
    }
  });

  it("identical /api/process calls are idempotent: no re-processing, no duplicate KPI", async () => {
    const { app, deps, cleanup } = await createTestApp();
    try {
      const up = await request(app).post("/api/upload").attach("photo", await makeTestPortrait(), "t.jpg").expect(200);
      const body = { sessionId: up.body.sessionId, presetId: "gplx", outfit: "vest", bg: "#FFFFFF", studioLight: true, logOutfit: true };
      const first = await request(app).post("/api/process").send(body).expect(200);
      const second = await request(app).post("/api/process").send(body).expect(200);
      expect(first.body.cached).toBeUndefined();
      expect(second.body.cached).toBe(true);
      expect((await deps.kpi.getFunnelCounts()).outfit_applied).toBe(1);
    } finally {
      await cleanup();
    }
  });

  it("upload of an image without a human face is rejected (422) with the Vietnamese message", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const imgs = await makeNoFaceImages();
      const res = await request(app).post("/api/upload").attach("photo", imgs.stripes, "stripes.jpg");
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("no_face");
      expect(res.body.error).toMatch(/Không phát hiện khuôn mặt người rõ ràng/);
    } finally {
      await cleanup();
    }
  });

  it("rejects invalid upload types with Vietnamese guidance", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const res = await request(app).post("/api/upload").attach("photo", Buffer.from("%PDF-1.7 spoof"), "fake.jpg");
      expect(res.status).toBe(400);
      expect(String(res.body.error)).toMatch(/ảnh hợp lệ|JPG|PNG|WEBP|HEIC/i);
    } finally {
      await cleanup();
    }
  });
});
