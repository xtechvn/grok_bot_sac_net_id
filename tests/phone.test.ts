import { describe, expect, it } from "vitest";
import request from "supertest";
import { normalizePhone } from "../server/services/phone.js";
import { createTestApp, makeTestPortrait } from "./helpers.js";
import { stripExif } from "../server/services/imageProcess.js";

describe("phone normalization & order idempotency", () => {
  it("normalizes +84, 84, and 0 prefixes", () => {
    expect(normalizePhone("0912345678")).toEqual({ ok: true, phone: "0912345678" });
    expect(normalizePhone("+84912345678")).toEqual({ ok: true, phone: "0912345678" });
    expect(normalizePhone("84912345678")).toEqual({ ok: true, phone: "0912345678" });
    expect(normalizePhone("+84 912 345 678")).toEqual({
      ok: true,
      phone: "0912345678",
    });
    expect(normalizePhone("123").ok).toBe(false);
  });

  it("blocks duplicate print orders via idempotency key", async () => {
    const { app, deps, cleanup } = await createTestApp();
    try {
      const session = await deps.sessions.createSession();
      const portrait = await makeTestPortrait();
      await deps.sessions.writeFile(session.id, "original.png", await stripExif(portrait));

      await request(app)
        .post("/api/process")
        .send({
          sessionId: session.id,
          presetId: "anh_the",
          outfit: "original",
          bg: "#FFFFFF",
          studioLight: true,
          autoFix: true,
        })
        .expect(200);

      const payload = {
        sessionId: session.id,
        deliveryMode: "pickup_15min",
        area: "Ao Sen",
        quantity: 1,
        recipientName: "Nguyen Van A",
        phone: "+84912345678",
        idempotencyKey: "idem-test-001",
      };

      const first = await request(app).post("/api/orders").send(payload);
      expect([200, 201]).toContain(first.status);
      expect(first.body.duplicate).toBe(false);
      expect(first.body.order.phone).toBe("0912345678");

      const second = await request(app).post("/api/orders").send(payload);
      expect(second.status).toBe(200);
      expect(second.body.duplicate).toBe(true);
      expect(second.body.order.id).toBe(first.body.order.id);
      expect((await deps.orders.list()).length).toBe(1);
    } finally {
      await cleanup();
    }
  });
});
