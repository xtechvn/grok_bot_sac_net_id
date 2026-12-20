import { describe, expect, it } from "vitest";
import request from "supertest";
import {
  createSignedToken,
  verifySignedToken,
  buildSignedMediaPath,
} from "../server/services/signedUrl.js";
import { createTestApp, makeTestPortrait } from "./helpers.js";

describe("signed URLs", () => {
  it("rejects tampered tokens with 403", () => {
    const token = createSignedToken(
      { sessionId: "s1", fileKey: "a.jpg", exp: Date.now() + 60_000 },
      "secret"
    );
    const tampered = token.slice(0, -4) + "xxxx";
    const res = verifySignedToken(tampered, "secret");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });

  it("rejects expired tokens with 403", () => {
    const token = createSignedToken(
      { sessionId: "s1", fileKey: "a.jpg", exp: Date.now() - 1000 },
      "secret"
    );
    const res = verifySignedToken(token, "secret");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(403);
      expect(res.reason).toBe("expired");
    }
  });

  it("serves media with valid token and blocks expired/tampered via API", async () => {
    const { app, deps, cleanup } = await createTestApp({
      hmacSecret: "api-secret",
      signedUrlTtlMs: 10 * 60 * 1000,
    });
    try {
      const session = await deps.sessions.createSession();
      const portrait = await makeTestPortrait();
      await deps.sessions.writeFile(session.id, "original.jpg", portrait);

      const pathOk = buildSignedMediaPath(
        session.id,
        "original.jpg",
        "api-secret",
        10 * 60 * 1000
      );
      const ok = await request(app).get(pathOk);
      expect(ok.status).toBe(200);
      expect(ok.headers["content-type"]).toMatch(/image/);

      const expired = createSignedToken(
        {
          sessionId: session.id,
          fileKey: "original.jpg",
          exp: Date.now() - 5_000,
        },
        "api-secret"
      );
      const gone = await request(app).get(`/api/media/${expired}`);
      expect([403, 404]).toContain(gone.status);

      const bad = await request(app).get(`/api/media/${expired}tamper`);
      expect([403, 404]).toContain(bad.status);
    } finally {
      await cleanup();
    }
  });
});
