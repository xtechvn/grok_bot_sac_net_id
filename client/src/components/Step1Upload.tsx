import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { compressImageFile } from "../lib/compress";

interface Props {
  onReady: (data: { sessionId: string; previewUrl: string }) => void | Promise<void>;
  onError: (msg: string | null) => void;
  error: string | null;
}

const ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id?: string) => void;
    };
  }
}

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TURNSTILE_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("turnstile"));
    document.head.appendChild(s);
  });
}

export function Step1Upload({ onReady, onError, error }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const widgetRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [siteKey, setSiteKey] = useState<string>(import.meta.env.VITE_TURNSTILE_SITE_KEY || "");
  const [turnstileToken, setTurnstileToken] = useState<string>("");

  useEffect(() => {
    void api<{ turnstileSiteKey: string | null }>("/api/config")
      .then((c) => {
        if (c.turnstileSiteKey) setSiteKey(c.turnstileSiteKey);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!siteKey || !widgetRef.current || widgetId.current) return;
    let cancelled = false;
    void loadTurnstile()
      .then(() => {
        if (cancelled || !widgetRef.current || !window.turnstile) return;
        widgetId.current = window.turnstile.render(widgetRef.current, {
          sitekey: siteKey,
          size: "flexible",
          callback: (t: string) => setTurnstileToken(t),
          "expired-callback": () => setTurnstileToken(""),
          "error-callback": () => setTurnstileToken(""),
        });
      })
      .catch(() => onError("Không tải được bước xác minh. Kiểm tra mạng rồi thử lại."));
    return () => {
      cancelled = true;
    };
  }, [siteKey, onError]);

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
      if (siteKey && !turnstileToken) {
        onError("Vui lòng hoàn tất xác minh “Tôi không phải robot” rồi chọn ảnh lại.");
        return;
      }
      const body = new FormData();
      body.append("photo", compressed);
      if (turnstileToken) body.append("turnstileToken", turnstileToken);

      const res = await api<{ sessionId: string; previewUrl: string }>(
        "/api/upload",
        { method: "POST", body }
      );
      await onReady(res);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Không tải được ảnh.");
    } finally {
      setBusy(false);
      if (siteKey && window.turnstile) {
        window.turnstile.reset(widgetId.current);
        setTurnstileToken("");
      }
      if (inputRef.current) inputRef.current.value = "";
      if (cameraRef.current) cameraRef.current.value = "";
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

      {/* Primary picker: NO capture attribute → iOS Safari / Zalo show "Thư viện ảnh" + "Chụp ảnh" */}
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        hidden
        data-testid="library-input"
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      {/* Secondary: open the front camera directly */}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="user"
        hidden
        data-testid="camera-input"
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />

      {siteKey && <div ref={widgetRef} className="turnstile-box" />}

      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? "Đang xử lý…" : "Chọn ảnh từ thư viện"}
      </button>

      <button
        type="button"
        className="btn btn-secondary"
        disabled={busy}
        onClick={() => cameraRef.current?.click()}
      >
        Chụp ảnh bằng camera trước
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
