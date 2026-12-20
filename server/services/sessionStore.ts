import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface SessionMeta {
  id: string;
  createdAt: number;
  expiresAt: number;
  originalName?: string;
}

export class SessionStore {
  constructor(
    private baseDir: string,
    private ttlMs: number
  ) {}

  async ensureReady(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  sessionPath(sessionId: string): string {
    return path.join(this.baseDir, sessionId);
  }

  filePath(sessionId: string, fileKey: string): string {
    // Prevent path traversal
    const safe = path.basename(fileKey);
    return path.join(this.sessionPath(sessionId), safe);
  }

  async createSession(nowMs: number = Date.now()): Promise<SessionMeta> {
    await this.ensureReady();
    const id = randomUUID();
    const meta: SessionMeta = {
      id,
      createdAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
    };
    const dir = this.sessionPath(id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(meta), "utf8");
    return meta;
  }

  async getMeta(sessionId: string): Promise<SessionMeta | null> {
    try {
      const raw = await fs.readFile(
        path.join(this.sessionPath(sessionId), "meta.json"),
        "utf8"
      );
      return JSON.parse(raw) as SessionMeta;
    } catch {
      return null;
    }
  }

  async writeFile(
    sessionId: string,
    fileKey: string,
    data: Buffer
  ): Promise<string> {
    const fp = this.filePath(sessionId, fileKey);
    await fs.mkdir(path.dirname(fp), { recursive: true });
    await fs.writeFile(fp, data);
    return fp;
  }

  async readFile(sessionId: string, fileKey: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.filePath(sessionId, fileKey));
    } catch {
      return null;
    }
  }

  async exists(sessionId: string, fileKey: string): Promise<boolean> {
    try {
      await fs.access(this.filePath(sessionId, fileKey));
      return true;
    } catch {
      return false;
    }
  }

  /** Hard-delete sessions past TTL. */
  async purgeExpired(nowMs: number = Date.now()): Promise<number> {
    await this.ensureReady();
    let removed = 0;
    let entries: string[];
    try {
      entries = await fs.readdir(this.baseDir);
    } catch {
      return 0;
    }
    for (const id of entries) {
      const meta = await this.getMeta(id);
      const shouldDelete =
        !meta || nowMs >= meta.expiresAt || nowMs - (meta?.createdAt ?? 0) > this.ttlMs;
      if (shouldDelete) {
        await fs.rm(this.sessionPath(id), { recursive: true, force: true });
        removed += 1;
      }
    }
    return removed;
  }

  startAutoPurge(intervalMs: number = 60_000): NodeJS.Timeout {
    return setInterval(() => {
      void this.purgeExpired();
    }, intervalMs);
  }
}
