#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="$(cd "$(dirname "$0")" && pwd)"
TESS_VER="5.1.1"
CORE_VER="5.1.0"
LANG_URL="https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz"

echo "Downloading pinned Tesseract.js v${TESS_VER} & WASM Core v${CORE_VER} into root folder: $OUT_DIR"

curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js@${TESS_VER}/dist/tesseract.min.js" -o "$OUT_DIR/tesseract.min.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js@${TESS_VER}/dist/worker.min.js" -o "$OUT_DIR/worker.min.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@${CORE_VER}/tesseract-core.wasm.js" -o "$OUT_DIR/tesseract-core.wasm.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@${CORE_VER}/tesseract-core-simd.wasm.js" -o "$OUT_DIR/tesseract-core-simd.wasm.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@${CORE_VER}/tesseract-core-lstm.wasm.js" -o "$OUT_DIR/tesseract-core-lstm.wasm.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@${CORE_VER}/tesseract-core-simd-lstm.wasm.js" -o "$OUT_DIR/tesseract-core-simd-lstm.wasm.js"
curl -fsSL "$LANG_URL" -o "$OUT_DIR/eng.traineddata.gz"

echo "Done! All 100% offline OCR files are now at the flat project root."
