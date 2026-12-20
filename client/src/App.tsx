import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Step1Upload } from "./components/Step1Upload";
import { Step2Normalize } from "./components/Step2Normalize";
import { Step3Output } from "./components/Step3Output";
import { api } from "./lib/api";
import type { BgColor, DocPresetId, OutfitId, SizeVariant } from "./lib/presets";

// Admin is code-split: customers on 4G never download the admin bundle.
const AdminPage = lazy(() => import("./components/AdminPage").then((m) => ({ default: m.AdminPage })));

export interface ComplianceItemView {
  id: string;
  label: string;
  ok: boolean;
  detail?: string;
  hint?: string;
}

export interface SessionState {
  sessionId: string;
  previewUrl: string;
  beforeUrl?: string;
  afterUrl?: string;
  exportUrl?: string;
  exportFilename?: string;
  complianceScore: number;
  complianceItems: ComplianceItemView[];
  outfitWarning?: string | null;
  autoFixActions?: string[];
}

interface ProcessParams {
  sessionId: string;
  presetId: DocPresetId;
  sizeVariant: SizeVariant;
  outfit: OutfitId;
  bg: BgColor;
  studioLight: boolean;
  autoFix?: boolean;
  logPreset?: boolean;
  logOutfit?: boolean;
  logBg?: boolean;
}

function isAdminPath(): boolean {
  return window.location.pathname.startsWith("/admin");
}

export function App() {
  if (isAdminPath()) {
    return (
      <Suspense fallback={<div className="panel">Đang tải trang quản trị…</div>}>
        <AdminPage />
      </Suspense>
    );
  }
  return <CustomerApp />;
}

function CustomerApp() {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [session, setSession] = useState<SessionState | null>(null);
  const [presetId, setPresetId] = useState<DocPresetId>("gplx");
  const [sizeVariant, setSizeVariant] = useState<SizeVariant>("3x4");
  const [outfit, setOutfit] = useState<OutfitId>("original");
  const [bg, setBg] = useState<BgColor>("#FFFFFF");
  const [studioLight, setStudioLight] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lastKey = useRef<string>("");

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

  async function onPhotoReady(data: { sessionId: string; previewUrl: string }) {
    setError(null);
    lastKey.current = "";
    setSession({ sessionId: data.sessionId, previewUrl: data.previewUrl, complianceScore: 0, complianceItems: [] });
    setStep(2);
    await runProcess({ sessionId: data.sessionId, presetId, sizeVariant, outfit, bg, studioLight, logPreset: true });
  }

  async function runProcess(opts: ProcessParams) {
    const key = JSON.stringify([opts.sessionId, opts.presetId, opts.sizeVariant, opts.outfit, opts.bg, opts.studioLight, Boolean(opts.autoFix)]);
    // No-op guard: identical request already shown or in flight → no /api/process, no KPI.
    if (inFlight.current || key === lastKey.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{
        afterUrl: string;
        beforeUrl: string;
        compliance: { score: number; items: ComplianceItemView[] };
        outfitWarning?: string | null;
        autoFixActions?: string[];
      }>("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts),
      });
      lastKey.current = key;
      setSession((s) =>
        s
          ? {
              ...s,
              afterUrl: res.afterUrl,
              beforeUrl: res.beforeUrl,
              complianceScore: res.compliance.score,
              complianceItems: res.compliance.items,
              outfitWarning: res.outfitWarning ?? null,
              autoFixActions: res.autoFixActions ?? [],
            }
          : s
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không xử lý được ảnh.");
    } finally {
      inFlight.current = false;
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
          <span key={s.n} className={"step-pill " + (step === s.n ? "active" : "")}>
            {s.n}. {s.t}
          </span>
        ))}
      </nav>

      {step === 1 && <Step1Upload onReady={onPhotoReady} onError={setError} error={error} />}

      {step === 2 && session && (
        <Step2Normalize
          session={session}
          busy={busy}
          error={error}
          presetId={presetId}
          sizeVariant={sizeVariant}
          outfit={outfit}
          bg={bg}
          studioLight={studioLight}
          onPreset={async (id) => {
            if (id === presetId || busy) return; // no-op on active preset
            const nextBg: BgColor = id === "anh_the" ? bg : "#FFFFFF";
            setPresetId(id);
            setBg(nextBg);
            await runProcess({ sessionId: session.sessionId, presetId: id, sizeVariant, outfit, bg: nextBg, studioLight, logPreset: true });
          }}
          onSize={async (size) => {
            if (size === sizeVariant || busy) return;
            setSizeVariant(size);
            await runProcess({ sessionId: session.sessionId, presetId, sizeVariant: size, outfit, bg, studioLight, logPreset: true });
          }}
          onOutfit={async (id) => {
            if (id === outfit || busy) return;
            setOutfit(id);
            await runProcess({ sessionId: session.sessionId, presetId, sizeVariant, outfit: id, bg, studioLight, logOutfit: true });
          }}
          onBg={async (color) => {
            if (color === bg || busy) return;
            setBg(color);
            await runProcess({ sessionId: session.sessionId, presetId, sizeVariant, outfit, bg: color, studioLight, logBg: true });
          }}
          onStudioLight={async (on) => {
            if (on === studioLight || busy) return;
            setStudioLight(on);
            await runProcess({ sessionId: session.sessionId, presetId, sizeVariant, outfit, bg, studioLight: on });
          }}
          onAutoFix={async () => {
            if (busy) return;
            const fixedBg: BgColor = presetId === "anh_the" ? bg : "#FFFFFF";
            setBg(fixedBg);
            setStudioLight(true);
            await runProcess({ sessionId: session.sessionId, presetId, sizeVariant, outfit, bg: fixedBg, studioLight: true, autoFix: true });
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
          sizeVariant={sizeVariant}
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
