/**
 * Cloudflare Turnstile verification.
 * Gracefully bypassed when TURNSTILE_SECRET_KEY is unset (local/dev).
 */
export async function verifyTurnstile(
  token: string | undefined | null,
  secret: string,
  remoteIp?: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!secret) {
    return { ok: true };
  }
  if (!token) {
    return {
      ok: false,
      message: "Vui lòng xác minh bạn không phải robot rồi thử lại.",
    };
  }
  try {
    const body = new URLSearchParams();
    body.set("secret", secret);
    body.set("response", token);
    if (remoteIp) body.set("remoteip", remoteIp);
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body }
    );
    const data = (await res.json()) as { success?: boolean };
    if (!data.success) {
      return {
        ok: false,
        message: "Xác minh không thành công. Vui lòng thử lại.",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      message: "Không kiểm tra được xác minh. Vui lòng thử lại sau.",
    };
  }
}
