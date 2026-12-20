import fs from "node:fs/promises";
import path from "node:path";
import type { Db, Collection } from "mongodb";
import { toVietnamISO } from "./vietnamTime.js";

export type FunnelEvent =
  | "page_view"
  | "photo_selected"
  | "doc_preset_changed"
  | "outfit_applied"
  | "bg_changed"
  | "digital_export_clicked"
  | "portal_reject_reported"
  | "print_order_created";

export interface KpiEvent {
  id: string;
  type: FunnelEvent;
  at: string; // Vietnam ISO +07:00
  atMs: number;
  meta?: Record<string, unknown>;
}

export interface PortalRejectReport {
  id: string;
  at: string;
  atMs: number;
  portalName: string;
  reason: string;
  sessionId?: string;
}

const FUNNEL_TYPES: FunnelEvent[] = [
  "page_view",
  "photo_selected",
  "doc_preset_changed",
  "outfit_applied",
  "bg_changed",
  "digital_export_clicked",
  "portal_reject_reported",
  "print_order_created",
];

function clean<T extends object>(doc: T): T {
  const { _id, ...rest } = doc as T & { _id?: unknown };
  void _id;
  return rest as T;
}

export class KpiStore {
  private events: KpiEvent[] = [];
  private rejects: PortalRejectReport[] = [];
  private seq = 0;
  private evCol: Collection<KpiEvent> | null = null;
  private rjCol: Collection<PortalRejectReport> | null = null;
  private counters: Collection<{ _id: string; value: number }> | null = null;

  constructor(private dataDir: string, db: Db | null = null) {
    if (db) {
      this.evCol = db.collection<KpiEvent>("kpi_events");
      this.rjCol = db.collection<PortalRejectReport>("portal_reject_reports");
      this.counters = db.collection<{ _id: string; value: number }>("kpi_counters");
    }
  }

  async ensureReady(): Promise<void> {
    if (this.evCol) {
      try {
        await this.evCol.createIndex({ atMs: -1 });
        await this.evCol.createIndex({ type: 1 });
        await this.rjCol!.createIndex({ atMs: -1 });
        return;
      } catch (e) {
        console.warn("[kpi] MongoDB lỗi — chuyển sang lưu file JSON:", (e as Error).message);
        this.evCol = this.rjCol = null;
        this.counters = null;
      }
    }
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(path.join(this.dataDir, "kpi.json"), "utf8");
      const data = JSON.parse(raw) as {
        events?: KpiEvent[];
        rejects?: PortalRejectReport[];
        seq?: number;
      };
      this.events = data.events ?? [];
      this.rejects = data.rejects ?? [];
      this.seq = data.seq ?? this.events.length;
    } catch {
      // fresh
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(
      path.join(this.dataDir, "kpi.json"),
      JSON.stringify(
        { events: this.events.slice(-2000), rejects: this.rejects.slice(-500), seq: this.seq },
        null,
        2
      ),
      "utf8"
    );
  }

  private async nextSeq(): Promise<number> {
    if (this.counters) {
      const doc = await this.counters.findOneAndUpdate(
        { _id: "seq" },
        { $inc: { value: 1 } },
        { upsert: true, returnDocument: "after" }
      );
      const value = (doc as { value?: number } | null)?.value;
      if (typeof value === "number") return value;
    }
    this.seq += 1;
    return this.seq;
  }

  async log(
    type: FunnelEvent,
    meta?: Record<string, unknown>,
    now: Date = new Date()
  ): Promise<KpiEvent> {
    const seq = await this.nextSeq();
    const ev: KpiEvent = {
      id: `ev_${seq}`,
      type,
      at: toVietnamISO(now),
      atMs: now.getTime(),
      meta,
    };
    if (this.evCol) {
      await this.evCol.insertOne({ ...ev });
      return ev;
    }
    this.events.push(ev);
    await this.persist();
    return ev;
  }

  async reportReject(input: {
    portalName: string;
    reason: string;
    sessionId?: string;
    now?: Date;
  }): Promise<PortalRejectReport> {
    const now = input.now ?? new Date();
    const seq = await this.nextSeq();
    const report: PortalRejectReport = {
      id: `rj_${seq}`,
      at: toVietnamISO(now),
      atMs: now.getTime(),
      portalName: input.portalName.trim(),
      reason: input.reason.trim(),
      sessionId: input.sessionId,
    };
    if (this.rjCol) {
      const doc: PortalRejectReport = { ...report };
      if (doc.sessionId === undefined) delete doc.sessionId;
      await this.rjCol.insertOne(doc);
    } else {
      this.rejects.push(report);
    }
    await this.log("portal_reject_reported", {
      portalName: report.portalName,
      reason: report.reason,
      sessionId: report.sessionId,
    }, now);
    return report;
  }

  async getFunnelCounts(): Promise<Record<FunnelEvent, number>> {
    const counts = Object.fromEntries(FUNNEL_TYPES.map((t) => [t, 0])) as Record<FunnelEvent, number>;
    if (this.evCol) {
      const rows = await this.evCol.aggregate<{ _id: FunnelEvent; n: number }>([
        { $group: { _id: "$type", n: { $sum: 1 } } },
      ]).toArray();
      for (const r of rows) counts[r._id] = (counts[r._id] ?? 0) + r.n;
      return counts;
    }
    for (const e of this.events) {
      counts[e.type] = (counts[e.type] ?? 0) + 1;
    }
    return counts;
  }

  async getRecentEvents(limit = 100): Promise<KpiEvent[]> {
    if (this.evCol) {
      const docs = await this.evCol.find({}).sort({ atMs: -1, id: -1 }).limit(limit).toArray();
      return docs.map(clean);
    }
    return this.events.slice(-limit).reverse();
  }

  async getRejects(limit = 100): Promise<PortalRejectReport[]> {
    if (this.rjCol) {
      const docs = await this.rjCol.find({}).sort({ atMs: -1 }).limit(limit).toArray();
      return docs.map(clean);
    }
    return this.rejects.slice(-limit).reverse();
  }

  reset(): void {
    this.events = [];
    this.rejects = [];
    this.seq = 0;
  }
}
