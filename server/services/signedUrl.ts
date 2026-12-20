import crypto from "node:crypto";

export interface SignedTokenPayload {
  sessionId: string;
  fileKey: string;
  exp: number; // unix ms
}

function base64url(buf: Buffer | string): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return b.toString("base64url");
}

function sign(data: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(data).digest("base64url");
}

export function createSignedToken(
  payload: SignedTokenPayload,
  secret: string
): string {
  const body = base64url(JSON.stringify(payload));
  const sig = sign(body, secret);
  return `${body}.${sig}`;
}

export type VerifyResult =
  | { ok: true; payload: SignedTokenPayload }
  | { ok: false; status: 403 | 404; reason: "tampered" | "expired" | "malformed" };

export function verifySignedToken(
  token: string | undefined | null,
  secret: string,
  nowMs: number = Date.now()
): VerifyResult {
  if (!token || typeof token !== "string") {
    return { ok: false, status: 404, reason: "malformed" };
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return { ok: false, status: 403, reason: "malformed" };
  }
  const [body, sig] = parts;
  const expected = sign(body, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 403, reason: "tampered" };
  }
  try {
    const json = Buffer.from(body, "base64url").toString("utf8");
    const payload = JSON.parse(json) as SignedTokenPayload;
    if (
      !payload?.sessionId ||
      !payload?.fileKey ||
      typeof payload.exp !== "number"
    ) {
      return { ok: false, status: 403, reason: "malformed" };
    }
    if (nowMs > payload.exp) {
      return { ok: false, status: 403, reason: "expired" };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, status: 403, reason: "malformed" };
  }
}

export function buildSignedMediaPath(
  sessionId: string,
  fileKey: string,
  secret: string,
  ttlMs: number,
  nowMs: number = Date.now()
): string {
  const token = createSignedToken(
    { sessionId, fileKey, exp: nowMs + ttlMs },
    secret
  );
  return `/api/media/${encodeURIComponent(token)}`;
}
