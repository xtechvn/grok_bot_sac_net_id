import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import sharp from "sharp";
import { createApp, type AppDeps } from "../server/app.js";
import { SessionStore } from "../server/services/sessionStore.js";
import { KpiStore } from "../server/services/kpiStore.js";
import { OrderStore } from "../server/services/orderStore.js";
import { MemoryRateLimiter } from "../server/services/rateLimit.js";

export async function makeTestPortrait(opts?: {
  width?: number;
  height?: number;
  faceColor?: [number, number, number];
}): Promise<Buffer> {
  const w = opts?.width ?? 800;
  const h = opts?.height ?? 1000;
  const face = opts?.faceColor ?? [200, 160, 140];
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      // light gray bg
      buf[i] = 220;
      buf[i + 1] = 220;
      buf[i + 2] = 225;
    }
  }
  const cx = w / 2;
  const cy = h * 0.36;
  const rx = w * 0.2;
  const ry = h * 0.17;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1) {
        const i = (y * w + x) * 3;
        buf[i] = face[0];
        buf[i + 1] = face[1];
        buf[i + 2] = face[2];
      }
    }
  }
  // unique face pattern for lock tests + high-frequency detail (passes blur check)
  for (let y = Math.round(cy - 10); y < Math.round(cy + 10); y++) {
    for (let x = Math.round(cx - 40); x < Math.round(cx + 40); x++) {
      const i = (y * w + x) * 3;
      buf[i] = (x * 3 + y * 7) % 180;
      buf[i + 1] = (x * 5) % 160;
      buf[i + 2] = (y * 9) % 140;
    }
  }
  // Checker / edge noise so Laplacian blur score stays healthy
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 3;
      buf[i] = Math.min(255, buf[i] + ((x + y) % 2 === 0 ? 40 : 0));
      buf[i + 1] = Math.min(255, buf[i + 1] + ((x + y) % 3 === 0 ? 25 : 0));
    }
  }
  return sharp(buf, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
}

export async function createTestApp(opts?: {
  rateLimitMax?: number;
  hmacSecret?: string;
  signedUrlTtlMs?: number;
}): Promise<{
  app: ReturnType<typeof createApp>;
  deps: AppDeps;
  tmpDir: string;
  cleanup: () => Promise<void>;
}> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sac-net-test-"));
  const sessions = new SessionStore(path.join(tmpDir, "sessions"), 15 * 60 * 1000);
  const kpi = new KpiStore(path.join(tmpDir, "data"));
  const orders = new OrderStore(path.join(tmpDir, "data"));
  await sessions.ensureReady();
  await kpi.ensureReady();
  await orders.ensureReady();
  const rateLimiter = new MemoryRateLimiter(60_000, opts?.rateLimitMax ?? 1000);
  const deps: AppDeps = {
    sessions,
    kpi,
    orders,
    rateLimiter,
    hmacSecret: opts?.hmacSecret ?? "test-secret",
    signedUrlTtlMs: opts?.signedUrlTtlMs ?? 10 * 60 * 1000,
    turnstileSecret: "",
  };
  const app = createApp(deps);
  return {
    app,
    deps,
    tmpDir,
    cleanup: async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    },
  };
}
