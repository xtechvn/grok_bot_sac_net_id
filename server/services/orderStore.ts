import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { toVietnamISO } from "./vietnamTime.js";

export type DeliveryMode = "ship_30min" | "pickup_15min";
export type DeliveryArea =
  | "Ao Sen"
  | "Kiến Trúc – Bưu Chính"
  | "Văn Quán"
  | "Mộ Lao"
  | "Trung tâm Hà Đông";

export interface PrintOrderInput {
  sessionId: string;
  deliveryMode: DeliveryMode;
  area: DeliveryArea;
  address?: string;
  quantity: 1 | 2;
  recipientName: string;
  phone: string;
  presetId: string;
  idempotencyKey: string;
}

export interface PrintOrder extends PrintOrderInput {
  id: string;
  createdAt: string;
  createdAtMs: number;
  printSheetFileKey: string;
  status: "created";
}

export class OrderStore {
  private orders: PrintOrder[] = [];
  private byIdempotency = new Map<string, string>();

  constructor(private dataDir: string) {}

  async ensureReady(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(path.join(this.dataDir, "orders.json"), "utf8");
      const data = JSON.parse(raw) as { orders?: PrintOrder[] };
      this.orders = data.orders ?? [];
      this.byIdempotency.clear();
      for (const o of this.orders) {
        this.byIdempotency.set(o.idempotencyKey, o.id);
      }
    } catch {
      // fresh
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(
      path.join(this.dataDir, "orders.json"),
      JSON.stringify({ orders: this.orders.slice(-1000) }, null, 2),
      "utf8"
    );
  }

  findByIdempotency(key: string): PrintOrder | null {
    const id = this.byIdempotency.get(key);
    if (!id) return null;
    return this.orders.find((o) => o.id === id) ?? null;
  }

  async create(
    input: PrintOrderInput,
    printSheetFileKey: string,
    now: Date = new Date()
  ): Promise<{ order: PrintOrder; duplicate: boolean }> {
    const existing = this.findByIdempotency(input.idempotencyKey);
    if (existing) {
      return { order: existing, duplicate: true };
    }
    const order: PrintOrder = {
      ...input,
      id: randomUUID(),
      createdAt: toVietnamISO(now),
      createdAtMs: now.getTime(),
      printSheetFileKey,
      status: "created",
    };
    this.orders.push(order);
    this.byIdempotency.set(order.idempotencyKey, order.id);
    await this.persist();
    return { order, duplicate: false };
  }

  list(limit = 100): PrintOrder[] {
    return this.orders.slice(-limit).reverse();
  }

  get(id: string): PrintOrder | null {
    return this.orders.find((o) => o.id === id) ?? null;
  }

  reset(): void {
    this.orders = [];
    this.byIdempotency.clear();
  }
}
