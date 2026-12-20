import fs from "node:fs/promises";
import { config } from "./config.js";
import { createApp } from "./app.js";
import { SessionStore } from "./services/sessionStore.js";
import { KpiStore } from "./services/kpiStore.js";
import { OrderStore } from "./services/orderStore.js";
import { MemoryRateLimiter } from "./services/rateLimit.js";

async function main() {
  await fs.mkdir(config.sessionDir, { recursive: true });
  await fs.mkdir(config.dataDir, { recursive: true });

  const sessions = new SessionStore(config.sessionDir, config.sessionTtlMs);
  const kpi = new KpiStore(config.dataDir);
  const orders = new OrderStore(config.dataDir);
  await sessions.ensureReady();
  await kpi.ensureReady();
  await orders.ensureReady();

  const rateLimiter = new MemoryRateLimiter(
    config.rateLimitWindowMs,
    config.rateLimitMax
  );

  const app = createApp({ sessions, kpi, orders, rateLimiter });
  sessions.startAutoPurge(60_000);

  app.listen(config.port, () => {
    console.log(`Sắc Nét ID đang chạy tại http://127.0.0.1:${config.port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
