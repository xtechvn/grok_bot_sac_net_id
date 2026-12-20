import fs from "node:fs/promises";
import path from "node:path";

/**
 * Fulfilment store for ORDERED print sheets: data/orders/<orderId>/print-sheet.png.
 * Independent from the 15-minute customer session TTL (raw uploads are still hard-deleted),
 * kept for ORDER_PRINT_TTL_MS (default 24h) so staff can download it 15–30+ minutes later.
 */
export class OrderFileStore {
  constructor(private baseDir: string, private ttlMs: number) {}

  private safeId(orderId: string): string {
    if (!/^[a-zA-Z0-9-]{8,64}$/.test(orderId)) throw new Error("Invalid order id");
    return orderId;
  }

  filePath(orderId: string, name = "print-sheet.png"): string {
    return path.join(this.baseDir, this.safeId(orderId), path.basename(name));
  }

  async save(orderId: string, data: Buffer, nowMs = Date.now()): Promise<void> {
    const dir = path.join(this.baseDir, this.safeId(orderId));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "print-sheet.png"), data);
    await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ createdAt: nowMs, expiresAt: nowMs + this.ttlMs }), "utf8");
  }

  async read(orderId: string, nowMs = Date.now()): Promise<Buffer | null> {
    try {
      const dir = path.join(this.baseDir, this.safeId(orderId));
      const meta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8")) as { expiresAt: number };
      if (nowMs >= meta.expiresAt) return null;
      return await fs.readFile(path.join(dir, "print-sheet.png"));
    } catch {
      return null;
    }
  }

  async purgeExpired(nowMs = Date.now()): Promise<number> {
    let removed = 0;
    let entries: string[] = [];
    try {
      entries = await fs.readdir(this.baseDir);
    } catch {
      return 0;
    }
    for (const id of entries) {
      const dir = path.join(this.baseDir, id);
      let expired = true;
      try {
        const meta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8")) as { expiresAt: number };
        expired = nowMs >= meta.expiresAt;
      } catch {
        expired = true;
      }
      if (expired) {
        await fs.rm(dir, { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  startAutoPurge(intervalMs = 10 * 60_000): NodeJS.Timeout {
    const t = setInterval(() => void this.purgeExpired(), intervalMs);
    t.unref?.();
    return t;
  }
}
