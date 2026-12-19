/**
 * PitchStats Pro V95 — Offline-First Modular OCR Engine Orchestrator
 * Coordinates:
 *   1. ocr-vision.js     (CV theme/provider detection, floating pill & chevron masking,
 *                         2.45x chroma-boosted preprocessing, RGB/HSV word-box color tagging)
 *   2. Persistent Tesseract.js Worker (local-first offline + SW-cached CDN, word bbox extraction)
 *   3. ocr-layout.js     (Header anchor calibration, persistent layout memory, coordinate X-band mapping)
 *   4. ocr-validator.js  (Cricket-specific SR/ER/6-ball-over repair, cross-validation, multi-SS overlap merge)
 *
 * Privacy & Zero Storage: Screenshots are processed strictly in RAM and discarded immediately.
 */

import {
    decodeImageFile,
    analyzeImageVisualProfile,
    buildEnhancedOcrCanvas,
    classifyWordBoxColor
} from './ocr-vision.js';

import {
    LayoutMemoryStore,
    extractStructuredScorecardFromLayout
} from './ocr-layout.js';

import {
    mergeAndValidateExtractions
} from './ocr-validator.js';

const layoutStore = new LayoutMemoryStore();
let scriptLoadPromise = null;
let reusableWorkerPromise = null;

function loadScriptSequential(urls) {
    return new Promise((resolve, reject) => {
        let idx = 0;
        const tryNext = () => {
            if (idx >= urls.length) {
                reject(new Error('Offline OCR script unavailable — connect once online so Service Worker can cache Tesseract.js'));
                return;
            }
            const sc = document.createElement('script');
            sc.src = urls[idx++];
            sc.async = true;
            sc.onload = () => resolve(true);
            sc.onerror = () => {
                sc.remove();
                tryNext();
            };
            document.head.appendChild(sc);
        };
        tryNext();
    });
}

export async function ensureTesseractLoaded() {
    if (window.Tesseract) return window.Tesseract;
    if (scriptLoadPromise) return scriptLoadPromise;

    scriptLoadPromise = (async () => {
        await loadScriptSequential([
            './tesseract.min.js',
            'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
            'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js',
            'https://cdn.jsdelivr.net/npm/tesseract.js@4/dist/tesseract.min.js'
        ]);
        if (!window.Tesseract) throw new Error('Tesseract global unavailable after script load');
        return window.Tesseract;
    })().catch(err => {
        scriptLoadPromise = null;
        throw err;
    });
    return scriptLoadPromise;
}

let activeProgressCallback = null;

async function getReusableWorker() {
    if (reusableWorkerPromise) return reusableWorkerPromise;

    reusableWorkerPromise = (async () => {
        const T = await ensureTesseractLoaded();
        if (typeof T.createWorker !== 'function') {
            return { api: 'recognize', T };
        }
        try {
            // Tesseract.js v5 API
            const worker = await T.createWorker('eng', 1, {
                logger: (m) => {
                    if (m?.status === 'recognizing text' && typeof m.progress === 'number' && typeof activeProgressCallback === 'function') {
                        activeProgressCallback(Math.round(m.progress * 100));
                    }
                }
            });
            try {
                await worker.setParameters({
                    tessedit_pageseg_mode: '6', // Uniform block of text (best for scorecard tables)
                    preserve_interword_spaces: '1'
                });
            } catch (e) {}
            return { api: 'v5', worker, T };
        } catch (v5Err) {
            // Tesseract.js v4 fallback API
            const worker = await T.createWorker({
                logger: (m) => {
                    if (m?.status === 'recognizing text' && typeof m.progress === 'number' && typeof activeProgressCallback === 'function') {
                        activeProgressCallback(Math.round(m.progress * 100));
                    }
                }
            });
            await worker.loadLanguage('eng');
            await worker.initialize('eng');
            try {
                await worker.setParameters({ tessedit_pageseg_mode: '6' });
            } catch (e) {}
            return { api: 'v4', worker, T };
        }
    })().catch(err => {
        reusableWorkerPromise = null;
        throw err;
    });
    return reusableWorkerPromise;
}

/**
 * Extracts normalized word bounding boxes from Tesseract.js v5 (`blocks`) or v4 (`words`/`lines`).
 */
export function extractWordBoxesFromTesseractData(data, canvasW, canvasH) {
    const out = [];
    const safeW = Math.max(1, canvasW);
    const safeH = Math.max(1, canvasH);

    const pushWord = (w) => {
        const txt = String(w?.text || '').trim();
        const bb = w?.bbox;
        if (!txt || !bb) return;
        const nx0 = Math.max(0, Math.min(1, bb.x0 / safeW));
        const ny0 = Math.max(0, Math.min(1, bb.y0 / safeH));
        const nx1 = Math.max(nx0 + 0.001, Math.min(1, bb.x1 / safeW));
        const ny1 = Math.max(ny0 + 0.001, Math.min(1, bb.y1 / safeH));
        out.push({
            text: txt,
            conf: Number.isFinite(w.confidence) ? w.confidence : 80,
            nx0,
            ny0,
            nx1,
            ny1,
            nxc: (nx0 + nx1) * 0.5,
            nyc: (ny0 + ny1) * 0.5
        });
    };

    // Priority 1: Tesseract.js v5 `blocks` tree
    if (Array.isArray(data?.blocks) && data.blocks.length > 0) {
        for (const blk of data.blocks) {
            for (const para of (blk.paragraphs || [])) {
                for (const line of (para.lines || [])) {
                    for (const word of (line.words || [])) {
                        pushWord(word);
                    }
                }
            }
        }
    }

    // Priority 2: Tesseract.js v4 `words` flat array
    if (out.length === 0 && Array.isArray(data?.words) && data.words.length > 0) {
        for (const word of data.words) {
            pushWord(word);
        }
    }

    // Priority 3: `lines` fallback
    if (out.length === 0 && Array.isArray(data?.lines) && data.lines.length > 0) {
        for (const line of data.lines) {
            for (const word of (line.words || [])) {
                pushWord(word);
            }
        }
    }

    return out;
}

