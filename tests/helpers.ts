import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { createApp, type AppDeps } from "../server/app.js";
import { SessionStore } from "../server/services/sessionStore.js";
import { KpiStore } from "../server/services/kpiStore.js";
import { OrderStore } from "../server/services/orderStore.js";
import { OrderFileStore } from "../server/services/orderFiles.js";
import { MemoryRateLimiter } from "../server/services/rateLimit.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = {
  woman: path.join(here, "fixtures", "portrait-woman.jpg"),
  man: path.join(here, "fixtures", "portrait-man.jpg"),
  nasa: path.join(here, "fixtures", "portrait-nasa-public-domain.jpg"),
};

export function readFixture(name: keyof typeof FIXTURES): Promise<Buffer> {
  return fs.readFile(FIXTURES[name]);
}

/** A REAL portrait (fixture). Optional width/height → centre cover-crop (face stays in frame). */
export async function makeTestPortrait(opts?: { width?: number; height?: number; fixture?: keyof typeof FIXTURES }): Promise<Buffer> {
  const buf = await readFixture(opts?.fixture ?? "man");
  if (!opts?.width && !opts?.height) return buf;
  return sharp(buf)
    .resize(opts.width ?? opts.height, opts.height ?? opts.width, { fit: "cover", position: "north" })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/** Images WITHOUT a human face — must always be rejected. */
export async function makeNoFaceImages(): Promise<Record<string, Buffer>> {
  const w = 800;
  const h = 1000;
  const mk = (fn: (x: number, y: number) => [number, number, number]) => {
    const b = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [r, g, bl] = fn(x, y);
        const i = (y * w + x) * 3;
        b[i] = r;
        b[i + 1] = g;
        b[i + 2] = bl;
      }
    return sharp(b, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 255;
  // the old fake "portrait" (skin ellipse + noise) that previously scored 5/5
  const ellipse = (x: number, y: number): [number, number, number] => {
    const nx = (x - w / 2) / (w * 0.2);
    const ny = (y - h * 0.36) / (h * 0.17);
    const n = (x + y) % 2 ? 40 : 0;
    return nx * nx + ny * ny <= 1 ? [200 + (n ? 30 : 0), 160, 140] : [220, 220, 225];
  };
  return {
    stripes: await mk((x, y) => {
      const v = ((x >> 3) + (y >> 5)) % 2 ? 230 : 25;
      const n = rnd() * 0.25;
      return [v * 0.8 + n, v * 0.8 + n, v * 0.8 + n];
    }),
    solid: await mk(() => [120, 90, 160]),
    blank: await mk(() => [255, 255, 255]),
    noise: await mk(() => [rnd(), rnd(), rnd()]),
    landscape: await mk((x, y) => (y < h * 0.45 ? [120 + y / 10, 170 + y / 12, 235] : [40 + ((x * 7 + y * 3) % 50), 120 + ((x + y) % 40), 40])),
    fakeEllipsePortrait: await mk(ellipse),
  };
}

export async function createTestApp(opts?: {
  rateLimitMax?: number;
  hmacSecret?: string;
  signedUrlTtlMs?: number;
  trustProxy?: boolean | number | string;
  adminPassword?: string;
  adminToken?: string;
  orderPrintTtlMs?: number;
  sessionTtlMs?: number;
}): Promise<{
  app: ReturnType<typeof createApp>;
  deps: AppDeps;
  tmpDir: string;
  cleanup: () => Promise<void>;
}> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sac-net-test-"));
  const sessions = new SessionStore(path.join(tmpDir, "sessions"), opts?.sessionTtlMs ?? 15 * 60 * 1000);
  const kpi = new KpiStore(path.join(tmpDir, "data"));
  const orders = new OrderStore(path.join(tmpDir, "data"));
  const orderFiles = new OrderFileStore(path.join(tmpDir, "data", "orders"), opts?.orderPrintTtlMs ?? 24 * 60 * 60 * 1000);
  await sessions.ensureReady();
  await kpi.ensureReady();
  await orders.ensureReady();
  const rateLimiter = new MemoryRateLimiter(60_000, opts?.rateLimitMax ?? 1000);
  const deps: AppDeps = {
    sessions,
    kpi,
    orders,
    orderFiles,
    rateLimiter,
    hmacSecret: opts?.hmacSecret ?? "test-secret",
    signedUrlTtlMs: opts?.signedUrlTtlMs ?? 10 * 60 * 1000,
    turnstileSecret: "",
    trustProxy: opts?.trustProxy ?? false,
    adminPassword: opts?.adminPassword ?? "test-admin-pass",
    adminToken: opts?.adminToken ?? "",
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
