import React, { useEffect, useState } from "react";
import { api, mediaSrc } from "../lib/api";

interface Overview {
  funnel: Record<string, number>;
  events: Array<{ id: string; type: string; at: string; meta?: Record<string, unknown> }>;
  rejects: Array<{
    id: string;
    at: string;
    portalName: string;
    reason: string;
  }>;
  orders: Array<{
    id: string;
    createdAt: string;
    recipientName: string;
    phone: string;
    deliveryMode: string;
    area: string;
    quantity: number;
    sessionId: string;
    printSheetFileKey: string;
    printSheetUrl?: string;
  }>;
}

const FUNNEL_LABELS: Record<string, string> = {
  page_view: "Xem trang",
  photo_selected: "Chọn ảnh",
  doc_preset_changed: "Đổi loại hồ sơ",
  outfit_applied: "Áp trang phục",
  bg_changed: "Đổi nền",
  digital_export_clicked: "Tải file online",
  portal_reject_reported: "Báo trả ảnh",
  print_order_created: "Đơn in",
};

export function AdminPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  async function load() {
    const res = await fetch("/api/admin/overview", { credentials: "same-origin" });
    if (res.status === 401) {
      setAuthed(false);
      setData(null);
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError((body as { error?: string }).error || "Không tải được admin.");
      return;
    }
    setAuthed(true);
    setData(body as Overview);
    setError(null);
  }

  useEffect(() => {
    void load().catch(() => setError("Không tải được admin."));
  }, []);

  useEffect(() => {
    if (!authed) return;
    const t = setInterval(() => void load().catch(() => undefined), 8000);
    return () => clearInterval(t);
  }, [authed]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoggingIn(true);
    try {
      await api("/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      setPassword("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Đăng nhập thất bại.");
    } finally {
      setLoggingIn(false);
    }
  }

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    setAuthed(false);
    setData(null);
  }

  if (authed !== true) {
    return (
      <div className="admin-page">
        <section className="panel admin-login">
          <h1 className="brand-name">Sắc Nét ID · Quản trị</h1>
          {authed === null && !error ? (
            <p className="lead">Đang kiểm tra phiên đăng nhập…</p>
          ) : (
            <form onSubmit={(e) => void login(e)}>
              <label htmlFor="admin-pass">Mật khẩu quản trị</label>
              <input
                id="admin-pass"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button type="submit" className="btn btn-primary" disabled={loggingIn || !password}>
                {loggingIn ? "Đang đăng nhập…" : "Đăng nhập"}
              </button>
            </form>
          )}
          {error && <div className="error-banner">{error}</div>}
          <a href="/">← Về trang chính</a>
        </section>
      </div>
    );
  }

  return (
    <div className="admin-page">
      <header className="site-header">
        <div className="brand-block">
          <h1 className="brand-name">Sắc Nét ID</h1>
          <p className="brand-sub">Bảng KPI &amp; đơn in</p>
        </div>
        <div>
          <a href="/">← Về trang chính</a>{" "}
          <button type="button" className="btn-ghost" onClick={() => void logout()}>Đăng xuất</button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      {data && (
        <>
          <div className="admin-grid">
            {Object.entries(data.funnel).map(([k, v]) => (
              <div className="kpi-tile" key={k}>
                <strong>{v}</strong>
                <span>{FUNNEL_LABELS[k] || k}</span>
              </div>
            ))}
          </div>

          <h2>Sự kiện gần đây</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Thời gian (UTC+7)</th>
                  <th>Sự kiện</th>
                  <th>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td>{e.at}</td>
                    <td>{FUNNEL_LABELS[e.type] || e.type}</td>
                    <td>
                      <code style={{ fontSize: "0.75rem" }}>
                        {e.meta ? JSON.stringify(e.meta) : "—"}
                      </code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 style={{ marginTop: 24 }}>Báo trả ảnh cổng</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Cổng</th>
                  <th>Lý do</th>
                </tr>
              </thead>
              <tbody>
                {data.rejects.length === 0 && (
                  <tr>
                    <td colSpan={3}>Chưa có báo cáo.</td>
                  </tr>
                )}
                {data.rejects.map((r) => (
                  <tr key={r.id}>
                    <td>{r.at}</td>
                    <td>{r.portalName}</td>
                    <td>{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 style={{ marginTop: 24 }}>Đơn in 10×15</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Người nhận</th>
                  <th>SĐT</th>
                  <th>Hình thức</th>
                  <th>SL</th>
                  <th>Tờ in</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.length === 0 && (
                  <tr>
                    <td colSpan={6}>Chưa có đơn.</td>
                  </tr>
                )}
                {data.orders.map((o) => (
                  <tr key={o.id}>
                    <td>{o.createdAt}</td>
                    <td>
                      {o.recipientName}
                      <br />
                      <span style={{ color: "#3a4a63" }}>{o.area}</span>
                    </td>
                    <td>{o.phone}</td>
                    <td>
                      {o.deliveryMode === "ship_30min"
                        ? "Ship 30 phút"
                        : "Lấy tại Ao Sen"}
                    </td>
                    <td>{o.quantity}</td>
                    <td>
                      {o.printSheetUrl ? (
                        <a
                          href={mediaSrc(o.printSheetUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Tải tờ in 300 DPI
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <footer className="site-footer">
        Rửa Ảnh Sắc Nét · Số 3 Ao Sen, Hà Đông, Hà Nội · Hotline: 094 206 62 99
      </footer>
    </div>
  );
}
