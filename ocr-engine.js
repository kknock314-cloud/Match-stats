/**
 * PitchStats Pro V97 — Deterministic Offline OCR Engine Orchestrator (Section 5 Reliability)
 *
 * Fixes "fails on 1st upload, works on 2nd/3rd":
 * 1. Pre-warms Tesseract worker once at app start (`warmupOcrEngine()`) and awaits ready before scanning.
 * 2. Serializes all scans through a FIFO queue (`scanQueue`) with isolated per-scan state.
 * 3. Awaits full image decode (`decodeImageFile`) before drawing onto canvas.
 * 4. Automatic 3-pass retry inside ONE user action (`chroma_invert_2x`, `grayscale_invert_3x`,
 *    `adaptive_binarize_2_5x`) — only reports failure after all passes are exhausted.
 * 5. Per-cell cropped digits-only OCR (`refineSessionPassCells`) on CREX Session Tables.
 * 6. Never throws on validation errors; returns structured partial results + per-stage `{ stage, durationMs, error }` logs.
 */

import {
    decodeImageFile,
    analyzeImageVisualProfile,
    buildEnhancedOcrCanvas,
    buildCroppedCellCanvas,
    classifyWordBoxColor
} from './ocr-vision.js';

import {
    extractStructuredScorecardFromLayout,
    PAGE_TYPES
} from './ocr-layout.js';

import {
    mergeAndValidateExtractions
} from './ocr-validator.js';

let scriptLoadPromise = null;
let workerReadyPromise = null;
let scanQueue = Promise.resolve();

const RETRY_STRATEGIES = [
    'chroma_invert_2x',
    'grayscale_invert_3x',
    'adaptive_binarize_2_5x'
];

function nowMs() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
}

function loadScriptSequential(urls) {
    return new Promise((resolve, reject) => {
        let idx = 0;
        const tryNext = () => {
            if (idx >= urls.length) {
                reject(new Error('Offline OCR script unavailable — connect once online so Service Worker caches Tesseract.js'));
                return;
            }
            const sc = document.createElement('script');
            sc.src = urls[idx++];
            sc.async = true;
            sc.onload = () => resolve(true);
            sc.onerror = () => { sc.remove(); tryNext(); };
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

/**
 * Initializes the offline Tesseract worker once and caches the ready promise.
 * Safe to call silently at app boot (`warmupOcrEngine()`) so the 1st upload is warm & instant!
 */
export function warmupOcrEngine() {
    if (workerReadyPromise) return workerReadyPromise;

    workerReadyPromise = (async () => {
        const T = await ensureTesseractLoaded();
        if (typeof T.createWorker !== 'function') {
            return { api: 'recognize', T };
        }
        try {
            const worker = await T.createWorker('eng', 1);
            try {
                await worker.setParameters({
                    tessedit_pageseg_mode: '6',
                    preserve_interword_spaces: '1'
                });
            } catch (e) {}
            return { api: 'v5', worker, T };
        } catch (v5Err) {
            const worker = await T.createWorker();
            await worker.loadLanguage('eng');
            await worker.initialize('eng');
            try {
                await worker.setParameters({ tessedit_pageseg_mode: '6' });
            } catch (e) {}
            return { api: 'v4', worker, T };
        }
    })().catch(err => {
        workerReadyPromise = null;
        throw err;
    });

    return workerReadyPromise;
}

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
            nx0, ny0, nx1, ny1,
            nxc: (nx0 + nx1) * 0.5,
            nyc: (ny0 + ny1) * 0.5
        });
    };

    if (Array.isArray(data?.blocks) && data.blocks.length > 0) {
        for (const blk of data.blocks) {
            for (const para of (blk.paragraphs || [])) {
                for (const line of (para.lines || [])) {
                    for (const word of (line.words || [])) pushWord(word);
                }
            }
        }
    }
    if (out.length === 0 && Array.isArray(data?.words) && data.words.length > 0) {
        for (const word of data.words) pushWord(word);
    }
    if (out.length === 0 && Array.isArray(data?.lines) && data.lines.length > 0) {
        for (const line of data.lines) {
            for (const word of (line.words || [])) pushWord(word);
        }
    }
    return out;
}

function scoreExtractionCompleteness(ext) {
    if (!ext) return -1;
    if (ext.unsupported) return 10;
    let score = 0;
    score += (ext.batters?.length || 0) * 8;
    score += (ext.bowlers?.length || 0) * 10;
    score += (ext.fow?.length || 0) * 10;
    const s1 = ext.sessionTablesByInnings?.[1]?.length || 0;
    const s2 = ext.sessionTablesByInnings?.[2]?.length || 0;
    score += (s1 + s2) * 12;
    if (ext.matchResult?.winner) score += 8;
    if (ext.inningsScoreHeader?.[1] || ext.inningsScoreHeader?.[2] || ext.totalMeta) score += 6;
    return score;
}

