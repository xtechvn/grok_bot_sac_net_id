import "dotenv/config";
import fs from "node:fs/promises";
import { config } from "./config.js";
import { createApp } from "./app.js";
import { SessionStore } from "./services/sessionStore.js";
import { KpiStore } from "./services/kpiStore.js";
import { OrderStore } from "./services/orderStore.js";
import { MemoryRateLimiter } from "./services/rateLimit.js";
import { OrderFileStore } from "./services/orderFiles.js";
import { warmUpModels } from "./services/vision.js";
import { connectMongo, closeMongo, dbBackend } from "./services/db.js";
import { RedisRateLimiter } from "./services/rateLimit.js";
import path from "node:path";

async function main() {
  await fs.mkdir(config.sessionDir, { recursive: true });
  await fs.mkdir(config.dataDir, { recursive: true });

  const db = await connectMongo();

  const sessions = new SessionStore(config.sessionDir, config.sessionTtlMs);
  const kpi = new KpiStore(config.dataDir, db);
  const orders = new OrderStore(config.dataDir, db);
  await sessions.ensureReady();
  await kpi.ensureReady();
  await orders.ensureReady();

  const memoryLimiter = new MemoryRateLimiter(
    config.rateLimitWindowMs,
    config.rateLimitMax
  );
  const rateLimiter = config.redisHost
    ? new RedisRateLimiter(config.rateLimitWindowMs, config.rateLimitMax, memoryLimiter, {
        host: config.redisHost,
        port: config.redisPort,
        password: config.redisPassword || undefined,
        prefix: config.redisPrefix,
      })
    : memoryLimiter;

  const orderFiles = new OrderFileStore(path.join(config.dataDir, "orders"), config.orderPrintTtlMs);
  const app = createApp({
    sessions,
    kpi,
    orders,
    rateLimiter,
    orderFiles,
    getStorageBackend: () => ({ db: dbBackend(), rateLimit: rateLimiter.backend() }),
  });
  sessions.startAutoPurge(60_000);
  orderFiles.startAutoPurge();
  if (!process.env.ADMIN_PASSWORD) {
    console.warn("[admin] ADMIN_PASSWORD chưa đặt — đang dùng mật khẩu dev mặc định (xem README). Hãy đặt ADMIN_PASSWORD khi chạy production.");
  }
  const t0 = Date.now();
  warmUpModels()
    .then(() => console.log("[models] YuNet + MODNet sẵn sàng (" + (Date.now() - t0) + " ms)"))
    .catch((e) => console.error("[models] Không tải được model:", e));

  const server = app.listen(config.port, () => {
    console.log(`Sắc Nét ID đang chạy tại http://127.0.0.1:${config.port}`);
    console.log(`[storage] db=${dbBackend()} rateLimit=${rateLimiter.backend()}`);
  });
  const shutdown = () => {
    server.close();
    void Promise.allSettled([closeMongo(), rateLimiter.close()]).finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
