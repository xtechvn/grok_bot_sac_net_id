/**
 * Installs the built-in sample portrait for "Dùng ảnh mẫu thử ngay" and VERIFIES it with the
 * real local pipeline (YuNet face + MODNet segmentation + 5/5 compliance after auto-fix).
 * Source: tests/fixtures/portrait-woman.jpg (synthetic person, free to use — see fixtures/README.md).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assessInputQuality, processPortrait } from "../server/services/imageProcess.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "tests", "fixtures", "portrait-woman.jpg");
const out = path.join(root, "public", "sample-portrait.jpg");

async function main() {
  const buf = await fs.readFile(src);
  const q = await assessInputQuality(buf);
  if (!q.ok) throw new Error("Sample portrait failed face check: " + q.message);
  const r = await processPortrait(buf, { presetId: "gplx", bg: "#FFFFFF", outfit: "original", studioLight: true, autoFix: true });
  if (r.compliance.score !== 5) throw new Error("Sample portrait is not 5/5: " + JSON.stringify(r.compliance.items));
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.copyFile(src, out);
  console.log("Sample portrait OK (face score " + q.score?.toFixed(3) + ", 5/5) → " + out);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