/**
 * Per-cell digits-only OCR refinement (PSM 7, whitelist 0-9) for CREX Session Table Pass cells
 * whenever a row's Pass value is low-confidence or missing.
 */
async function refineSessionPassCells(handle, origCanvas, visualProfile, extracted) {
    if (extracted?.pageType !== PAGE_TYPES.SUMMARY_SESSION || !handle?.worker) return;
    const passX = extracted.activeSessionCols?.pass || 0.92;

    try {
        await handle.worker.setParameters({
            tessedit_pageseg_mode: '7',
            tessedit_char_whitelist: '0123456789'
        });

        for (const innNo of [1, 2]) {
            for (const sRow of (extracted.sessionTablesByInnings?.[innNo] || [])) {
                if (sRow.ny0 == null || sRow.ny1 == null) continue;
                if (sRow.pass != null && (sRow.confidence || 0) >= 88) continue;
                const cellBox = {
                    nx0: Math.max(0.82, passX - 0.065),
                    nx1: Math.min(0.99, passX + 0.065),
                    ny0: Math.max(0.05, sRow.ny0 - 0.010),
                    ny1: Math.min(0.97, sRow.ny1 + 0.010)
                };
                const cellCanvas = buildCroppedCellCanvas(origCanvas, cellBox, visualProfile.isDark);
                try {
                    const cellRes = await handle.worker.recognize(cellCanvas);
                    const digits = String(cellRes?.data?.text || '').replace(/[^0-9]/g, '');
                    if (/^\d{1,3}$/.test(digits)) {
                        const val = parseInt(digits, 10);
                        if (val >= 0 && val <= 450) {
                            sRow.pass = val;
                            sRow.confidence = Math.max(sRow.confidence || 0, 93);
                        }
                    }
                } finally {
                    cellCanvas.width = cellCanvas.height = 0;
                }
            }
        }
    } catch (e) {
        // Non-fatal: restore defaults cleanly below
    } finally {
        try {
            await handle.worker.setParameters({
                tessedit_pageseg_mode: '6',
                tessedit_char_whitelist: ''
            });
        } catch (e) {}
    }
}

async function runSingleRecognize(handle, enhCanvas) {
    if (handle.api === 'v5') {
        return handle.worker.recognize(enhCanvas, {}, { text: true, blocks: true });
    }
    if (handle.api === 'v4') {
        return handle.worker.recognize(enhCanvas);
    }
    return handle.T.recognize(enhCanvas, 'eng');
}

/**
 * Scans ONE screenshot with automatic up-to-3-pass retry inside a single user action,
 * isolated per-scan state, and structured stage timing logs `{ stage, durationMs, error }`.
 */
