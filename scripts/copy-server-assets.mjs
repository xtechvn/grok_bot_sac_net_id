#!/usr/bin/env node
// Copy runtime assets (garment templates + anchors) next to the compiled server: dist/server/assets
import { cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
cpSync(join(ROOT, "server", "assets"), join(ROOT, "dist", "server", "assets"), { recursive: true });
console.log("copied server/assets → dist/server/assets");
