import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Db, Collection } from "mongodb";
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

/** Strip Mongo _id so the returned object matches the PrintOrder interface exactly. */
function clean<T extends object>(doc: T): T {
  const { _id, ...rest } = doc as T & { _id?: unknown };
  void _id;
  return rest as T;
}

export class OrderStore {
  private orders: PrintOrder[] = [];
  private byIdempotency = new Map<string, string>();
  private col: Collection<PrintOrder> | null = null;

  constructor(private dataDir: string, db: Db | null = null) {
    if (db) this.col = db.collection<PrintOrder>("print_orders");
  }

  async ensureReady(): Promise<void> {
    if (this.col) {
      try {
        await this.col.createIndex({ idempotencyKey: 1 }, { unique: true });
        await this.col.createIndex({ id: 1 }, { unique: true });
        return;
      } catch (e) {
        console.warn("[orders] MongoDB lỗi — chuyển sang lưu file JSON:", (e as Error).message);
        this.col = null;
      }
    }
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

  async findByIdempotency(key: string): Promise<PrintOrder | null> {
    if (this.col) {
      const doc = await this.col.findOne({ idempotencyKey: key });
      return doc ? clean(doc) : null;
    }
    const id = this.byIdempotency.get(key);
    if (!id) return null;
    return this.orders.find((o) => o.id === id) ?? null;
  }

  async create(
    input: PrintOrderInput,
    printSheetFileKey: string,
    now: Date = new Date()
  ): Promise<{ order: PrintOrder; duplicate: boolean }> {
    const existing = await this.findByIdempotency(input.idempotencyKey);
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
    if (this.col) {
      try {
        await this.col.insertOne({ ...order });
      } catch (e) {
        if ((e as { code?: number }).code === 11000) {
          const dup = await this.findByIdempotency(input.idempotencyKey);
          if (dup) return { order: dup, duplicate: true };
        }
        throw e;
      }
      return { order, duplicate: false };
    }
    this.orders.push(order);
    this.byIdempotency.set(order.idempotencyKey, order.id);
    await this.persist();
    return { order, duplicate: false };
  }

  async list(limit = 100): Promise<PrintOrder[]> {
    if (this.col) {
      const docs = await this.col.find({}).sort({ createdAtMs: -1 }).limit(limit).toArray();
      return docs.map(clean);
    }
    return this.orders.slice(-limit).reverse();
  }

  async get(id: string): Promise<PrintOrder | null> {
    if (this.col) {
      const doc = await this.col.findOne({ id });
      return doc ? clean(doc) : null;
    }
    return this.orders.find((o) => o.id === id) ?? null;
  }

  reset(): void {
    this.orders = [];
    this.byIdempotency.clear();
  }
}
