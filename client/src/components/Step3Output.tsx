import { useMemo, useState, type CSSProperties } from "react";
import type { SessionState } from "../App";
import { api, mediaSrc } from "../lib/api";
import type { DocPresetId } from "../lib/presets";

interface Props {
  session: SessionState;
  presetId: DocPresetId;
  sizeVariant?: string;
  onBack: () => void;
  onExported: (url: string, filename: string) => void;
}

const AREAS = [
  "Ao Sen",
  "Kiến Trúc – Bưu Chính",
  "Văn Quán",
  "Mộ Lao",
  "Trung tâm Hà Đông",
] as const;

export function Step3Output({ session, presetId, sizeVariant, onBack, onExported }: Props) {
  const [exporting, setExporting] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [exportMeta, setExportMeta] = useState<{
    url: string;
    filename: string;
    bytes: number;
    width: number;
    height: number;
  } | null>(null);
  const [showReject, setShowReject] = useState(false);
  const [portalName, setPortalName] = useState("");
  const [reason, setReason] = useState("");
  const [rejectDone, setRejectDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orderDone, setOrderDone] = useState<{
    orderId: string;
    printSheetUrl: string;
    zaloHint: string;
  } | null>(null);

  const [deliveryMode, setDeliveryMode] = useState<"ship_30min" | "pickup_15min">(
    "ship_30min"
  );
  const [area, setArea] = useState<(typeof AREAS)[number]>("Ao Sen");
  const [address, setAddress] = useState("");
  const [quantity, setQuantity] = useState<1 | 2>(1);
  const [recipientName, setRecipientName] = useState("");
  const [phone, setPhone] = useState("");

  const idempotencyKey = useMemo(
    () =>
      `${session.sessionId}:${presetId}:${deliveryMode}:${quantity}:${Date.now()}`,
    // Intentional: stable per mount so double-clicks reuse same key
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session.sessionId]
  );

  async function doExport() {
    setExporting(true);
    setError(null);
    try {
      const res = await api<{
        url: string;
        filename: string;
        bytes: number;
        width: number;
        height: number;
      }>("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.sessionId, presetId, sizeVariant }),
      });
      setExportMeta(res);
      onExported(res.url, res.filename);

      // Trigger download when possible
      const a = document.createElement("a");
      a.href = `${res.url}?download=1`;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không xuất được file.");
    } finally {
      setExporting(false);
    }
  }

  async function submitReject() {
    setError(null);
    try {
      await api("/api/portal-reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          portalName,
          reason,
          sessionId: session.sessionId,
        }),
      });
      setRejectDone(true);
      setShowReject(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không gửi được báo lỗi.");
    }
  }

  async function submitOrder() {
    if (ordering) return;
    setOrdering(true);
    setError(null);
    try {
      const res = await api<{
        order: { id: string };
        printSheetUrl: string;
        zaloHint: string;
        duplicate?: boolean;
      }>("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: session.sessionId,
          deliveryMode,
          area,
          address,
          quantity,
          recipientName,
          phone,
          idempotencyKey,
          sizeVariant,
        }),
      });
      setOrderDone({
        orderId: res.order.id,
        printSheetUrl: res.printSheetUrl,
        zaloHint: res.zaloHint,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không tạo được đơn in.");
    } finally {
      setOrdering(false);
    }
  }

  const preview = exportMeta?.url || session.afterUrl || session.previewUrl;

  return (
    <section className="panel">
      <button type="button" className="btn-ghost" onClick={onBack}>
        ← Quay lại chỉnh
      </button>

      <h2 style={{ marginTop: 10 }}>Nhận ảnh</h2>
      <p className="lead">Hai đầu ra: nộp online hoặc in giấy giao Hà Đông.</p>

      <div className="final-preview">
        <img
          src={mediaSrc(preview)}
          alt="Ảnh thẻ hoàn chỉnh"
          // long-press friendly for in-app browsers
          style={{ WebkitTouchCallout: "default" } as CSSProperties}
        />
      </div>

      <div className="output-block">
        <h3>Đầu ra 1 — Tải file chuẩn nộp online (Miễn phí)</h3>
        <p className="hint">
          Đúng kích thước, dung lượng và tên tệp theo cổng bạn chọn. Không gắn
          watermark.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={exporting}
          onClick={() => void doExport()}
        >
          {exporting ? "Đang xuất…" : "Tải ảnh chuẩn nộp online"}
        </button>

        {exportMeta && (
          <p className="hint" style={{ marginTop: 8 }}>
            {exportMeta.filename} · {exportMeta.width}×{exportMeta.height} px ·{" "}
            {(exportMeta.bytes / 1024).toFixed(0)} KB
          </p>
        )}

        <p className="hint" style={{ marginTop: 10 }}>
          Nếu mở trong Zalo/Messenger không tự tải, hãy nhấn giữ trực tiếp vào
          ảnh để Lưu vào máy.
        </p>

        <button
          type="button"
          className="btn-ghost"
          style={{ marginTop: 8 }}
          onClick={() => setShowReject((v) => !v)}
        >
          Bị cổng trả ảnh? Báo lỗi ngay
        </button>

        {showReject && (
          <div className="inline-form">
            <div className="field">
              <label htmlFor="portal">Tên cổng</label>
              <input
                id="portal"
                value={portalName}
                onChange={(e) => setPortalName(e.target.value)}
                placeholder="Ví dụ: GPLX DVC, DS-160…"
              />
            </div>
            <div className="field">
              <label htmlFor="reason">Lý do bị trả</label>
              <textarea
                id="reason"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Cổng báo gì?"
              />
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void submitReject()}
            >
              Gửi báo lỗi
            </button>
          </div>
        )}
        {rejectDone && (
          <p className="hint" style={{ marginTop: 8 }}>
            Đã ghi nhận. Cảm ơn bạn đã góp ý.
          </p>
        )}
      </div>

      <div className="output-block">
        <h3>Đầu ra 2 — In ảnh giấy &amp; Giao nhanh Hà Đông</h3>

        <div className="option-grid" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={`option ${deliveryMode === "ship_30min" ? "active" : ""}`}
            onClick={() => setDeliveryMode("ship_30min")}
          >
            Ship 30 phút quanh Hà Đông
          </button>
          <button
            type="button"
            className={`option ${deliveryMode === "pickup_15min" ? "active" : ""}`}
            onClick={() => setDeliveryMode("pickup_15min")}
          >
            Lấy sau 15 phút tại Số 3 Ao Sen
          </button>
        </div>

        <div className="field">
          <label htmlFor="area">Khu vực</label>
          <select
            id="area"
            value={area}
            onChange={(e) => setArea(e.target.value as (typeof AREAS)[number])}
          >
            {AREAS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>

        {deliveryMode === "ship_30min" && (
          <div className="field">
            <label htmlFor="address">Địa chỉ nhận cụ thể</label>
            <input
              id="address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Số nhà, đường…"
              required
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="qty">Số lượng</label>
          <select
            id="qty"
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value) as 1 | 2)}
          >
            <option value={1}>1 tờ 10×15</option>
            <option value={2}>2 tờ 10×15</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="name">Tên người nhận</label>
          <input
            id="name"
            value={recipientName}
            onChange={(e) => setRecipientName(e.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="phone">Điện thoại / Zalo</label>
          <input
            id="phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="0xxxxxxxxx hoặc +84…"
            required
          />
        </div>

        <button
          type="button"
          className="btn btn-primary"
          disabled={ordering || !!orderDone}
          onClick={() => void submitOrder()}
        >
          {ordering ? "Đang gửi…" : orderDone ? "Đã tạo đơn" : "Tạo đơn in 10×15"}
        </button>

        {orderDone && (
          <div style={{ marginTop: 12 }}>
            <p className="hint">{orderDone.zaloHint}</p>
            <p className="hint">Mã đơn: {orderDone.orderId}</p>
            <a href={mediaSrc(orderDone.printSheetUrl)} target="_blank" rel="noreferrer">
              Tải tờ in 300 DPI 10×15
            </a>
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}
    </section>
  );
}
