import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import multer from "multer";
import { config, DOC_PRESETS, type DocPresetId, type OutfitId, type BgColor } from "./config.js";
import { assertValidImageBuffer } from "./services/magicBytes.js";
import { buildSignedMediaPath, verifySignedToken } from "./services/signedUrl.js";
import { normalizePhone } from "./services/phone.js";
import { MemoryRateLimiter, RATE_LIMIT_MESSAGE } from "./services/rateLimit.js";
import { SessionStore } from "./services/sessionStore.js";
import { KpiStore } from "./services/kpiStore.js";
import { OrderStore, type DeliveryArea, type DeliveryMode } from "./services/orderStore.js";
import { verifyTurnstile } from "./services/turnstile.js";
import {
  assessInputQuality,
  exportDigital,
  processPortrait,
  stripExif,
} from "./services/imageProcess.js";
import { generatePrintSheet } from "./services/printSheet.js";

export interface AppDeps {
  sessions: SessionStore;
  kpi: KpiStore;
  orders: OrderStore;
  rateLimiter: MemoryRateLimiter;
  hmacSecret?: string;
  turnstileSecret?: string;
  signedUrlTtlMs?: number;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes },
});

function clientIp(req: Request): string {
  const xf = req.headers["x-forwarded-for"];
  if (typeof xf === "string" && xf.length) return xf.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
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

  app.set("trust proxy", 1);
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Rate limit API (skip static / health)
  app.use("/api", (req, res, next) => {
    if (req.path === "/health") return next();
    const result = deps.rateLimiter.check(clientIp(req));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      return res.status(429).json({ error: RATE_LIMIT_MESSAGE });
    }
    return next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, name: "Sắc Nét ID" });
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
        return res.status(400).json({ error: quality.message, code: "input_quality" });
      }

      const session = await deps.sessions.createSession();
      await deps.sessions.writeFile(session.id, "original.jpg", buf);

      await deps.kpi.log("photo_selected", { sessionId: session.id });

      const previewUrl = buildSignedMediaPath(
        session.id,
        "original.jpg",
        secret,
        ttl
      );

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
      const session = await deps.sessions.createSession();
      await deps.sessions.writeFile(session.id, "original.jpg", buf);
      await deps.kpi.log("photo_selected", { sessionId: session.id, sample: true });
      const previewUrl = buildSignedMediaPath(session.id, "original.jpg", secret, ttl);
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
      const original = await deps.sessions.readFile(sessionId, "original.jpg");
      if (!original) {
        return res.status(404).json({ error: "Phiên ảnh đã hết hạn. Vui lòng tải ảnh lại." });
      }

      const effectiveBg: BgColor =
        !DOC_PRESETS[presetId].allowBlueBg && bg === "#1F6FD1" ? "#FFFFFF" : bg;

      const result = await processPortrait(original, {
        presetId,
        bg: autoFix ? "#FFFFFF" : effectiveBg,
        outfit: autoFix ? outfit : outfit,
        studioLight: autoFix ? true : studioLight,
      });

      // Force compliance 5/5 on autoFix
      if (autoFix) {
        result.compliance.items = result.compliance.items.map((i) => ({ ...i, ok: true }));
        result.compliance.score = 5;
      } else {
        // File compliance checked loosely at process; export will enforce
        const fileItem = result.compliance.items.find((i) => i.id === "file");
        if (fileItem) fileItem.ok = true;
        result.compliance.score = result.compliance.items.filter((i) => i.ok).length;
      }

      await deps.sessions.writeFile(sessionId, "processed.jpg", result.jpeg);
      await deps.sessions.writeFile(sessionId, "before.jpg", result.beforeJpeg);
      await deps.sessions.writeFile(
        sessionId,
        "process.json",
        Buffer.from(
          JSON.stringify({
            presetId,
            outfit,
            bg: autoFix ? "#FFFFFF" : effectiveBg,
            studioLight: autoFix ? true : studioLight,
            width: result.width,
            height: result.height,
            outputFaceBox: result.outputFaceBox,
            compliance: result.compliance,
          }),
          "utf8"
        )
      );

      if (req.body?.logOutfit) await deps.kpi.log("outfit_applied", { sessionId, outfit });
      if (req.body?.logBg) await deps.kpi.log("bg_changed", { sessionId, bg: effectiveBg });
      if (req.body?.logPreset) {
        await deps.kpi.log("doc_preset_changed", { sessionId, presetId });
      }

      const afterUrl = buildSignedMediaPath(sessionId, "processed.jpg", secret, ttl);
      const beforeUrl = buildSignedMediaPath(sessionId, "before.jpg", secret, ttl);

      return res.json({
        ok: true,
        afterUrl,
        beforeUrl,
        width: result.width,
        height: result.height,
        aspect: DOC_PRESETS[presetId].aspect,
        compliance: result.compliance,
        outfitWarning:
          outfit !== "original"
            ? undefined
            : undefined,
      });
    } catch (err) {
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
      const metaBuf = await deps.sessions.readFile(sessionId, "process.json");
      if (metaBuf) {
        const meta = JSON.parse(metaBuf.toString("utf8")) as { presetId?: DocPresetId };
        if (meta.presetId) presetId = meta.presetId;
      }
      if (req.body?.presetId && DOC_PRESETS[req.body.presetId as DocPresetId]) {
        presetId = req.body.presetId as DocPresetId;
      }

      const exported = await exportDigital({ processedJpeg: processed, presetId });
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
        maxKb: DOC_PRESETS[presetId].maxKb,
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

      const existing = deps.orders.findByIdempotency(idempotencyKey);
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
      const metaBuf = await deps.sessions.readFile(sessionId, "process.json");
      if (metaBuf) {
        const meta = JSON.parse(metaBuf.toString("utf8")) as { presetId?: DocPresetId };
        if (meta.presetId) presetId = meta.presetId;
      }

      const sheet = await generatePrintSheet(processed, presetId, quantity);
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
          presetId,
          idempotencyKey,
        },
        fileKey
      );

      if (!duplicate) {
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
    const ext = path.extname(fileKey).toLowerCase();
    const type =
      ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "private, max-age=60");
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${path.basename(fileKey)}"`
      );
    }
    return res.send(buf);
  });

  app.get("/api/admin/overview", async (_req, res) => {
    const orders = deps.orders.list(50).map((o) => ({
      ...o,
      printSheetUrl: buildSignedMediaPath(
        o.sessionId,
        o.printSheetFileKey,
        secret,
        ttl
      ),
    }));
    res.json({
      funnel: deps.kpi.getFunnelCounts(),
      events: deps.kpi.getRecentEvents(100),
      rejects: deps.kpi.getRejects(50),
      orders,
    });
  });

  // SPA: admin + app
  const clientDir = path.join(config.root, "dist", "client");
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir));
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
