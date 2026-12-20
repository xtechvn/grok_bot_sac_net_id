import { describe, expect, it } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createTestApp, makeTestPortrait } from "./helpers.js";
import { detectImageKind } from "../server/services/magicBytes.js";

async function uploadAndOrder(app: Parameters<typeof request>[0]) {
  const up = await request(app).post("/api/upload").attach("photo", await makeTestPortrait(), "a.jpg").expect(200);
  await request(app).post("/api/process").send({ sessionId: up.body.sessionId, presetId: "gplx", outfit: "original", bg: "#FFFFFF", studioLight: true, autoFix: true }).expect(200);
  const order = await request(app).post("/api/orders").send({
    sessionId: up.body.sessionId, deliveryMode: "ship_30min", area: "Văn Quán", address: "12 Đường ABC",
    quantity: 1, recipientName: "Tran B", phone: "0987654321", idempotencyKey: "k-" + Date.now(),
  });
  expect(order.status).toBe(201);
  return { sessionId: up.body.sessionId as string, order: order.body.order as { id: string } };
}

describe("admin authentication", () => {
  it("every /api/admin/* route returns 401 without credentials", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      for (const p of ["/api/admin/overview", "/api/admin/me", "/api/admin/orders/00000000-0000-0000-0000-000000000000/print-sheet"]) {
        await request(app).get(p).expect(401);
      }
      await request(app).get("/api/admin/overview").set("Authorization", "Bearer wrong").expect(401);
      await request(app).post("/api/admin/login").send({ password: "nope" }).expect(401);
    } finally {
      await cleanup();
    }
  });

  it("login sets a signed HttpOnly cookie; static ADMIN_TOKEN works as Bearer", async () => {
    const { app, cleanup } = await createTestApp({ adminToken: "static-token-123" });
    try {
      const login = await request(app).post("/api/admin/login").send({ password: "test-admin-pass" }).expect(200);
      const cookie = String(login.headers["set-cookie"]);
      expect(cookie).toMatch(/sn_admin=/);
      expect(cookie).toMatch(/HttpOnly/);
      expect(cookie).toMatch(/SameSite=Strict/);
      await request(app).get("/api/admin/overview").set("Cookie", cookie.split(";")[0]).expect(200);
      await request(app).get("/api/admin/overview").set("Authorization", "Bearer static-token-123").expect(200);
      // tampered cookie is rejected
      await request(app).get("/api/admin/overview").set("Cookie", cookie.split(";")[0] + "x").expect(401);
    } finally {
      await cleanup();
    }
  });

  it("ordered print sheet is still downloadable by admin after the 15-min session purge", async () => {
    const { app, deps, cleanup } = await createTestApp({ adminToken: "t0k3n" });
    try {
      const { sessionId, order } = await uploadAndOrder(app);
      // simulate 20 minutes later: session hard-deleted
      const removed = await deps.sessions.purgeExpired(Date.now() + 20 * 60 * 1000);
      expect(removed).toBeGreaterThan(0);
      expect(await deps.sessions.readFile(sessionId, "original.png")).toBeNull();
      const ov = await request(app).get("/api/admin/overview").set("Authorization", "Bearer t0k3n").expect(200);
      const url = ov.body.orders[0].printSheetUrl as string;
      expect(url).toBe("/api/admin/orders/" + order.id + "/print-sheet");
      await request(app).get(url).expect(401);
      const sheet = await request(app).get(url).set("Authorization", "Bearer t0k3n").buffer(true).expect(200);
      expect(sheet.headers["content-type"]).toBe("image/png");
      const meta = await sharp(sheet.body).metadata();
      expect([meta.width, meta.height, meta.density]).toEqual([1181, 1772, 300]);
      // and it expires after ORDER_PRINT_TTL
      await deps.orderFiles!.purgeExpired(Date.now() + 25 * 60 * 60 * 1000);
      await request(app).get(url).set("Authorization", "Bearer t0k3n").expect(404);
    } finally {
      await cleanup();
    }
  });
});

describe("rate limit cannot be bypassed with spoofed X-Forwarded-For", () => {
  it("61st request in a minute is 429 even with a new fake IP every time (trust proxy off)", async () => {
    const { app, cleanup } = await createTestApp({ rateLimitMax: 60 });
    try {
      for (let i = 0; i < 60; i++) {
        await request(app).get("/api/presets").set("X-Forwarded-For", "10.0.0." + i).expect(200);
      }
      const blocked = await request(app).get("/api/presets").set("X-Forwarded-For", "203.0.113.99");
      expect(blocked.status).toBe(429);
    } finally {
      await cleanup();
    }
  });

  it("with TRUST_PROXY=1 the first hop from the trusted proxy is used", async () => {
    const { app, cleanup } = await createTestApp({ rateLimitMax: 2, trustProxy: 1 });
    try {
      await request(app).get("/api/presets").set("X-Forwarded-For", "198.51.100.1").expect(200);
      await request(app).get("/api/presets").set("X-Forwarded-For", "198.51.100.1").expect(200);
      await request(app).get("/api/presets").set("X-Forwarded-For", "198.51.100.1").expect(429);
      await request(app).get("/api/presets").set("X-Forwarded-For", "198.51.100.2").expect(200);
    } finally {
      await cleanup();
    }
  });
});

describe("Content-Type always matches magic bytes", () => {
  it("original (PNG), processed/export (JPEG) and print sheet (PNG)", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const up = await request(app).post("/api/upload").attach("photo", await makeTestPortrait(), "x.jpg").expect(200);
      expect(up.body.previewUrl).toMatch(/^\/api\/media\//);
      const urls: string[] = [up.body.previewUrl];
      const pr = await request(app).post("/api/process").send({ sessionId: up.body.sessionId, presetId: "gplx", outfit: "original", bg: "#FFFFFF", studioLight: true, autoFix: true }).expect(200);
      urls.push(pr.body.afterUrl, pr.body.beforeUrl);
      const ex = await request(app).post("/api/export").send({ sessionId: up.body.sessionId }).expect(200);
      urls.push(ex.body.url);
      const mime: Record<string, string> = { png: "image/png", jpeg: "image/jpeg" };
      const kinds: string[] = [];
      for (const u of urls) {
        const r = await request(app).get(u).buffer(true).expect(200);
        const kind = detectImageKind(r.body as Buffer)!;
        kinds.push(kind);
        expect(r.headers["content-type"]).toBe(mime[kind]);
        expect(r.headers["x-content-type-options"]).toBe("nosniff");
      }
      expect(kinds[0]).toBe("png");
      expect(kinds[3]).toBe("jpeg");
    } finally {
      await cleanup();
    }
  });
});

describe("Turnstile config + compression", () => {
  it("/api/config exposes the public site key only", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const r = await request(app).get("/api/config").expect(200);
      expect(r.body).toHaveProperty("turnstileSiteKey");
      expect(JSON.stringify(r.body)).not.toMatch(/secret/i);
    } finally {
      await cleanup();
    }
  });

  it("gzip is enabled for JSON responses", async () => {
    const { app, cleanup } = await createTestApp();
    try {
      const r = await request(app).get("/api/presets").set("Accept-Encoding", "gzip");
      expect(r.headers["content-encoding"]).toBe("gzip");
    } finally {
      await cleanup();
    }
  });
});
