import { useState } from "react";
import type { SessionState } from "../App";
import {
  ASPECT_CSS,
  OUTFITS,
  PRESETS,
  SIZE_VARIANTS,
  type BgColor,
  type DocPresetId,
  type OutfitId,
  type SizeVariant,
} from "../lib/presets";
import { mediaSrc } from "../lib/api";

interface Props {
  session: SessionState;
  busy: boolean;
  error: string | null;
  presetId: DocPresetId;
  sizeVariant: SizeVariant;
  onSize: (size: SizeVariant) => void | Promise<void>;
  outfit: OutfitId;
  bg: BgColor;
  studioLight: boolean;
  onPreset: (id: DocPresetId) => void | Promise<void>;
  onOutfit: (id: OutfitId) => void | Promise<void>;
  onBg: (bg: BgColor) => void | Promise<void>;
  onStudioLight: (on: boolean) => void | Promise<void>;
  onAutoFix: () => void | Promise<void>;
  onContinue: () => void;
}

type Tab = "outfit" | "bg" | "light";

export function Step2Normalize({
  session,
  busy,
  error,
  presetId,
  sizeVariant,
  onSize,
  outfit,
  bg,
  studioLight,
  onPreset,
  onOutfit,
  onBg,
  onStudioLight,
  onAutoFix,
  onContinue,
}: Props) {
  const [tab, setTab] = useState<Tab>("outfit");
  const [holding, setHolding] = useState(false);
  const [showBefore, setShowBefore] = useState(false);
  const preset = PRESETS.find((p) => p.id === presetId)!;
  const aspect = ASPECT_CSS[preset.sizeVariants ? SIZE_VARIANTS[sizeVariant].aspect : preset.aspect];
  const score = session.complianceScore;
  const after = session.afterUrl || session.previewUrl;
  const before = session.beforeUrl || session.previewUrl;
  const displayBefore = holding || showBefore;

  return (
    <section className="panel">
      <div className="sticky-preview">
        <div
          className={`preview-frame ${displayBefore ? "holding" : ""}`}
          style={{ ["--aspect" as string]: aspect }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            setHolding(true);
          }}
          onPointerUp={() => setHolding(false)}
          onPointerLeave={() => setHolding(false)}
          onPointerCancel={() => setHolding(false)}
        >
          <img src={mediaSrc(after)} alt="Ảnh sau chuẩn hóa" draggable={false} />
          <img
            className="before-layer"
            src={mediaSrc(before)}
            alt="Ảnh trước"
            draggable={false}
          />
        </div>
        <div className="preview-meta">
          <span className={`badge ${score >= 5 ? "" : "warn"}`}>
            Đạt chuẩn {score}/5
          </span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowBefore((v) => !v)}
          >
            {showBefore ? "Xem SAU" : "Giữ để so TRƯỚC/SAU"}
          </button>
        </div>
      </div>

      <h2>Chuẩn hóa hồ sơ</h2>
      <p className="lead">Chọn cổng nộp, trang phục và phông nền phù hợp.</p>

      <div className="preset-row">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`preset-card ${presetId === p.id ? "active" : ""}`}
            onClick={() => void onPreset(p.id)}
            disabled={busy}
          >
            <strong>{p.name}</strong>
            <span>{p.sizeLabel}</span>
            <span>{p.notes}</span>
          </button>
        ))}
      </div>

      {preset.sizeVariants && (
        <div className="option-grid size-toggle" role="radiogroup" aria-label="Cỡ ảnh thẻ">
          {preset.sizeVariants.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={sizeVariant === s}
              className={"option " + (sizeVariant === s ? "active" : "")}
              disabled={busy}
              onClick={() => void onSize(s)}
            >
              {SIZE_VARIANTS[s].label} · {SIZE_VARIANTS[s].perSheet} ảnh/tờ
            </button>
          ))}
        </div>
      )}

      <div className="tabs" role="tablist">
        {(
          [
            ["outfit", "Trang phục"],
            ["bg", "Phông nền"],
            ["light", "Ánh sáng"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className={`tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "outfit" && (
        <>
          <div className="option-grid">
            {OUTFITS.map((o) => (
              <button
                key={o.id}
                type="button"
                className={`option ${outfit === o.id ? "active" : ""}`}
                disabled={busy}
                onClick={() => void onOutfit(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
          {outfit !== "original" && session.outfitWarning && (
            <div className="warn-banner" role="status">{session.outfitWarning}</div>
          )}
        </>
      )}

      {tab === "bg" && (
        <div className="option-grid">
          <button
            type="button"
            className={`option ${bg === "#FFFFFF" ? "active" : ""}`}
            disabled={busy}
            onClick={() => void onBg("#FFFFFF")}
          >
            Trắng chuẩn DVC (#FFFFFF)
          </button>
          <button
            type="button"
            className={`option ${bg === "#1F6FD1" ? "active" : ""}`}
            disabled={busy || !preset.allowBlueBg}
            onClick={() => void onBg("#1F6FD1")}
          >
            Xanh dương chuẩn (#1F6FD1)
          </button>
        </div>
      )}

      {tab === "light" && (
        <button
          type="button"
          className={`option ${studioLight ? "active" : ""}`}
          style={{ width: "100%" }}
          disabled={busy}
          onClick={() => void onStudioLight(!studioLight)}
        >
          Cân sáng đèn Studio (khử bóng đổ) — {studioLight ? "Bật" : "Tắt"}
        </button>
      )}

      <ul className="checklist">
        {(session.complianceItems.length
          ? session.complianceItems
          : [
              { id: "face", label: "Mặt nhìn thẳng", ok: false },
              { id: "light", label: "Đủ sáng đều", ok: false },
              { id: "ratio", label: "Tỷ lệ đầu/khung chuẩn", ok: false },
              { id: "bg", label: "Đúng màu nền quy định", ok: false },
              { id: "file", label: "Dung lượng & tên tệp đạt chuẩn", ok: false },
            ]
        ).map((item) => (
          <li key={item.id}>
            <span className={`dot ${item.ok ? "ok" : ""}`} />
            <span>
              {item.label}
              {"detail" in item && item.detail && <small className="item-detail">{item.detail}</small>}
              {"hint" in item && !item.ok && item.hint && <small className="item-hint">{item.hint}</small>}
            </span>
          </li>
        ))}
      </ul>

      <button
        type="button"
        className="btn btn-secondary"
        disabled={busy}
        onClick={() => void onAutoFix()}
      >
        Tự sửa nhanh (chỉnh thẳng, cắt chuẩn, nền, ánh sáng)
      </button>
      {session.autoFixActions && session.autoFixActions.length > 0 && (
        <p className="hint">Đã tự sửa: {session.autoFixActions.join(" · ")}</p>
      )}

      <button
        type="button"
        className="btn btn-primary"
        style={{ marginTop: 10 }}
        disabled={busy || score < 5}
        onClick={onContinue}
      >
        Tiếp tục nhận ảnh
      </button>

      {error && <div className="error-banner">{error}</div>}
    </section>
  );
}
