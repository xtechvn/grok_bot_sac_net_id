/** Magic-byte validation for real image uploads (reject spoofed extensions). */

export type ImageKind = "jpeg" | "png" | "webp" | "heic" | "heif" | "gif";

const SIGNATURES: Array<{ kind: ImageKind; check: (buf: Buffer) => boolean }> = [
  {
    kind: "jpeg",
    check: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    kind: "png",
    check: (b) =>
      b.length >= 8 &&
      b[0] === 0x89 &&
      b[1] === 0x50 &&
      b[2] === 0x4e &&
      b[3] === 0x47 &&
      b[4] === 0x0d &&
      b[5] === 0x0a &&
      b[6] === 0x1a &&
      b[7] === 0x0a,
  },
  {
    kind: "webp",
    check: (b) =>
      b.length >= 12 &&
      b.toString("ascii", 0, 4) === "RIFF" &&
      b.toString("ascii", 8, 12) === "WEBP",
  },
  {
    kind: "gif",
    check: (b) => {
      if (b.length < 6) return false;
      const h = b.toString("ascii", 0, 6);
      return h === "GIF87a" || h === "GIF89a";
    },
  },
  {
    kind: "heic",
    check: (b) => isHeifFamily(b, ["heic", "heix", "mif1", "msf1"]),
  },
  {
    kind: "heif",
    check: (b) => isHeifFamily(b, ["heif", "hevc", "avif", "mif1"]),
  },
];

function isHeifFamily(buf: Buffer, brands: string[]): boolean {
  if (buf.length < 12) return false;
  // ISO BMFF: size(4) + 'ftyp'(4) + major_brand(4)
  const box = buf.toString("ascii", 4, 8);
  if (box !== "ftyp") return false;
  const brand = buf.toString("ascii", 8, 12);
  if (brands.includes(brand)) return true;
  // Also scan compatible brands
  const size = buf.readUInt32BE(0);
  const end = Math.min(buf.length, size || buf.length);
  for (let i = 16; i + 4 <= end; i += 4) {
    const c = buf.toString("ascii", i, i + 4);
    if (brands.includes(c)) return true;
  }
  return false;
}

/** Detect spoofed non-images often renamed to .jpg */
export function detectSpoofedPayload(buf: Buffer): string | null {
  if (buf.length >= 5 && buf.toString("ascii", 0, 5) === "%PDF-") return "pdf";
  if (buf.length >= 5 && buf.toString("utf8", 0, 5).toLowerCase().includes("<svg"))
    return "svg";
  if (buf.length >= 9 && buf.toString("utf8", 0, 9).toLowerCase().startsWith("<!doctype"))
    return "html";
  if (buf.length >= 6 && buf.toString("utf8", 0, 6).toLowerCase().startsWith("<html"))
    return "html";
  if (buf.length >= 2 && buf[0] === 0x3c && buf[1] === 0x3f) {
    // <?xml
    const head = buf.toString("utf8", 0, Math.min(200, buf.length)).toLowerCase();
    if (head.includes("<svg")) return "svg";
  }
  // Script-like
  const textHead = buf.toString("utf8", 0, Math.min(64, buf.length));
  if (/^\s*<script/i.test(textHead) || /^\s*#!/.test(textHead)) return "script";
  return null;
}

export function detectImageKind(buf: Buffer): ImageKind | null {
  const spoof = detectSpoofedPayload(buf);
  if (spoof) return null;
  for (const sig of SIGNATURES) {
    if (sig.check(buf)) return sig.kind;
  }
  return null;
}

export function assertValidImageBuffer(
  buf: Buffer,
  maxBytes: number
): { ok: true; kind: ImageKind } | { ok: false; message: string } {
  if (!buf || buf.length === 0) {
    return { ok: false, message: "File ảnh trống. Vui lòng chọn lại ảnh." };
  }
  if (buf.length > maxBytes) {
    return {
      ok: false,
      message: "Ảnh vượt quá 10 MB. Vui lòng nén hoặc chọn ảnh nhỏ hơn.",
    };
  }
  const spoof = detectSpoofedPayload(buf);
  if (spoof) {
    return {
      ok: false,
      message: "File không phải ảnh hợp lệ. Chỉ chấp nhận JPG, PNG, WEBP hoặc HEIC.",
    };
  }
  const kind = detectImageKind(buf);
  if (!kind) {
    return {
      ok: false,
      message: "Định dạng ảnh không hỗ trợ. Hãy dùng JPG, PNG, WEBP hoặc HEIC.",
    };
  }
  if (kind === "gif") {
    return {
      ok: false,
      message: "Định dạng GIF không hỗ trợ. Hãy dùng JPG, PNG, WEBP hoặc HEIC.",
    };
  }
  return { ok: true, kind };
}
