# PitchStats Pro — Flat-File 100% Offline OCR Guide

All project files are flat at the root level (zero subfolders required).

## Quick Upload (Mobile GitHub / Netlify)
Upload all files from `PitchStats-Pro-Flat.zip` directly into the root of your repository:
- `index.html`
- `cricket-ocr-bundle.js`
- `sw.js`
- `manifest.json`
- `ai-engine.js`
- `ai-dashboard.js`
- `pitch-intelligence.js`
- `pitch-report-ui.js`
- `icon-192.png`
- `icon-512.png`
- `ocr-test-suite.html`

## Making OCR Work 100% Offline (Airplane Mode)
While online, the scanner works immediately using the built-in online fallback toggle.
To make OCR run with **zero internet (Airplane Mode)**, place these 7 files directly at the same root folder (no subfolders needed):
- `tesseract.min.js`
- `worker.min.js`
- `tesseract-core.wasm.js`
- `tesseract-core-simd.wasm.js`
- `tesseract-core-lstm.wasm.js`
- `tesseract-core-simd-lstm.wasm.js`
- `eng.traineddata.gz`

You can download them automatically in Termux/Linux/macOS with:
```bash
bash download-offline-ocr-assets.sh
```
Once uploaded, open PitchStats Pro online once so `sw.js` (`pitchstats-v101-flat-offline-ocr`) caches them, confirm **`🟢 100% Offline Ready`**, and test in Airplane Mode.
