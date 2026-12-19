/**
 * Public Entrypoint — Cricbuzz Screenshot OCR Engine
 * Drop-in, zero-cloud, offline-first module ready for future integration into PitchStats PWA.
 */

import { OcrEngine } from './ocr-engine.js';
import { decodeImageSource } from './image-utils.js';

export { OcrEngine } from './ocr-engine.js';
export { CVBackend } from './cv-backend.js';
export { ColourDetector } from './colour-detector.js';
export { ImageAnalyzer } from './image-analyzer.js';
export { ImagePreprocessor } from './image-preprocessor.js';
export { LayoutDetector } from './layout-detector.js';
export { RowDetector } from './row-detector.js';
export { ColumnDetector } from './column-detector.js';
export { SpatialMapper } from './spatial-mapper.js';
export { TextNormalizer } from './text-normalizer.js';
export { ConfidenceEngine } from './confidence-engine.js';
export { BattingParser } from './batting-parser.js';
export { BowlingParser } from './bowling-parser.js';
export { ScorecardValidator } from './scorecard-validator.js';
export * as CricketRules from './cricket-rules.js';
export * as SectionParsers from './section-parsers.js';
export { LayoutProfileManager } from './layout-profile-manager.js';
export { IndexedDBManager } from './indexeddb-manager.js';

export class CricbuzzOcrClient {
  constructor(options = {}) {
    this.options = options;
    this.useWebWorker = options.useWebWorker !== false && typeof Worker !== 'undefined';
    this.worker = null;
    this.directEngine = null;
    this.reqId = 0;
    this.pending = new Map();
    this.assetPaths = null;
  }

  async resolveOfflineAssets() {
    if (this.assetPaths) return this.assetPaths;
    const localScript = './assets/tesseract/tesseract.min.js';
    let hasLocal = false;
    if (typeof fetch === 'function' && typeof window !== 'undefined') {
      try {
        const res = await fetch(localScript, { method: 'HEAD' });
        hasLocal = res.ok;
      } catch {
        hasLocal = false;
      }
    }

    if (hasLocal) {
      const originBase = new URL('./', window.location.href).href;
      this.assetPaths = {
        mode: 'local_offline',
        scriptPath: `${originBase}assets/tesseract/tesseract.min.js`,
        workerPath: `${originBase}assets/tesseract/worker.min.js`,
        corePath: `${originBase}assets/tesseract/core/`,
        langPath: `${originBase}assets/tessdata/`,
      };
    } else {
      this.assetPaths = {
        mode: 'cdn_cached_offline',
        scriptPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
        workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
        corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/',
        langPath: 'https://tessdata.projectnaptha.com/4.0.0_fast/',
      };
    }
    return this.assetPaths;
  }

  async _ensureMainThreadTesseract(scriptPath) {
    if (typeof globalThis !== 'undefined' && globalThis.Tesseract) return;
    if (typeof document === 'undefined') return;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = scriptPath;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load Tesseract script: ${scriptPath}`));
      document.head.appendChild(s);
    });
  }

  async initialize(onProgress = null) {
    const assets = await this.resolveOfflineAssets();
    const mergedConfig = {
      ...this.options,
      tesseract: {
        ...(this.options.tesseract || {}),
        workerPath: this.options.tesseract?.workerPath || assets.workerPath,
        corePath: this.options.tesseract?.corePath || assets.corePath,
        langPath: this.options.tesseract?.langPath || assets.langPath,
      },
    };

    if (this.useWebWorker) {
      try {
        this.worker = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e) => this._handleWorkerMessage(e);
        this.worker.onerror = (err) => {
          for (const [, p] of this.pending) p.reject(err);
          this.pending.clear();
        };
        await this._sendWorker('init', { config: mergedConfig, assets }, [], onProgress);
        return { mode: 'web_worker', assets };
      } catch {
        this.useWebWorker = false;
        if (this.worker) {
          this.worker.terminate();
          this.worker = null;
        }
      }
    }

    await this._ensureMainThreadTesseract(assets.scriptPath);
    this.directEngine = new OcrEngine(mergedConfig);
    await this.directEngine.initialize({ initTesseract: true, onProgress });
    return { mode: 'main_thread', assets };
  }

  async extractScorecard(imageSource, { onProgress = null, learnProfile = true } = {}) {
    if (!this.worker && !this.directEngine) {
      await this.initialize(onProgress);
    }

    if (this.useWebWorker && this.worker) {
      const frame = await decodeImageSource(imageSource);
      const buffer = frame.data.buffer.slice(0);
      return this._sendWorker(
        'process',
        { width: frame.width, height: frame.height, buffer, learnProfile },
        [buffer],
        onProgress
      );
    }

    return this.directEngine.processScreenshot(imageSource, { onProgress, learnProfile });
  }

  async listLayoutProfiles() {
    const tmp = this.directEngine || new OcrEngine(this.options);
    return tmp.profileManager.listProfiles();
  }

  async terminate() {
    if (this.worker) {
      try {
        await this._sendWorker('terminate', {});
      } catch {
        // ignore termination race
      }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.directEngine) {
      await this.directEngine.terminate();
      this.directEngine = null;
    }
  }

  _sendWorker(type, payload, transferables = [], onProgress = null) {
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ id, type, payload }, transferables);
    });
  }

  _handleWorkerMessage(event) {
    const { id, type, payload } = event.data || {};
    const entry = this.pending.get(id);
    if (!entry) return;
    if (type === 'progress') {
      if (typeof entry.onProgress === 'function') entry.onProgress(payload);
      return;
    }
    this.pending.delete(id);
    if (type === 'error') {
      entry.reject(new Error(payload?.message || 'OCR Worker error'));
    } else {
      entry.resolve(payload);
    }
  }
}
