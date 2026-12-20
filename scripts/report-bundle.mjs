#!/usr/bin/env node
// Prints JS/CSS bundle sizes (raw + gzip) after "vite build" — for QA performance checks.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "dist", "client", "assets");
if (!fs.existsSync(dir)) {
  console.error("[bundle] dist/client/assets not found — run vite build first");
  process.exit(0);
}
const rows = fs
  .readdirSync(dir)
  .filter((f) => /\.(js|css)$/.test(f))
  .map((f) => {
    const buf = fs.readFileSync(path.join(dir, f));
    return { file: f, kb: buf.length / 1024, gzipKb: zlib.gzipSync(buf, { level: 9 }).length / 1024 };
  })
  .sort((a, b) => b.kb - a.kb);
console.log("[bundle] dist/client/assets:");
for (const r of rows) console.log("  " + r.file.padEnd(40) + r.kb.toFixed(1).padStart(8) + " KB  (gzip " + r.gzipKb.toFixed(1) + " KB)");
const entry = rows.filter((r) => r.file.startsWith("index-"));
const total = entry.reduce((s, r) => s + r.gzipKb, 0);
console.log("[bundle] customer entry (index-*.js + css) gzip total: " + total.toFixed(1) + " KB; admin chunk loads only on /admin");
