/**
 * Normalize Vietnamese phone numbers:
 * 0xxxxxxxxx, +84xxxxxxxxx, 84xxxxxxxxx → 0xxxxxxxxx
 */
export function normalizePhone(
  input: string
): { ok: true; phone: string } | { ok: false; message: string } {
  if (!input || typeof input !== "string") {
    return { ok: false, message: "Vui lòng nhập số điện thoại / Zalo." };
  }
  let raw = input.trim().replace(/[\s\-.]/g, "");
  if (!raw) {
    return { ok: false, message: "Vui lòng nhập số điện thoại / Zalo." };
  }

  if (raw.startsWith("+84")) {
    raw = "0" + raw.slice(3);
  } else if (raw.startsWith("84") && raw.length >= 11) {
    raw = "0" + raw.slice(2);
  }

  if (!/^0\d{9}$/.test(raw)) {
    return {
      ok: false,
      message:
        "Số điện thoại không hợp lệ. Dùng dạng 0xxxxxxxxx, +84xxxxxxxxx hoặc 84xxxxxxxxx.",
    };
  }
  return { ok: true, phone: raw };
}
