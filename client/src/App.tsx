import { useEffect, useMemo, useState } from "react";
import { Step1Upload } from "./components/Step1Upload";
import { Step2Normalize } from "./components/Step2Normalize";
import { Step3Output } from "./components/Step3Output";
import { AdminPage } from "./components/AdminPage";
import { api } from "./lib/api";
import type { BgColor, DocPresetId, OutfitId } from "./lib/presets";

export interface SessionState {
  sessionId: string;
  previewUrl: string;
  beforeUrl?: string;
  afterUrl?: string;
  exportUrl?: string;
  exportFilename?: string;
  complianceScore: number;
  complianceItems: { id: string; label: string; ok: boolean }[];
}

function isAdminPath(): boolean {
  return window.location.pathname.startsWith("/admin");
}

export function App() {
  if (isAdminPath()) return <AdminPage />;

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [session, setSession] = useState<SessionState | null>(null);
  const [presetId, setPresetId] = useState<DocPresetId>("gplx");
  const [outfit, setOutfit] = useState<OutfitId>("original");
  const [bg, setBg] = useState<BgColor>("#FFFFFF");
  const [studioLight, setStudioLight] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api("/api/kpi", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "page_view" }),
    }).catch(() => undefined);
  }, []);

  const stepLabel = useMemo(
    () =>
      [
        { n: 1, t: "Tải / Chụp" },
        { n: 2, t: "Chuẩn hóa" },
        { n: 3, t: "Nhận ảnh" },
      ] as const,
    []
  );

  async function onPhotoReady(data: {
    sessionId: string;
    previewUrl: string;
  }) {
    setError(null);
    setSession({
      sessionId: data.sessionId,
      previewUrl: data.previewUrl,
      complianceScore: 0,
      complianceItems: [],
    });
    setStep(2);
    await runProcess({
      sessionId: data.sessionId,
      presetId,
      outfit,
      bg,
      studioLight,
      logPreset: true,
    });
  }

  async function runProcess(opts: {
    sessionId: string;
    presetId: DocPresetId;
    outfit: OutfitId;
    bg: BgColor;
    studioLight: boolean;
    autoFix?: boolean;
    logPreset?: boolean;
    logOutfit?: boolean;
    logBg?: boolean;
  }) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{
        afterUrl: string;
        beforeUrl: string;
        compliance: {
          score: number;
          items: { id: string; label: string; ok: boolean }[];
        };
      }>("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts),
      });
      setSession((s) =>
        s
          ? {
              ...s,
              afterUrl: res.afterUrl,
              beforeUrl: res.beforeUrl,
              complianceScore: res.compliance.score,
              complianceItems: res.compliance.items,
            }
          : s
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không xử lý được ảnh.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="brand-block">
          <h1 className="brand-name">Sắc Nét ID</h1>
          <p className="brand-sub">Ảnh thẻ chuẩn hồ sơ · by Rửa Ảnh Sắc Nét</p>
        </div>
      </header>

      <nav className="step-pills" aria-label="Các bước">
        {stepLabel.map((s) => (
          <span
            key={s.n}
            className={`step-pill ${step === s.n ? "active" : ""}`}
          >
            {s.n}. {s.t}
          </span>
        ))}
      </nav>

      {step === 1 && (
        <Step1Upload
          onReady={onPhotoReady}
          onError={setError}
          error={error}
        />
      )}

      {step === 2 && session && (
        <Step2Normalize
          session={session}
          busy={busy}
          error={error}
          presetId={presetId}
          outfit={outfit}
          bg={bg}
          studioLight={studioLight}
          onPreset={async (id) => {
            setPresetId(id);
            if (id !== "anh_the") setBg("#FFFFFF");
            await runProcess({
              sessionId: session.sessionId,
              presetId: id,
              outfit,
              bg: id === "anh_the" ? bg : "#FFFFFF",
              studioLight,
              logPreset: true,
            });
          }}
          onOutfit={async (id) => {
            setOutfit(id);
            await runProcess({
              sessionId: session.sessionId,
              presetId,
              outfit: id,
              bg,
              studioLight,
              logOutfit: true,
            });
          }}
          onBg={async (color) => {
            setBg(color);
            await runProcess({
              sessionId: session.sessionId,
              presetId,
              outfit,
              bg: color,
              studioLight,
              logBg: true,
            });
          }}
          onStudioLight={async (on) => {
            setStudioLight(on);
            await runProcess({
              sessionId: session.sessionId,
              presetId,
              outfit,
              bg,
              studioLight: on,
            });
          }}
          onAutoFix={async () => {
            setBg("#FFFFFF");
            setStudioLight(true);
            await runProcess({
              sessionId: session.sessionId,
              presetId,
              outfit,
              bg: "#FFFFFF",
              studioLight: true,
              autoFix: true,
            });
          }}
          onContinue={() => {
            if (session.complianceScore < 5) {
              setError("Hãy đạt chuẩn 5/5 trước khi sang bước nhận ảnh.");
              return;
            }
            setError(null);
            setStep(3);
          }}
        />
      )}

      {step === 3 && session && (
        <Step3Output
          session={session}
          presetId={presetId}
          onBack={() => setStep(2)}
          onExported={(exportUrl, exportFilename) => {
            setSession((s) => (s ? { ...s, exportUrl, exportFilename } : s));
          }}
        />
      )}

      <footer className="site-footer">
        Rửa Ảnh Sắc Nét · Số 3 Ao Sen, Hà Đông, Hà Nội · Hotline: 094 206 62 99
      </footer>
    </div>
  );
}
