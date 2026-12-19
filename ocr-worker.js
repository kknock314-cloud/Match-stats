/**
 * Dedicated Background Web Worker for Cricbuzz OCR Engine
 */

import { OcrEngine } from './ocr-engine.js';

let engine = null;

async function ensureTesseractLoaded(assetConfig = {}) {
  if (typeof self.Tesseract !== 'undefined') return;
  const scriptUrl = assetConfig.scriptPath || 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  if (typeof importScripts === 'function') {
    importScripts(scriptUrl);
  } else {
    const res = await fetch(scriptUrl);
    if (!res.ok) throw new Error(`Failed to fetch Tesseract script: ${scriptUrl}`);
    const code = await res.text();
    const fn = new Function(code);
    fn.call(self);
  }
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === 'init') {
      await ensureTesseractLoaded(payload?.assets || {});
      engine = new OcrEngine(payload?.config || {});
      await engine.initialize({
        initTesseract: true,
        onProgress: (p) => self.postMessage({ id, type: 'progress', payload: p }),
      });
      self.postMessage({ id, type: 'ready', payload: { ok: true } });
      return;
    }

    if (type === 'process') {
      if (!engine) {
        await ensureTesseractLoaded(payload?.assets || {});
        engine = new OcrEngine(payload?.config || {});
        await engine.initialize({ initTesseract: true });
      }
      const frame = {
        width: payload.width,
        height: payload.height,
        data: new Uint8ClampedArray(payload.buffer),
      };
      const result = await engine.processScreenshot(frame, {
        learnProfile: payload.learnProfile !== false,
        onProgress: (p) => self.postMessage({ id, type: 'progress', payload: p }),
      });
      self.postMessage({ id, type: 'result', payload: result });
      return;
    }

    if (type === 'terminate') {
      if (engine) await engine.terminate();
      self.postMessage({ id, type: 'terminated', payload: { ok: true } });
      return;
    }

    throw new Error(`Unknown worker message type: ${type}`);
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      payload: {
        message: err?.message || String(err),
        stack: err?.stack || '',
      },
    });
  }
};
