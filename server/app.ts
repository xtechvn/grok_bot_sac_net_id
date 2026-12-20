import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import compression from "compression";
import path from "node:path";
import fs from "node:fs";
import multer from "multer";
import {
  config,
  DOC_PRESETS,
  normalizeSizeVariant,
  resolvePreset,
  type DocPresetId,
  type OutfitId,
  type BgColor,
  type SizeVariant,
} from "./config.js";
import { assertValidImageBuffer, detectImageKind } from "./services/magicBytes.js";
import { OrderFileStore } from "./services/orderFiles.js";
import {
  checkPassword,
  clearAdminCookie,
  issueAdminToken,
  requireAdmin,
  setAdminCookie,
  type AdminAuthOptions,
} from "./services/adminAuth.js";
import { buildSignedMediaPath, verifySignedToken } from "./services/signedUrl.js";
import { normalizePhone } from "./services/phone.js";
import { type RateLimiter, RATE_LIMIT_MESSAGE } from "./services/rateLimit.js";
import { SessionStore } from "./services/sessionStore.js";
import { KpiStore } from "./services/kpiStore.js";
import { OrderStore, type DeliveryArea, type DeliveryMode } from "./services/orderStore.js";
import { verifyTurnstile } from "./services/turnstile.js";
import {
  assessInputQuality,
  exportDigital,
  FaceNotFoundError,
  processPortrait,
  stripExif,
} from "./services/imageProcess.js";
import { generatePrintSheet } from "./services/printSheet.js";

export interface AppDeps {
  sessions: SessionStore;
  kpi: KpiStore;
  orders: OrderStore;
  rateLimiter: RateLimiter;
  /** Reports active storage backends (shown in /api/health). */
  getStorageBackend?: () => { db: "mongodb" | "file"; rateLimit: "redis" | "memory" };
  hmacSecret?: string;
  turnstileSecret?: string;
  signedUrlTtlMs?: number;
  /** Persisted print sheets of created orders (separate retention from sessions). */
  orderFiles?: OrderFileStore;
  adminPassword?: string;
  adminToken?: string;
  /** Express "trust proxy" setting (default false → X-Forwarded-For is ignored). */
  trustProxy?: boolean | number | string;
  turnstileSiteKey?: string;
}

/** Original upload is always stored as PNG (stripExif output) — name matches magic bytes. */
export const ORIGINAL_KEY = "original.png";

const MIME: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
};

/** Content-Type from the actual magic bytes (never from the file name). */
export function contentTypeFor(buf: Buffer): string {
  const kind = detectImageKind(buf);
  return kind ? MIME[kind] : "application/octet-stream";
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes },
});

/** Client IP via Express req.ip — honours X-Forwarded-For ONLY when "trust proxy" is configured. */
function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

