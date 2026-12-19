# Integration Guide — PitchStats Pro PWA

## 1. Deploy / Test Standalone
Upload the unzipped root contents directly to Netlify Drop or GitHub Pages and open `index.html`. Tap **Run Automated Test Suite** to verify all 21 automated validation & 9-screenshot regression tests, or upload your Cricbuzz screenshots directly.

## 2. Offline Air-Gapped Asset Preload (Optional)
The Service Worker (`sw.js`) caches Tesseract.js and `eng.traineddata.gz` automatically on first run. To ship 100% air-gapped local assets from day 1, run:
```bash
node fetch-offline-assets.mjs
```

## 3. Drop-In Integration into PitchStats Pro
```js
import { CricbuzzOcrClient } from './index.js';

const ocr = new CricbuzzOcrClient({ useWebWorker: true, cvBackend: 'auto' });
await ocr.initialize();
const result = await ocr.extractScorecard(screenshotFile);
// result.batting, result.bowling, result.extras, result.total, result.didNotBat, result.fallOfWickets
await ocr.terminate();
```
