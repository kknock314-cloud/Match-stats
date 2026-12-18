Place the pinned 100% offline Tesseract.js v5 assets in this folder:
- tesseract.min.js
- worker.min.js
- tesseract-core.wasm.js
- tesseract-core-simd.wasm.js
- tesseract-core-lstm.wasm.js
- tesseract-core-simd-lstm.wasm.js
- eng.traineddata.gz

Fastest Zero-PC Method (Mobile GitHub + Netlify):
1. Upload/push this project to your GitHub repo.
2. Open the repo in your mobile browser -> Actions tab -> "Bundle 100% Offline OCR Assets" -> tap "Run workflow".
3. GitHub downloads and commits all files above directly into vendor/tesseract/ (~15 seconds).
4. Netlify auto-redeploys. Open PitchStats Pro once online so sw.js caches vendor/tesseract/, then test in Airplane Mode.

Terminal / Termux Method:
  bash scripts/download-offline-ocr-assets.sh
