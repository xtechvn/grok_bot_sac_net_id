import { describe, expect, it } from "vitest";
import request from "supertest";
import { MemoryRateLimiter, RATE_LIMIT_MESSAGE } from "../server/services/rateLimit.js";
import { toVietnamISO, vietnamOffsetHours } from "../server/services/vietnamTime.js";
import { createTestApp } from "./helpers.js";

describe("rate limiting & KPI Vietnam time", () => {
  it("returns 429 with Vietnamese message when over limit", async () => {
    const limiter = new MemoryRateLimiter(60_000, 2);
    const now = Date.now();
    expect(limiter.check("ip", now).allowed).toBe(true);
    expect(limiter.check("ip", now).allowed).toBe(true);
    const blocked = limiter.check("ip", now);
    expect(blocked.allowed).toBe(false);

    const { app, cleanup } = await createTestApp({ rateLimitMax: 2 });
    try {
      await request(app).get("/api/presets").expect(200);
      await request(app).get("/api/presets").expect(200);
      const res = await request(app).get("/api/presets");
      expect(res.status).toBe(429);
      expect(res.body.error).toBe(RATE_LIMIT_MESSAGE);
    } finally {
      await cleanup();
    }
  });

  it("logs KPI with Asia/Ho_Chi_Minh (+07:00) and portal rejects", async () => {
    expect(vietnamOffsetHours()).toBe(7);
    const sample = toVietnamISO(new Date("2024-01-15T10:00:00.000Z"));
    expect(sample.endsWith("+07:00")).toBe(true);
    // 10:00 UTC → 17:00 +07
    expect(sample.startsWith("2024-01-15T17:00:00")).toBe(true);

    const { app, deps, cleanup } = await createTestApp({ adminToken: "kpi-admin-token" });
    try {
      const ev = await request(app)
        .post("/api/kpi")
        .send({ type: "page_view" })
        .expect(200);
      expect(ev.body.event.at.endsWith("+07:00")).toBe(true);

      const reject = await request(app)
        .post("/api/portal-reject")
        .send({
          portalName: "GPLX DVC",
          reason: "Nền không đạt",
          sessionId: "s-test",
        })
        .expect(200);
      expect(reject.body.report.portalName).toBe("GPLX DVC");
      expect(reject.body.report.at.endsWith("+07:00")).toBe(true);

      const overview = await request(app).get("/api/admin/overview").set("Authorization", "Bearer kpi-admin-token").expect(200);
      expect(overview.body.funnel.page_view).toBeGreaterThanOrEqual(1);
      expect(overview.body.funnel.portal_reject_reported).toBeGreaterThanOrEqual(1);
      expect(overview.body.rejects[0].reason).toBe("Nền không đạt");
      expect((await deps.kpi.getFunnelCounts()).portal_reject_reported).toBeGreaterThanOrEqual(1);
    } finally {
      await cleanup();
    }
  });
});
