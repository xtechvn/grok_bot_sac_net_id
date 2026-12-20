import fs from "node:fs/promises";
import path from "node:path";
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

export class KpiStore {
  private events: KpiEvent[] = [];
  private rejects: PortalRejectReport[] = [];
  private seq = 0;

  constructor(private dataDir: string) {}

  async ensureReady(): Promise<void> {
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

  async log(
    type: FunnelEvent,
    meta?: Record<string, unknown>,
    now: Date = new Date()
  ): Promise<KpiEvent> {
    this.seq += 1;
    const ev: KpiEvent = {
      id: `ev_${this.seq}`,
      type,
      at: toVietnamISO(now),
      atMs: now.getTime(),
      meta,
    };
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
    this.seq += 1;
    const report: PortalRejectReport = {
      id: `rj_${this.seq}`,
      at: toVietnamISO(now),
      atMs: now.getTime(),
      portalName: input.portalName.trim(),
      reason: input.reason.trim(),
      sessionId: input.sessionId,
    };
    this.rejects.push(report);
    await this.log("portal_reject_reported", {
      portalName: report.portalName,
      reason: report.reason,
      sessionId: report.sessionId,
    }, now);
    return report;
  }

  getFunnelCounts(): Record<FunnelEvent, number> {
    const counts: Record<FunnelEvent, number> = {
      page_view: 0,
      photo_selected: 0,
      doc_preset_changed: 0,
      outfit_applied: 0,
      bg_changed: 0,
      digital_export_clicked: 0,
      portal_reject_reported: 0,
      print_order_created: 0,
    };
    for (const e of this.events) {
      counts[e.type] = (counts[e.type] ?? 0) + 1;
    }
    return counts;
  }

  getRecentEvents(limit = 100): KpiEvent[] {
    return this.events.slice(-limit).reverse();
  }

  getRejects(limit = 100): PortalRejectReport[] {
    return this.rejects.slice(-limit).reverse();
  }

  reset(): void {
    this.events = [];
    this.rejects = [];
    this.seq = 0;
  }
}