async function scanSingleScreenshotFile(file, options = {}) {
    const { scanMode = 'auto', targetInnings = 1, onStatus = null, fileIndex = 0, totalFiles = 1 } = options;
    const stageLogs = [];
    const origCanvas = document.createElement('canvas');
    let source = null;

    const logStage = (stage, t0, error = null) => {
        stageLogs.push({
            stage,
            durationMs: Math.round(nowMs() - t0),
            error: error ? String(error?.message || error) : null
        });
    };

    try {
        // Stage 1: Guaranteed full image decode
        const tDecode = nowMs();
        source = await decodeImageFile(file);
        const srcW = source.width || source.naturalWidth || 0;
        const srcH = source.height || source.naturalHeight || 0;
        if (!srcW || !srcH) throw new Error('Invalid image dimensions');

        const origScale = srcW > 1080 ? (1080 / srcW) : 1;
        origCanvas.width = Math.max(1, Math.round(srcW * origScale));
        origCanvas.height = Math.max(1, Math.round(srcH * origScale));
        const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
        origCtx.drawImage(source, 0, 0, origCanvas.width, origCanvas.height);
        const origImageData = origCtx.getImageData(0, 0, origCanvas.width, origCanvas.height);
        logStage('decode', tDecode);

        // Stage 2: Visual / HSV / Chrome Profile
        const tProfile = nowMs();
        const visualProfile = analyzeImageVisualProfile(origImageData);
        logStage('visual_profile', tProfile);

        // Stage 3: Ensure warmed worker ready
        const tWorker = nowMs();
        const handle = await warmupOcrEngine();
        logStage('worker_ready', tWorker);

        // Stage 4: Automatic up-to-3-pass deterministic OCR retry
        let bestExtraction = null;
        let bestScore = -1;

        for (let passIdx = 0; passIdx < RETRY_STRATEGIES.length; passIdx++) {
            const strategy = RETRY_STRATEGIES[passIdx];
            if (typeof onStatus === 'function') {
                onStatus(`SS ${fileIndex + 1}/${totalFiles} • Pass ${passIdx + 1}/${RETRY_STRATEGIES.length} (${strategy})`);
            }
            const tPass = nowMs();
            let enhCanvas = null;
            try {
                const enhanced = buildEnhancedOcrCanvas(origCanvas, visualProfile, strategy);
                enhCanvas = enhanced.canvas;
                const res = await runSingleRecognize(handle, enhCanvas);
                const wordBoxes = extractWordBoxesFromTesseractData(res?.data, enhanced.width, enhanced.height);
                for (const wb of wordBoxes) {
                    wb.color = classifyWordBoxColor(origImageData, wb, visualProfile);
                }

                const extracted = extractStructuredScorecardFromLayout(wordBoxes, visualProfile, {
                    scanMode,
                    targetInnings
                });

                if (extracted.pageType === PAGE_TYPES.SUMMARY_SESSION) {
                    await refineSessionPassCells(handle, origCanvas, visualProfile, extracted);
                }

                const sc = scoreExtractionCompleteness(extracted);
                logStage(`ocr_pass_${passIdx + 1}_${strategy}`, tPass);

                if (sc > bestScore) {
                    bestScore = sc;
                    bestExtraction = { ...extracted, strategyUsed: strategy, wordCount: wordBoxes.length };
                }

                // Early exit once we have a solid, unambiguous extraction (or unsupported page)
                if (extracted.unsupported || sc >= 24) {
                    break;
                }
            } catch (passErr) {
                logStage(`ocr_pass_${passIdx + 1}_${strategy}`, tPass, passErr);
            } finally {
                if (enhCanvas) enhCanvas.width = enhCanvas.height = 0;
            }
        }

        if (!bestExtraction) {
            return {
                provider: visualProfile.provider,
                theme: visualProfile.theme,
                pageType: 'error',
                unsupported: false,
                batters: [],
                bowlers: [],
                fow: [],
                sessionTablesByInnings: { 1: [], 2: [] },
                inningsScoreHeader: {},
                warnings: ['All 3 OCR passes produced no recognizable scorecard data.'],
                stageLogs,
                visualProfile
            };
        }

        return {
            ...bestExtraction,
            stageLogs,
            visualProfile: {
                provider: visualProfile.provider,
                theme: visualProfile.theme,
                aspectBucket: visualProfile.aspectBucket,
                activeInnings: visualProfile.activeInnings,
                trophySide: visualProfile.trophySide,
                hasSessionPassColors: visualProfile.hasSessionPassColors,
                discussBubbleDetected: !!visualProfile.discussBubbleBox,
                bgLum: visualProfile.bgLum
            }
        };
    } catch (fatalErr) {
        stageLogs.push({ stage: 'scan_frame', durationMs: 0, error: String(fatalErr?.message || fatalErr) });
        return {
            provider: 'unknown',
            theme: 'dark',
            pageType: 'error',
            unsupported: false,
            batters: [],
            bowlers: [],
            fow: [],
            sessionTablesByInnings: { 1: [], 2: [] },
            inningsScoreHeader: {},
            warnings: [`Frame error: ${fatalErr?.message || fatalErr}`],
            stageLogs
        };
    } finally {
        if (typeof source?.close === 'function') source.close();
        origCanvas.width = origCanvas.height = 0;
    }
}

/**
 * Serialized, queue-isolated public entry point.
 * Never throws on validation errors — always returns a structured result with per-stage logs & needs_review flags.
 */
export function scanScorecardScreenshots(files, options = {}) {
    const runTask = async () => {
        const {
            scanMode = 'auto',
            targetInnings = 1,
            format = 'T20',
            existingBatKeys = new Set(),
            existingBowlKeys = new Set(),
            onStatus = null
        } = options;

        const list = Array.from(files || []);
        if (!list.length) {
            return {
                unsupported: false,
                batters: [],
                bowlers: [],
                allBatters: [],
                allBowlers: [],
                fow: [],
                warnings: ['No screenshot files selected'],
                checks: [],
                repairs: [],
                stageLogs: [{ stage: 'input', durationMs: 0, error: 'No files selected' }]
            };
        }

        if (typeof onStatus === 'function') onStatus('Warming offline V97 OCR worker...');
        await warmupOcrEngine();

        const frames = [];
        const allStageLogs = [];
        for (let i = 0; i < list.length; i++) {
            const frame = await scanSingleScreenshotFile(list[i], {
                scanMode,
                targetInnings,
                onStatus,
                fileIndex: i,
                totalFiles: list.length
            });
            frames.push(frame);
            if (Array.isArray(frame.stageLogs)) {
                allStageLogs.push({ fileIndex: i, fileName: list[i]?.name || `ss_${i + 1}`, stages: frame.stageLogs });
            }
        }

        const merged = mergeAndValidateExtractions(frames, existingBatKeys, existingBowlKeys, {
            targetInnings,
            format
        });

        const primaryProfile = frames[0]?.visualProfile || {};
        return {
            ...merged,
            framesCount: frames.length,
            primaryProfile,
            stageLogs: allStageLogs
        };
    };

    // Strict FIFO serialization: prevents concurrent scans from colliding on the worker!
    const queued = scanQueue.then(runTask, runTask);
    scanQueue = queued.catch(() => {});
    return queued;
}
