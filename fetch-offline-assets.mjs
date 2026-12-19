/**
 * Downloads Tesseract.js worker, WASM core, and English traineddata locally into ./assets/
 * Usage: node scripts/fetch-offline-assets.mjs [--with-opencv]
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const FILES = [
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', dest: 'assets/tesseract/tesseract.min.js' },
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js', dest: 'assets/tesseract/worker.min.js' },
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core.wasm.js', dest: 'assets/tesseract/core/tesseract-core.wasm.js' },
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-simd.wasm.js', dest: 'assets/tesseract/core/tesseract-core-simd.wasm.js' },
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-lstm.wasm.js', dest: 'assets/tesseract/core/tesseract-core-lstm.wasm.js' },
  { url: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-simd-lstm.wasm.js', dest: 'assets/tesseract/core/tesseract-core-simd-lstm.wasm.js' },
  { url: 'https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz', dest: 'assets/tessdata/eng.traineddata.gz' },
];

if (process.argv.includes('--with-opencv')) {
  FILES.push({ url: 'https://cdn.jsdelivr.net/npm/opencv-js-wasm@4.10.0/opencv.js', dest: 'assets/opencv/opencv.js' });
}

async function run() {
  for (const item of FILES) {
    const outPath = path.resolve(process.cwd(), item.dest);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    console.log(`Downloading ${item.url} -> ${item.dest}`);
    const res = await fetch(item.url);
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${item.url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(outPath, buf);
    console.log(`  Saved ${(buf.length / 1024).toFixed(1)} KB`);
  }
  console.log('\nAll offline OCR assets downloaded successfully.');
}

run().catch((err) => {
  console.error('Asset download failed:', err);
  process.exit(1);
});