/**
 * Processes a single image File through the full V95 CV -> OCR -> HSV -> Layout pipeline.
 */
async function scanSingleScreenshotFile(file, options = {}) {
    const { scanMode = 'auto', onProgress = null } = options;
    const source = await decodeImageFile(file);

    const origCanvas = document.createElement('canvas');
    let enhCanvas = null;

    try {
        const srcW = source.width || source.naturalWidth || 0;
        const srcH = source.height || source.naturalHeight || 0;
        if (!srcW || !srcH) throw new Error('Invalid image dimensions');

        // Keep original colour canvas capped at 1080px wide for fast HSV sampling & low mobile RAM
        const origScale = srcW > 1080 ? (1080 / srcW) : 1;
        origCanvas.width = Math.max(1, Math.round(srcW * origScale));
        origCanvas.height = Math.max(1, Math.round(srcH * origScale));
        const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
        origCtx.drawImage(source, 0, 0, origCanvas.width, origCanvas.height);

        const origImageData = origCtx.getImageData(0, 0, origCanvas.width, origCanvas.height);
        const visualProfile = analyzeImageVisualProfile(origImageData);

        const enhanced = buildEnhancedOcrCanvas(origCanvas, visualProfile);
        enhCanvas = enhanced.canvas;

        const handle = await getReusableWorker();
        activeProgressCallback = onProgress;

        let res;
        if (handle.api === 'v5') {
            res = await handle.worker.recognize(enhCanvas, {}, { text: true, blocks: true });
        } else if (handle.api === 'v4') {
            res = await handle.worker.recognize(enhCanvas);
        } else {
            res = await handle.T.recognize(enhCanvas, 'eng');
        }
        activeProgressCallback = null;

        const wordBoxes = extractWordBoxesFromTesseractData(res?.data, enhanced.width, enhanced.height);

        // Attach RGB/HSV colour semantic tags sampled from the ORIGINAL colour canvas!
        for (const wb of wordBoxes) {
            wb.color = classifyWordBoxColor(origImageData, wb, visualProfile);
        }

        const extracted = extractStructuredScorecardFromLayout(wordBoxes, visualProfile, layoutStore, { scanMode });
        return {
            ...extracted,
            wordCount: wordBoxes.length,
            visualProfile: {
                provider: visualProfile.provider,
                theme: visualProfile.theme,
                aspectBucket: visualProfile.aspectBucket,
                bgLum: visualProfile.bgLum,
                floatingPillDetected: !!visualProfile.floatingPillBox,
                crexNotOutBarsCount: visualProfile.crexNotOutBars.length
            }
        };
    } finally {
        activeProgressCallback = null;
        if (typeof source?.close === 'function') source.close();
        origCanvas.width = origCanvas.height = 0;
        if (enhCanvas) enhCanvas.width = enhCanvas.height = 0;
    }
}

/**
 * Public entry point for PitchStats Pro PWA:
 * Scans 1 or more Cricbuzz/CREX scorecard screenshots completely offline in RAM,
 * merges overlapping frames in exact order, repairs OCR errors mathematically,
 * and returns a fully validated extraction bundle.
 */
export async function scanScorecardScreenshots(files, options = {}) {
    const {
        scanMode = 'auto',
        existingBatKeys = new Set(),
        existingBowlKeys = new Set(),
        onStatus = null
    } = options;

    const list = Array.from(files || []);
    if (!list.length) {
        throw new Error('No screenshot files selected');
    }

    if (typeof onStatus === 'function') onStatus('Initializing offline V95 Vision + OCR engine...');
    await getReusableWorker();

    const frames = [];
    for (let i = 0; i < list.length; i++) {
        if (typeof onStatus === 'function') {
            onStatus(`Scanning SS ${i + 1}/${list.length} (CV + HSV + Coordinate Mapping)...`);
        }
        const frame = await scanSingleScreenshotFile(list[i], {
            scanMode,
            onProgress: (pct) => {
                if (typeof onStatus === 'function') {
                    onStatus(`SS ${i + 1}/${list.length} • OCR ${pct}%`);
                }
            }
        });
        frames.push(frame);
    }

    const merged = mergeAndValidateExtractions(frames, existingBatKeys, existingBowlKeys);
    const primaryProfile = frames[0]?.visualProfile || {};
    const layoutCalibratedCount = frames.reduce((s, f) => s + (f.calibratedHeaders || 0), 0);

    return {
        ...merged,
        framesCount: frames.length,
        primaryProfile,
        layoutCalibratedCount,
        layoutMemory: layoutStore.getLayout(primaryProfile.provider, primaryProfile.aspectBucket)
    };
}

export function getOcrLayoutMemorySummary() {
    return {
        cricbuzzDark: layoutStore.getLayout('cricbuzz-dark', 'tall_20_9'),
        cricbuzzLight: layoutStore.getLayout('cricbuzz-light', 'tall_20_9'),
        crexLight: layoutStore.getLayout('crex-light', 'tall_20_9')
    };
}
