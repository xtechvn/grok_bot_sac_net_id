import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";

export const ADMIN_COOKIE = "sn_admin";

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export interface AdminAuthOptions {
  password: string;
  staticToken?: string;
  secret: string;
  ttlMs: number;
}

/** Signed admin session token: base64url(exp).hmac */
export function issueAdminToken(opts: AdminAuthOptions, nowMs = Date.now()): string {
  const exp = String(nowMs + opts.ttlMs);
  const payload = Buffer.from("admin:" + exp).toString("base64url");
  const sig = crypto.createHmac("sha256", opts.secret).update(payload).digest("base64url");
  return payload + "." + sig;
}

export function verifyAdminToken(token: string, opts: AdminAuthOptions, nowMs = Date.now()): boolean {
  if (!token) return false;
  if (opts.staticToken && safeEqual(token, opts.staticToken)) return true;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", opts.secret).update(payload).digest("base64url");
  if (!safeEqual(sig, expected)) return false;
  const raw = Buffer.from(payload, "base64url").toString("utf8");
  const m = /^admin:(\d+)$/.exec(raw);
  return Boolean(m && Number(m[1]) > nowMs);
}

export function checkPassword(input: unknown, opts: AdminAuthOptions): boolean {
  return typeof input === "string" && input.length > 0 && safeEqual(input, opts.password);
}

export function readCookie(req: Request, name: string): string {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return "";
}

export function setAdminCookie(res: Response, token: string, ttlMs: number, secure: boolean): void {
  const parts = [
    ADMIN_COOKIE + "=" + encodeURIComponent(token),
    "Path=/api/admin",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=" + Math.floor(ttlMs / 1000),
  ];
  if (secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function clearAdminCookie(res: Response): void {
  res.setHeader("Set-Cookie", ADMIN_COOKIE + "=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0");
}

/** Accepts Authorization: Bearer <token> OR the signed HttpOnly cookie. */
export function requireAdmin(opts: AdminAuthOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = req.headers.authorization || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const token = bearer || readCookie(req, ADMIN_COOKIE);
    if (!verifyAdminToken(token, opts)) {
      return res.status(401).json({ error: "Unauthorized — vui lòng đăng nhập quản trị." });
    }
    return next();
  };
}