async function maybeHeicToJpeg(buf: Buffer, kind: string): Promise<Buffer> {
  if (kind !== "heic" && kind !== "heif") return buf;
  try {
    const convert = (await import("heic-convert")).default as (opts: {
      buffer: Buffer;
      format: "JPEG";
      quality: number;
    }) => Promise<ArrayBuffer>;
    const out = await convert({ buffer: buf, format: "JPEG", quality: 0.92 });
    return Buffer.from(out);
  } catch {
    throw new Error("Không đọc được ảnh HEIC. Hãy xuất JPG trên iPhone rồi thử lại.");
  }
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  const secret = deps.hmacSecret ?? config.hmacSecret;
  const ttl = deps.signedUrlTtlMs ?? config.signedUrlTtlMs;
  const turnstileSecret = deps.turnstileSecret ?? config.turnstileSecret;

  const orderFiles =
    deps.orderFiles ?? new OrderFileStore(path.join(config.dataDir, "orders"), config.orderPrintTtlMs);
  const adminOpts: AdminAuthOptions = {
    password: deps.adminPassword ?? config.adminPassword,
    staticToken: deps.adminToken ?? config.adminToken,
    secret: secret + ":admin",
    ttlMs: config.adminSessionTtlMs,
  };
  const turnstileSiteKey = deps.turnstileSiteKey ?? config.turnstileSiteKey;

  app.set("trust proxy", deps.trustProxy ?? config.trustProxy);
  app.disable("x-powered-by");
  app.use(compression());
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Rate limit API (skip static / health)
  app.use("/api", async (req, res, next) => {
    if (req.path === "/health") return next();
    const result = await deps.rateLimiter.check(clientIp(req));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      return res.status(429).json({ error: RATE_LIMIT_MESSAGE });
    }
    return next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      name: "Sắc Nét ID",
      storageBackend: deps.getStorageBackend?.() ?? { db: "file", rateLimit: "memory" },
    });
  });

  app.get("/api/config", (_req, res) => {
    res.json({ turnstileSiteKey: turnstileSiteKey || null, turnstileRequired: Boolean(turnstileSecret) });
  });

  app.get("/api/presets", (_req, res) => {
    res.json({ presets: Object.values(DOC_PRESETS) });
  });

  app.post("/api/kpi", async (req, res) => {
    const type = req.body?.type;
    const allowed = new Set([
      "page_view",
      "photo_selected",
      "doc_preset_changed",
      "outfit_applied",
      "bg_changed",
      "digital_export_clicked",
      "portal_reject_reported",
      "print_order_created",
    ]);
    if (!allowed.has(type)) {
      return res.status(400).json({ error: "Sự kiện không hợp lệ." });
    }
    const ev = await deps.kpi.log(type, req.body?.meta);
    return res.json({ ok: true, event: ev });
  });

  app.post("/api/upload", upload.single("photo"), async (req, res) => {
    try {
      const turnstile = await verifyTurnstile(
        req.body?.turnstileToken,
        turnstileSecret,
        clientIp(req)
      );
      if (!turnstile.ok) {
        return res.status(400).json({ error: turnstile.message });
      }

      const file = req.file;
      if (!file) {
        return res.status(400).json({ error: "Vui lòng chọn ảnh để tiếp tục." });
      }

      const check = assertValidImageBuffer(file.buffer, config.maxUploadBytes);
      if (!check.ok) {
        return res.status(400).json({ error: check.message });
      }

      let buf = await maybeHeicToJpeg(file.buffer, check.kind);
      buf = await stripExif(buf);

      const quality = await assessInputQuality(buf);
      if (!quality.ok) {
        return res.status(422).json({ error: quality.message, code: quality.code ?? "input_quality" });
      }

      const session = await deps.sessions.createSession();
      await deps.sessions.writeFile(session.id, ORIGINAL_KEY, buf);

      await deps.kpi.log("photo_selected", { sessionId: session.id });

      const previewUrl = buildSignedMediaPath(session.id, ORIGINAL_KEY, secret, ttl);

      return res.json({
        ok: true,
        sessionId: session.id,
        expiresAt: session.expiresAt,
        previewUrl,
        faceBox: quality.faceBox,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Không tải được ảnh. Vui lòng thử lại.";
      return res.status(400).json({ error: message });
    }
  });

  app.post("/api/sample", async (_req, res) => {
    try {
      const samplePath = path.join(config.root, "public", "sample-portrait.jpg");
      if (!fs.existsSync(samplePath)) {
        return res.status(404).json({ error: "Chưa có ảnh mẫu. Hãy chạy npm run generate:sample." });
      }
      const sampleBuf = await fs.promises.readFile(samplePath);
      const buf = await stripExif(sampleBuf);
      const quality = await assessInputQuality(buf);
      if (!quality.ok) {
        return res.status(500).json({ error: "Ảnh mẫu không đạt kiểm tra khuôn mặt: " + quality.message });
      }
      const session = await deps.sessions.createSession();
      await deps.sessions.writeFile(session.id, ORIGINAL_KEY, buf);
      await deps.kpi.log("photo_selected", { sessionId: session.id, sample: true });
      const previewUrl = buildSignedMediaPath(session.id, ORIGINAL_KEY, secret, ttl);
      return res.json({
        ok: true,
        sessionId: session.id,
        expiresAt: session.expiresAt,
        previewUrl,
        faceBox: quality.faceBox,
      });
    } catch {
      return res.status(500).json({ error: "Không dùng được ảnh mẫu. Vui lòng thử lại." });
    }
  });

  app.post("/api/process", async (req, res) => {
    try {
      const sessionId = String(req.body?.sessionId || "");
      const presetId = (req.body?.presetId || "gplx") as DocPresetId;
      const outfit = (req.body?.outfit || "original") as OutfitId;
      const bg = (req.body?.bg || "#FFFFFF") as BgColor;
      const studioLight = Boolean(req.body?.studioLight);
      const autoFix = Boolean(req.body?.autoFix);
      if (!DOC_PRESETS[presetId]) {
        return res.status(400).json({ error: "Loại hồ sơ không hợp lệ." });
      }
      if (!["original", "shirt_white", "vest", "ao_dai"].includes(outfit)) {
        return res.status(400).json({ error: "Trang phục không hợp lệ." });
      }
      const sizeVariant = normalizeSizeVariant(presetId, req.body?.sizeVariant);
      const original = await deps.sessions.readFile(sessionId, ORIGINAL_KEY);
      if (!original) {
        return res.status(404).json({ error: "Phiên ảnh đã hết hạn. Vui lòng tải ảnh lại." });
      }
      const preset = resolvePreset(presetId, sizeVariant);
      const effectiveBg: BgColor = !preset.allowBlueBg || bg !== "#1F6FD1" ? "#FFFFFF" : "#1F6FD1";
      const params = { presetId, sizeVariant: sizeVariant ?? null, outfit, bg: effectiveBg, studioLight: autoFix ? true : studioLight, autoFix };

      // Idempotent: identical parameters → reuse the previous result, no re-processing, no duplicate KPI.
      const prevBuf = await deps.sessions.readFile(sessionId, "process.json");
      if (prevBuf && (await deps.sessions.exists(sessionId, "processed.jpg"))) {
        const prev = JSON.parse(prevBuf.toString("utf8")) as Record<string, unknown> & { params?: unknown };
        if (JSON.stringify(prev.params) === JSON.stringify(params)) {
          return res.json({
            ok: true,
            cached: true,
            afterUrl: buildSignedMediaPath(sessionId, "processed.jpg", secret, ttl),
            beforeUrl: buildSignedMediaPath(sessionId, "before.jpg", secret, ttl),
            width: prev.width,
            height: prev.height,
            aspect: preset.aspect,
            sizeVariant: sizeVariant ?? null,
            compliance: prev.compliance,
            outfitWarning: prev.outfitWarning ?? null,
            autoFixActions: prev.autoFixActions ?? [],
          });
        }
      }

      const result = await processPortrait(original, {
        presetId,
        sizeVariant,
        bg: effectiveBg,
        outfit,
        studioLight: params.studioLight,
        autoFix,
      });

      await deps.sessions.writeFile(sessionId, "processed.jpg", result.jpeg);
      await deps.sessions.writeFile(sessionId, "before.jpg", result.beforeJpeg);
      await deps.sessions.writeFile(
        sessionId,
        "process.json",
        Buffer.from(
          JSON.stringify({
            params,
            presetId,
            sizeVariant: sizeVariant ?? null,
            outfit,
            bg: effectiveBg,
            width: result.width,
            height: result.height,
            outputFaceBox: result.outputFaceBox,
            compliance: result.compliance,
            measurements: result.measurements,
            outfitWarning: result.outfitWarning ?? null,
            autoFixActions: result.autoFixActions,
          }),
          "utf8"
        )
      );

      if (req.body?.logOutfit) await deps.kpi.log("outfit_applied", { sessionId, outfit });
      if (req.body?.logBg) await deps.kpi.log("bg_changed", { sessionId, bg: effectiveBg });
      if (req.body?.logPreset) await deps.kpi.log("doc_preset_changed", { sessionId, presetId, sizeVariant });

      return res.json({
        ok: true,
        afterUrl: buildSignedMediaPath(sessionId, "processed.jpg", secret, ttl),
        beforeUrl: buildSignedMediaPath(sessionId, "before.jpg", secret, ttl),
        width: result.width,
        height: result.height,
        aspect: preset.aspect,
        sizeVariant: sizeVariant ?? null,
        compliance: result.compliance,
        outfitWarning: result.outfitWarning ?? null,
        autoFixActions: result.autoFixActions,
      });
    } catch (err) {
      if (err instanceof FaceNotFoundError) {
        return res.status(422).json({ error: err.message, code: err.code });
      }
      console.error(err);
      return res.status(500).json({ error: "Không xử lý được ảnh. Vui lòng thử lại." });
    }
  });

  app.post("/api/export", async (req, res) => {
    try {
      const sessionId = String(req.body?.sessionId || "");
      const processed = await deps.sessions.readFile(sessionId, "processed.jpg");
      if (!processed) {
        return res.status(404).json({ error: "Chưa có ảnh xử lý. Vui lòng hoàn tất bước 2." });
      }
      let presetId: DocPresetId = "gplx";
      let sizeVariant: SizeVariant | undefined;
      const metaBuf = await deps.sessions.readFile(sessionId, "process.json");
      if (metaBuf) {
        const meta = JSON.parse(metaBuf.toString("utf8")) as { presetId?: DocPresetId; sizeVariant?: SizeVariant | null };
        if (meta.presetId) presetId = meta.presetId;
        sizeVariant = meta.sizeVariant ?? undefined;
      }
      if (req.body?.presetId && DOC_PRESETS[req.body.presetId as DocPresetId]) {
        presetId = req.body.presetId as DocPresetId;
      }
      if (req.body?.sizeVariant != null) sizeVariant = normalizeSizeVariant(presetId, req.body.sizeVariant);
      else sizeVariant = normalizeSizeVariant(presetId, sizeVariant);
      const preset = resolvePreset(presetId, sizeVariant);

      const exported = await exportDigital({ processedJpeg: processed, preset });
      await deps.sessions.writeFile(sessionId, "export.jpg", exported.buffer);
      await deps.kpi.log("digital_export_clicked", {
        sessionId,
        presetId,
        bytes: exported.buffer.length,
        filename: exported.filename,
      });

      const url = buildSignedMediaPath(sessionId, "export.jpg", secret, ttl);
      return res.json({
        ok: true,
        url,
        filename: exported.filename,
        width: exported.width,
        height: exported.height,
        bytes: exported.buffer.length,
        maxKb: preset.maxKb,
        sizeVariant: sizeVariant ?? null,
      });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Không xuất được file. Vui lòng thử lại." });
    }
  });

  app.post("/api/portal-reject", async (req, res) => {
    const portalName = String(req.body?.portalName || "").trim();
    const reason = String(req.body?.reason || "").trim();
    if (!portalName || !reason) {
      return res.status(400).json({ error: "Vui lòng nhập tên cổng và lý do bị trả ảnh." });
    }
    const report = await deps.kpi.reportReject({
      portalName,
      reason,
      sessionId: req.body?.sessionId,
    });
    return res.json({ ok: true, report });
  });

  app.post("/api/orders", async (req, res) => {
    try {
      const sessionId = String(req.body?.sessionId || "");
      const deliveryMode = req.body?.deliveryMode as DeliveryMode;
      const area = req.body?.area as DeliveryArea;
      const address = String(req.body?.address || "").trim();
      const quantity = Number(req.body?.quantity) as 1 | 2;
      const recipientName = String(req.body?.recipientName || "").trim();
      const idempotencyKey = String(req.body?.idempotencyKey || "").trim();

      if (!sessionId || !idempotencyKey) {
        return res.status(400).json({ error: "Thiếu thông tin phiên hoặc mã yêu cầu." });
      }
      if (deliveryMode !== "ship_30min" && deliveryMode !== "pickup_15min") {
        return res.status(400).json({ error: "Vui lòng chọn hình thức nhận ảnh." });
      }
      const areas: DeliveryArea[] = [
        "Ao Sen",
        "Kiến Trúc – Bưu Chính",
        "Văn Quán",
        "Mộ Lao",
        "Trung tâm Hà Đông",
      ];
      if (!areas.includes(area)) {
        return res.status(400).json({ error: "Vui lòng chọn khu vực Hà Đông." });
      }
      if (deliveryMode === "ship_30min" && address.length < 5) {
        return res.status(400).json({ error: "Vui lòng nhập địa chỉ nhận cụ thể." });
      }
      if (quantity !== 1 && quantity !== 2) {
        return res.status(400).json({ error: "Số lượng tờ in không hợp lệ." });
      }
      if (!recipientName) {
        return res.status(400).json({ error: "Vui lòng nhập tên người nhận." });
      }
      const phoneResult = normalizePhone(String(req.body?.phone || ""));
      if (!phoneResult.ok) {
        return res.status(400).json({ error: phoneResult.message });
      }

      const existing = await deps.orders.findByIdempotency(idempotencyKey);
      if (existing) {
        const sheetUrl = buildSignedMediaPath(
          existing.sessionId,
          existing.printSheetFileKey,
          secret,
          ttl
        );
        return res.status(200).json({
          ok: true,
          duplicate: true,
          order: existing,
          printSheetUrl: sheetUrl,
          zaloHint: "Liên hệ Zalo / Hotline 094 206 62 99 để xác nhận đơn in.",
        });
      }

      const processed = await deps.sessions.readFile(sessionId, "processed.jpg");
      if (!processed) {
        return res.status(404).json({ error: "Chưa có ảnh xử lý. Vui lòng hoàn tất bước 2." });
      }

      let presetId: DocPresetId = "anh_the";
      let sizeVariant: SizeVariant | undefined;
      const metaBuf = await deps.sessions.readFile(sessionId, "process.json");
      if (metaBuf) {
        const meta = JSON.parse(metaBuf.toString("utf8")) as { presetId?: DocPresetId; sizeVariant?: SizeVariant | null };
        if (meta.presetId) presetId = meta.presetId;
        sizeVariant = meta.sizeVariant ?? undefined;
      }
      if (req.body?.sizeVariant != null) sizeVariant = req.body.sizeVariant;
      sizeVariant = normalizeSizeVariant(presetId, sizeVariant);

      const sheet = await generatePrintSheet(processed, presetId, quantity, sizeVariant);
      const fileKey = "print-sheet.png";
      await deps.sessions.writeFile(sessionId, fileKey, sheet.png);

      const { order, duplicate } = await deps.orders.create(
        {
          sessionId,
          deliveryMode,
          area,
          address: deliveryMode === "ship_30min" ? address : "Số 3 Ao Sen, Hà Đông",
          quantity,
          recipientName,
          phone: phoneResult.phone,
          presetId: sizeVariant ? presetId + ":" + sizeVariant : presetId,
          idempotencyKey,
        },
        fileKey
      );

      if (!duplicate) {
        // Persist for fulfilment — survives the 15-minute session purge.
        await orderFiles.save(order.id, sheet.png);
        await deps.kpi.log("print_order_created", {
          orderId: order.id,
          sessionId,
          deliveryMode,
          quantity,
        });
      }

      const printSheetUrl = buildSignedMediaPath(sessionId, fileKey, secret, ttl);
      return res.status(duplicate ? 200 : 201).json({
        ok: true,
        duplicate,
        order,
        printSheetUrl,
        sheet: {
          widthPx: sheet.widthPx,
          heightPx: sheet.heightPx,
          photoWidthPx: sheet.photoWidthPx,
          photoHeightPx: sheet.photoHeightPx,
          dpi: sheet.dpi,
          count: sheet.count,
          cols: sheet.layout.cols,
          rows: sheet.layout.rows,
          rotated: sheet.layout.rotated,
        },
        zaloHint: "Liên hệ Zalo / Hotline 094 206 62 99 để xác nhận đơn in.",
      });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Không tạo được đơn in. Vui lòng thử lại." });
    }
  });

  app.get("/api/media/:token", async (req, res) => {
    const verified = verifySignedToken(req.params.token, secret);
    if (!verified.ok) {
      return res.status(verified.status).json({ error: "Liên kết ảnh hết hạn hoặc không hợp lệ." });
    }
    const { sessionId, fileKey } = verified.payload;
    const meta = await deps.sessions.getMeta(sessionId);
    if (!meta || Date.now() >= meta.expiresAt) {
      return res.status(404).json({ error: "Ảnh đã được xóa sau 15 phút." });
    }
    const buf = await deps.sessions.readFile(sessionId, fileKey);
    if (!buf) {
      return res.status(404).json({ error: "Không tìm thấy ảnh." });
    }
    res.setHeader("Content-Type", contentTypeFor(buf));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=60");
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${path.basename(fileKey)}"`
      );
    }
    return res.send(buf);
  });

  // ---- Admin (all /api/admin/* except login require auth) ----
  app.post("/api/admin/login", (req, res) => {
    if (!checkPassword(req.body?.password, adminOpts)) {
      return res.status(401).json({ error: "Sai mật khẩu quản trị." });
    }
    const token = issueAdminToken(adminOpts);
    setAdminCookie(res, token, adminOpts.ttlMs, req.secure);
    return res.json({ ok: true, expiresInSec: Math.floor(adminOpts.ttlMs / 1000) });
  });
  app.post("/api/admin/logout", (_req, res) => {
    clearAdminCookie(res);
    res.json({ ok: true });
  });
  app.use("/api/admin", requireAdmin(adminOpts));
  app.get("/api/admin/me", (_req, res) => res.json({ ok: true }));

  app.get("/api/admin/overview", async (_req, res) => {
    const orders = (await deps.orders.list(50)).map((o) => ({
      ...o,
      printSheetUrl: "/api/admin/orders/" + o.id + "/print-sheet",
    }));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      funnel: await deps.kpi.getFunnelCounts(),
      events: await deps.kpi.getRecentEvents(100),
      rejects: await deps.kpi.getRejects(50),
      orders,
    });
  });

  app.get("/api/admin/orders/:id/print-sheet", async (req, res) => {
    const order = await deps.orders.get(String(req.params.id));
    if (!order) return res.status(404).json({ error: "Không tìm thấy đơn." });
    const buf = await orderFiles.read(order.id);
    if (!buf) return res.status(404).json({ error: "Tờ in đã hết hạn lưu trữ." });
    res.setHeader("Content-Type", contentTypeFor(buf));
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", 'attachment; filename="to-in-' + order.id.slice(0, 8) + '-300dpi.png"');
    return res.send(buf);
  });

  // SPA: admin + app
  const clientDir = path.join(config.root, "dist", "client");
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir, { maxAge: "7d", index: false, setHeaders: (res, p) => { if (p.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));
    app.get(["/admin", "/admin/*"], (_req, res) => {
      res.sendFile(path.join(clientDir, "index.html"));
    });
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) return next();
      res.sendFile(path.join(clientDir, "index.html"));
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if ((err as { code?: string }).code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        error: "Ảnh vượt quá 10 MB. Vui lòng nén hoặc chọn ảnh nhỏ hơn.",
      });
    }
    console.error(err);
    return res.status(500).json({ error: "Lỗi máy chủ. Vui lòng thử lại." });
  });

  return app;
}
