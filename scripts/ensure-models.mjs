#!/usr/bin/env node
/**
 * Sắc Nét ID — download & verify the local ONNX models (100% offline inference after this).
 *
 *  - YuNet face + 5-point landmark detector (OpenCV Zoo, MIT)      ~232 KB
 *  - MODNet portrait matting / background segmentation (Apache-2.0) ~25 MB
 *
 * Runs automatically on "npm install" (postinstall) and lazily from the server the first
 * time a model is needed. Cross-platform (Linux / Windows x64 / macOS): pure Node >= 20,
 * no curl / wget / shell required. Every file is verified with SHA-256 before use.
 *
 * Env:
 *   MODELS_DIR=/abs/path       override the target folder (default: <repo>/models)
 *   SKIP_MODEL_DOWNLOAD=1      skip downloading during postinstall (server will download lazily)
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "..");

export const MODELS = {
  yunet: {
    file: "face_detection_yunet_2023mar.onnx",
    sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    bytes: 232589,
    license: "MIT (OpenCV Zoo)",
    urls: [
      "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
      "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
      "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    ],
  },
  modnet: {
    file: "modnet_portrait_matting.onnx",
    sha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
    bytes: 25888640,
    license: "Apache-2.0 (ZHKKKe/MODNet, ONNX export by Xenova)",
    urls: [
      "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx?download=true",
      "https://hf-mirror.com/Xenova/modnet/resolve/main/onnx/model.onnx?download=true",
    ],
  },
};

export function modelsDir() {
  return process.env.MODELS_DIR ? path.resolve(process.env.MODELS_DIR) : path.join(REPO_ROOT, "models");
}

export function modelPath(name) {
  return path.join(modelsDir(), MODELS[name].file);
}

async function sha256File(fp) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    fs.createReadStream(fp).on("data", (c) => hash.update(c)).on("end", resolve).on("error", reject);
  });
  return hash.digest("hex");
}

export async function isModelValid(name) {
  const fp = modelPath(name);
  try {
    const st = await fsp.stat(fp);
    if (st.size !== MODELS[name].bytes) return false;
    return (await sha256File(fp)) === MODELS[name].sha256;
  } catch {
    return false;
  }
}

async function downloadOnce(url, dest, log) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "sac-net-id-model-fetch/1.0" } });
  if (!res.ok || !res.body) throw new Error("HTTP " + res.status + " for " + url);
  const total = Number(res.headers.get("content-length") || 0);
  const out = fs.createWriteStream(dest);
  const hash = crypto.createHash("sha256");
  let got = 0;
  let lastPct = -10;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      if (total > 2_000_000) {
        const pct = Math.floor((got / total) * 100);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          log("    " + pct + "%");
        }
      }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  return { bytes: got, sha256: hash.digest("hex") };
}

/** Ensure one model exists and matches its SHA-256. Tries every mirror, 2 attempts each. */
export async function ensureModel(name, { log = console.log } = {}) {
  const spec = MODELS[name];
  if (!spec) throw new Error("Unknown model " + name);
  const fp = modelPath(name);
  if (await isModelValid(name)) return fp;
  await fsp.mkdir(path.dirname(fp), { recursive: true });
  const errors = [];
  for (const url of spec.urls) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const tmp = fp + "." + process.pid + "." + Date.now() + ".part";
      try {
        log("[models] Downloading " + spec.file + " (" + (spec.bytes / 1e6).toFixed(1) + " MB) from " + new URL(url).host + " …");
        const { bytes, sha256 } = await downloadOnce(url, tmp, log);
        if (bytes !== spec.bytes || sha256 !== spec.sha256) {
          throw new Error("checksum mismatch (" + bytes + " bytes, sha256 " + sha256.slice(0, 12) + "…)");
        }
        await fsp.rm(fp, { force: true });
        await fsp.rename(tmp, fp);
        log("[models] OK " + spec.file + " (sha256 verified)");
        return fp;
      } catch (err) {
        errors.push(url + " #" + attempt + ": " + (err && err.message ? err.message : String(err)));
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
      }
    }
  }
  throw new Error("[models] Could not download " + spec.file + ":\n  " + errors.join("\n  "));
}

export async function ensureAllModels(opts = {}) {
  const out = {};
  for (const name of Object.keys(MODELS)) out[name] = await ensureModel(name, opts);
  return out;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const postinstall = process.argv.includes("--postinstall");
  if (postinstall && process.env.SKIP_MODEL_DOWNLOAD === "1") {
    console.log("[models] SKIP_MODEL_DOWNLOAD=1 — models will be downloaded on first use.");
  } else {
    ensureAllModels()
      .then((paths) => {
        console.log("[models] Ready in " + modelsDir());
        for (const [k, v] of Object.entries(paths)) console.log("  - " + k + ": " + path.basename(v));
      })
      .catch((err) => {
        console.error(String(err && err.message ? err.message : err));
        if (postinstall) {
          console.warn("[models] Postinstall download failed — the server will retry on first use, or run: npm run models");
          process.exit(0);
        }
        process.exit(1);
      });
  }
}
