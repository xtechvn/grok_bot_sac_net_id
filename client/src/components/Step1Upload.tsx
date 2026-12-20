import { useRef, useState } from "react";
import { api } from "../lib/api";
import { compressImageFile } from "../lib/compress";

interface Props {
  onReady: (data: { sessionId: string; previewUrl: string }) => void | Promise<void>;
  onError: (msg: string | null) => void;
  error: string | null;
}

const ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif";

export function Step1Upload({ onReady, onError, error }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    onError(null);
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      const okExt =
        /\.(jpe?g|png|webp|heic|heif)$/i.test(lower) ||
        /^image\/(jpeg|png|webp|heic|heif)/.test(file.type);
      if (!okExt) {
        onError("Định dạng ảnh không hỗ trợ. Hãy dùng JPG, PNG, WEBP hoặc HEIC.");
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        onError("Ảnh vượt quá 10 MB. Vui lòng nén hoặc chọn ảnh nhỏ hơn.");
        return;
      }

      const compressed = await compressImageFile(file);
      const body = new FormData();
      body.append("photo", compressed);

      const res = await api<{ sessionId: string; previewUrl: string }>(
        "/api/upload",
        { method: "POST", body }
      );
      await onReady(res);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Không tải được ảnh.");
    } finally {
      setBusy(false);
    }
  }

  async function useSample() {
    onError(null);
    setBusy(true);
    try {
      const res = await api<{ sessionId: string; previewUrl: string }>(
        "/api/sample",
        { method: "POST" }
      );
      await onReady(res);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Không dùng được ảnh mẫu.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="hero-compare" role="img" aria-label="So sánh trước và sau">
        <div className="hero-half before" aria-hidden="true" />
        <div className="hero-half after" aria-hidden="true" />
        <div className="compare-labels">
          <span>TRƯỚC</span>
          <span>SAU</span>
        </div>
      </div>

      <h2 style={{ marginTop: 18 }}>Tải hoặc chụp ảnh thẻ</h2>
      <p className="lead">
        Ảnh được chuẩn hóa đúng cổng hồ sơ — giữ nguyên khuôn mặt, chỉ chỉnh
        khung, nền và trang phục.
      </p>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        capture="user"
        hidden
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />

      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? "Đang xử lý…" : "Chụp / Chọn ảnh từ thư viện"}
      </button>

      <button
        type="button"
        className="btn btn-secondary"
        disabled={busy}
        onClick={() => void useSample()}
      >
        Dùng ảnh mẫu thử ngay →
      </button>

      <p className="privacy-note">
        Ảnh gốc chỉ xử lý trên bộ nhớ tạm và tự động xóa sau 15 phút.
      </p>

      {error && <div className="error-banner">{error}</div>}
    </section>
  );
}
