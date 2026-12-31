/**
 * PitchStats Pro V98 — Lossless Full-Res Offline OCR Engine Orchestrator (Addendum v3)
 *
 * Implements:
 * - Full native resolution decode (NEVER downscales original pixels, NEVER JPEG re-encodes).
 * - Low-res copy ONLY for layout/HSV profiling; all OCR strips & cell crops cut from ORIGINAL pixels.
 * - Upward-only enhancement (upscales 2x-3x when width < 1080 or digit height < 28px; native 1.0x >= 1080px).
 * - Very tall images (> 4000px) split into overlapping lossless strips.
 * - Targeted full-resolution cropped FOW fallback (`refineFowFromOriginalCrop`) to guarantee all 7 FOW rows survive.
 * - Per-cell cropped digits-only OCR on CREX Session Table Pass cells.
 * - Mode-aware retry early-exit (never exits early when requested mode is incomplete).
 * - Returns `qualityReport: { originalWidth, originalHeight, scaleFactor, passesUsed, downscaled: false }`.
 */

import {
    decodeImageFile,
    buildLayoutProbeImageData,
    analyzeImageVisualProfile,
    buildFullResOcrStrips,
    buildCroppedRegionCanvas,
    classifyWordBoxColor,
    probeRowChevronDirection
} from './ocr-vision.js?v=127';

import {
    extractStructuredScorecardFromLayout,
    clusterWordsIntoRows,
    PAGE_TYPES,
    parseExtrasRow
} from './ocr-layout.js?v=127';

import { parseFallOfWicketRow } from './ocr-fow-engine.js?v=127';
import { mergeAndValidateExtractions } from './ocr-validator.js?v=136';
import { scanScreenshotWithGeminiApi, testGeminiApiKey, hasGeminiApiKey, getSavedGeminiApiKey, setSavedGeminiApiKey, clearSavedGeminiApiKey, clearGeminiCaches } from './ocr-gemini.js?v=127';
export { testGeminiApiKey, hasGeminiApiKey, getSavedGeminiApiKey, setSavedGeminiApiKey, clearSavedGeminiApiKey, clearGeminiCaches };
import { learnFromGeminiFrame, learnLayoutPriors, applyLearnedCorrectionsToFrame, learnFromUserSave, getOcrBrainSummary, resetOcrBrain } from './ocr-learner.js?v=127';
export { learnFromUserSave, getOcrBrainSummary, resetOcrBrain };

let scriptLoadPromise = null;
let workerReadyPromise = null;
let scanQueue = Promise.resolve();

const RETRY_STRATEGIES = [
    'native_chroma_invert',
    'upscale_sharpen_high',
    'adaptive_binarize'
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

export function warmupOcrEngine() {
    if (workerReadyPromise) return workerReadyPromise;

    workerReadyPromise = (async () => {
        const T = await ensureTesseractLoaded();
        if (typeof T.createWorker !== 'function') return { api: 'recognize', T };
        try {
            const worker = await T.createWorker('eng', 1);
            try { await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' }); } catch (e) {}
            return { api: 'v5', worker, T };
        } catch (v5Err) {
            const worker = await T.createWorker();
            await worker.loadLanguage('eng');
            await worker.initialize('eng');
            try { await worker.setParameters({ tessedit_pageseg_mode: '6' }); } catch (e) {}
            return { api: 'v4', worker, T };
        }
    })().catch(err => {
        workerReadyPromise = null;
        throw err;
    });

    return workerReadyPromise;
}

export function extractWordBoxesFromStrip(data, strip) {
    const out = [];
    const safeW = Math.max(1, strip.width);
    const safeH = Math.max(1, strip.height);
    const nySpan = strip.normY1 - strip.normY0;

    const pushWord = (w) => {
        const txt = String(w?.text || '').trim();
        const bb = w?.bbox;
        if (!txt || !bb) return;
        const nx0 = Math.max(0, Math.min(1, bb.x0 / safeW));
        const nx1 = Math.max(nx0 + 0.001, Math.min(1, bb.x1 / safeW));
        const ny0 = Math.max(0, Math.min(1, strip.normY0 + (bb.y0 / safeH) * nySpan));
        const ny1 = Math.max(ny0 + 0.001, Math.min(1, strip.normY0 + (bb.y1 / safeH) * nySpan));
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

async function runSingleRecognize(handle, canvas) {
    if (handle.api === 'v5') return handle.worker.recognize(canvas, {}, { text: true, blocks: true });
    if (handle.api === 'v4') return handle.worker.recognize(canvas);
    return handle.T.recognize(canvas, 'eng');
}

function scoreExtractionForMode(ext, scanMode) {
    if (!ext) return -1;
    if (ext.unsupported) return 10;
    if (scanMode === 'bat') return (ext.batters?.length || 0) * 14 + (ext.extras ? 4 : 0);
    if (scanMode === 'bowl') return (ext.bowlers?.length || 0) * 14;
    if (scanMode === 'session') return ((ext.sessionTablesByInnings?.[1]?.length || 0) + (ext.sessionTablesByInnings?.[2]?.length || 0)) * 15;
    if (scanMode === 'fow') return (ext.fow?.length || 0) * 15;
    // Auto
    return (ext.batters?.length || 0) * 8 +
        (ext.bowlers?.length || 0) * 10 +
        (ext.fow?.length || 0) * 12 +
        ((ext.sessionTablesByInnings?.[1]?.length || 0) + (ext.sessionTablesByInnings?.[2]?.length || 0)) * 12 +
        (ext.matchResult?.winner ? 6 : 0);
}

/**
 * Mode-aware early exit check: NEVER exits early if FOW is visible & missing wickets,
 * or if the requested single-section mode found 0 rows!
 */
function shouldEarlyExit(ext, scanMode) {
    if (!ext) return false;
    if (ext.unsupported) return true;

    const hdrWkts = ext.totalMeta?.wkts ?? ext.inningsScoreHeader?.[ext.activeInnings || 1]?.wickets ?? null;
    if (scanMode === 'fow') {
        if (!ext.fow?.length) return false;
        return hdrWkts !== null ? ext.fow.length >= hdrWkts : ext.fow.length >= 6;
    }
    if (scanMode === 'session') {
        const cnt = (ext.sessionTablesByInnings?.[1]?.length || 0) + (ext.sessionTablesByInnings?.[2]?.length || 0);
        return cnt >= 3;
    }
    if (scanMode === 'bat') return (ext.batters?.length || 0) >= 3;
    if (scanMode === 'bowl') return (ext.bowlers?.length || 0) >= 3;

    // Auto: if FOW section is present on this screen and fewer FOW rows than header wickets were read, keep refining!
    if (ext.fowSectionBox && hdrWkts !== null && (ext.fow?.length || 0) < hdrWkts) {
        return false;
    }
    return scoreExtractionForMode(ext, 'auto') >= 30;
}

/**
 * Targeted lossless crop directly from ORIGINAL pixels for CREX Session Table Pass cells (PSM 7, digits only).
 */
async function refineSessionPassCells(handle, source, visualProfile, extracted) {
    if (extracted?.pageType !== PAGE_TYPES.SUMMARY_SESSION || !handle?.worker) return;
    const passX = extracted.activeSessionCols?.pass || 0.922;

    try {
        await handle.worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' });
        for (const innNo of [1, 2]) {
            for (const sRow of (extracted.sessionTablesByInnings?.[innNo] || [])) {
                if (sRow.ny0 == null || sRow.ny1 == null) continue;
                if (sRow.pass != null && (sRow.confidence || 0) >= 90) continue;
                const cellBox = {
                    nx0: Math.max(0.84, passX - 0.06),
                    nx1: Math.min(0.98, passX + 0.06),
                    ny0: Math.max(0.05, sRow.ny0 - 0.010),
                    ny1: Math.min(0.96, sRow.ny1 + 0.010)
                };
                const { canvas } = buildCroppedRegionCanvas(source, cellBox, visualProfile.isDark, 2.2);
                try {
                    const cellRes = await handle.worker.recognize(canvas);
                    const digits = String(cellRes?.data?.text || '').replace(/[^0-9]/g, '');
                    if (/^\d{1,3}$/.test(digits)) {
                        const val = parseInt(digits, 10);
                        if (val >= 0 && val <= 450) { sRow.pass = val; sRow.confidence = Math.max(sRow.confidence || 0, 94); }
                    }
                } finally {
                    canvas.width = canvas.height = 0;
                }
            }
        }
    } catch (e) {
    } finally {
        try { await handle.worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' }); } catch (e) {}
    }
}

/**
 * Targeted full-resolution FOW table crop from ORIGINAL pixels whenever FOW is incomplete!
 * Guarantees low-contrast grey right-aligned overs (0.4, 6.4, 9.3, 11.2, 14.1, 14.2, 14.5) are all captured!
 */
/**
 * Targeted 2.2x lossless crop directly from ORIGINAL pixels for the Extras line whenever missed or breakdown mismatched!
 */
async function refineExtrasFromOriginalCrop(handle, source, visualProfile, extracted) {
    if (!extracted?.extrasRowBox || !handle?.worker) return;
    const cropBox = {
        nx0: 0.02,
        nx1: 0.98,
        ny0: extracted.extrasRowBox.ny0,
        ny1: extracted.extrasRowBox.ny1
    };
    if (cropBox.ny1 - cropBox.ny0 < 0.01) return;
    const { canvas } = buildCroppedRegionCanvas(source, cropBox, visualProfile.isDark, 2.4);
    try {
        await handle.worker.setParameters({ tessedit_pageseg_mode: '7' });
        const res = await runSingleRecognize(handle, canvas);
        const lineText = String(res?.data?.text || '').replace(/\s+/g, ' ').trim();
        const parsed = parseExtrasRow(lineText);
        if (parsed && (!extracted.extras || parsed.partsValid)) {
            extracted.extras = parsed;
        }
    } catch (e) {
    } finally {
        try { await handle.worker.setParameters({ tessedit_pageseg_mode: '6' }); } catch (e) {}
        canvas.width = canvas.height = 0;
    }
}

async function refineFowFromOriginalCrop(handle, source, visualProfile, extracted) {
    if (!extracted?.fowSectionBox || !handle?.worker) return;
    const hdrWkts = extracted.totalMeta?.wkts ?? extracted.inningsScoreHeader?.[extracted.activeInnings || 1]?.wickets ?? null;
    if (hdrWkts !== null && (extracted.fow?.length || 0) >= hdrWkts) return;

    const cropBox = {
        nx0: 0.02,
        nx1: 0.955, // cleanly excludes chevron at 0.96 while keeping all Over digits (~0.926)!
        ny0: Math.max(visualProfile.stickyBottomY || 0.14, extracted.fowSectionBox.ny0 - 0.01),
        ny1: Math.min(visualProfile.gestureTopY || 0.968, extracted.fowSectionBox.ny1)
    };
    if (cropBox.ny1 - cropBox.ny0 < 0.06) return;

    const { canvas, pad, drawW, drawH } = buildCroppedRegionCanvas(source, cropBox, visualProfile.isDark, 2.2);
    try {
        const res = await runSingleRecognize(handle, canvas);
        const rawWords = extractWordBoxesFromStrip(res?.data, {
            width: canvas.width,
            height: canvas.height,
            normY0: 0,
            normY1: 1
        });

        // Map cropped pixel coordinates back into full-image normalized coordinates
        const mappedWords = rawWords.map(w => {
            const localX0 = ((w.nx0 * canvas.width) - pad) / drawW;
            const localX1 = ((w.nx1 * canvas.width) - pad) / drawW;
            const localY0 = ((w.ny0 * canvas.height) - pad) / drawH;
            const localY1 = ((w.ny1 * canvas.height) - pad) / drawH;
            const nx0 = Math.max(0, Math.min(1, cropBox.nx0 + localX0 * (cropBox.nx1 - cropBox.nx0)));
            const nx1 = Math.max(nx0 + 0.001, Math.min(1, cropBox.nx0 + localX1 * (cropBox.nx1 - cropBox.nx0)));
            const ny0 = Math.max(0, Math.min(1, cropBox.ny0 + localY0 * (cropBox.ny1 - cropBox.ny0)));
            const ny1 = Math.max(ny0 + 0.001, Math.min(1, cropBox.ny0 + localY1 * (cropBox.ny1 - cropBox.ny0)));
            return { text: w.text, conf: w.conf, nx0, ny0, nx1, ny1, nxc: (nx0 + nx1) * 0.5, nyc: (ny0 + ny1) * 0.5 };
        });

        const cropRows = clusterWordsIntoRows(mappedWords, visualProfile);
        const existingWkts = new Set((extracted.fow || []).map(f => f.wicket));
        for (const r of cropRows) {
            if (/^partnerships?\b/i.test(r.text)) break;
            const ev = parseFallOfWicketRow(r, { provider: visualProfile.provider, inConfirmedFowSection: true });
            if (ev && !existingWkts.has(ev.wicket)) {
                extracted.fow.push(ev);
                existingWkts.add(ev.wicket);
                extracted.fowStageLog?.parsedFowRows?.push({ wicket: ev.wicket, score: ev.score, over: ev.over, overNumber: ev.overNumber, phase: ev.phase, batsman: ev.batsman, recoveredBy: 'full_res_fow_crop' });
            }
        }
        extracted.fow.sort((a, b) => a.wicket - b.wicket);
    } catch (e) {
    } finally {
        canvas.width = canvas.height = 0;
    }
}

async function scanSingleScreenshotFile(file, options = {}) {
    const { scanMode = 'auto', targetInnings = 1, targetTeam = '', matchTeams = null, onStatus = null, fileIndex = 0, totalFiles = 1 } = options;
    const stageLogs = [];
    let source = null;

    const logStage = (stage, t0, error = null) => {
        stageLogs.push({ stage, durationMs: Math.round(nowMs() - t0), error: error ? String(error?.message || error) : null });
    };

    try {
        // Stage 1: FULL NATIVE resolution decode (ZERO downscaling!)
        const tDecode = nowMs();
        source = await decodeImageFile(file);
        const { imageData: probeImageData, originalWidth, originalHeight } = buildLayoutProbeImageData(source);
        logStage('decode_full_res', tDecode);

        // Stage 2: Visual / HSV / Sticky-Zone / AI Recap profiling on low-res probe ONLY
        const tProfile = nowMs();
        const visualProfile = analyzeImageVisualProfile(probeImageData, originalWidth, originalHeight);
        logStage('visual_profile', tProfile);

        // Stage 3: Ensure warmed worker ready
        const tWorker = nowMs();
        const handle = await warmupOcrEngine();
        logStage('worker_ready', tWorker);

        // Stage 4: Lossless full-res / upward-only OCR passes (up to 3)
        let bestExtraction = null;
        let bestScore = -1;
        let passesUsed = 0;
        let finalScaleFactor = 1.0;
        let lastPassError = null;

        for (let passIdx = 0; passIdx < RETRY_STRATEGIES.length; passIdx++) {
            const strategy = RETRY_STRATEGIES[passIdx];
            passesUsed++;
            if (typeof onStatus === 'function') {
                onStatus(`SS ${fileIndex + 1}/${totalFiles} (${originalWidth}×${originalHeight}) • Pass ${passIdx + 1}/${RETRY_STRATEGIES.length}`);
            }

            const tPass = nowMs();
            const stripBundle = buildFullResOcrStrips(source, visualProfile, strategy);
            finalScaleFactor = stripBundle.scaleFactor;

            try {
                const allWords = [];
                for (const strip of stripBundle.strips) {
                    const res = await runSingleRecognize(handle, strip.canvas);
                    const stripWords = extractWordBoxesFromStrip(res?.data, strip);
                    for (const wb of stripWords) {
                        wb.color = classifyWordBoxColor(probeImageData, wb, visualProfile);
                        allWords.push(wb);
                    }
                }

                const extracted = extractStructuredScorecardFromLayout(allWords, visualProfile, { scanMode, targetInnings, targetTeam, matchTeams, probeChevronDir: (nyc) => probeRowChevronDirection(probeImageData, nyc) });

                if ((scanMode === 'auto' || scanMode === 'session') && extracted.pageType === PAGE_TYPES.SUMMARY_SESSION) {
                    await refineSessionPassCells(handle, source, visualProfile, extracted);
                }
                if ((scanMode === 'auto' || scanMode === 'bat') && extracted.extrasRowBox && (!extracted.extras || !extracted.extras.partsValid)) {
                    await refineExtrasFromOriginalCrop(handle, source, visualProfile, extracted);
                }
                if ((scanMode === 'auto' || scanMode === 'fow') && extracted.fowSectionBox) {
                    await refineFowFromOriginalCrop(handle, source, visualProfile, extracted);
                }

                const sc = scoreExtractionForMode(extracted, scanMode);
                logStage(`ocr_pass_${passIdx + 1}_${strategy}`, tPass);

                if (sc > bestScore) {
                    bestScore = sc;
                    bestExtraction = { ...extracted, strategyUsed: strategy, wordCount: allWords.length };
                }

                if (shouldEarlyExit(extracted, scanMode)) {
                    break;
                }
            } catch (passErr) {
                logStage(`ocr_pass_${passIdx + 1}_${strategy}`, tPass, passErr);
                lastPassError = String(passErr?.message || passErr);
            } finally {
                for (const strip of stripBundle.strips) {
                    strip.canvas.width = strip.canvas.height = 0;
                }
            }
        }

        const qualityReport = {
            originalWidth,
            originalHeight,
            scaleFactor: finalScaleFactor,
            passesUsed,
            strategyUsed: bestExtraction?.strategyUsed || RETRY_STRATEGIES[0],
            downscaled: false
        };

        if (!bestExtraction) {
            return {
                provider: visualProfile.provider, theme: visualProfile.theme, scanMode,
                pageType: 'error', unsupported: false,
                batters: [], bowlers: [], fow: [],
                sessionTablesByInnings: { 1: [], 2: [] }, inningsScoreHeader: {},
                warnings: [lastPassError ? `Offline OCR error: ${lastPassError}` : 'All 3 OCR passes produced no recognizable scorecard data.'],
                qualityReport, stageLogs, visualProfile
            };
        }

        return {
            ...bestExtraction,
            qualityReport,
            stageLogs,
            visualProfile: {
                provider: visualProfile.provider,
                theme: visualProfile.theme,
                aspectBucket: visualProfile.aspectBucket,
                activeInnings: visualProfile.activeInnings,
                stickyBottomY: visualProfile.stickyBottomY,
                trophySide: visualProfile.trophySide,
                hasSessionPassColors: visualProfile.hasSessionPassColors,
                discussBubbleDetected: !!visualProfile.discussBubbleBox,
                aiRecapDetected: !!visualProfile.aiRecapBox,
                bgLum: visualProfile.bgLum
            }
        };
    } catch (fatalErr) {
        stageLogs.push({ stage: 'scan_frame', durationMs: 0, error: String(fatalErr?.message || fatalErr) });
        return {
            provider: 'unknown', theme: 'dark', scanMode,
            pageType: 'error', unsupported: false,
            batters: [], bowlers: [], fow: [],
            sessionTablesByInnings: { 1: [], 2: [] }, inningsScoreHeader: {},
            warnings: [`Frame error: ${fatalErr?.message || fatalErr}`],
            qualityReport: { originalWidth: 0, originalHeight: 0, scaleFactor: 1, passesUsed: 0, downscaled: false },
            stageLogs
        };
    } finally {
        // Release native bitmap immediately ("SS discarded from RAM")
        if (typeof source?.close === 'function') source.close();
        source = null;
    }
}

export function scanScorecardScreenshots(files, options = {}) {
    const runTask = async () => {
        const {
            scanMode = 'auto',
            targetInnings = 1,
            format = 'T20',
            targetTeam = '',
            matchTeams = null,
            existingMatchMeta = null,
            existingSquadMeta = null,
            existingBatKeys = new Set(),
            existingBowlKeys = new Set(),
            existingBatKeysByInn = null,
            existingBowlKeysByInn = null,
            existingBatRows = [],
            existingBowlRows = [],
            existingBatRowsByInn = null,
            existingBowlRowsByInn = null,
            resolvePlayerId = null,
            resolvePlayerProfile = null,
            knownPlayerNames = [],
            onStatus = null,
            signal = null
        } = options;

        const list = Array.from(files || []);
        if (!list.length) {
            return {
                scanMode, unsupported: false, sectionNotFound: false,
                batters: [], updatedBatters: [], bowlers: [], updatedBowlers: [],
                allBatters: [], allBowlers: [], fow: [],
                warnings: ['No screenshot files selected'], checks: [], repairs: [], dedupeLog: [],
                qualityReport: null, stageLogs: [{ stage: 'input', durationMs: 0, error: 'No files selected' }]
            };
        }

        const frames = [];
        const allStageLogs = [];
        const apiErrors = [];
        let geminiFrames = 0;
        let learnedNewPlayers = 0;

        // V120 API-ONLY MODE: Offline Tesseract OCR is disabled; Self-Learning Brain stays active!
        if (!hasGeminiApiKey()) {
            return {
                scanMode,
                scanModeLabel: 'API Key Required',
                engineUsed: 'api_blocked',
                apiFallbackReason: 'Gemini API Key not set — tap "🔑 Add AI Key" to paste your key (Offline OCR is disabled).',
                unsupported: false,
                sectionNotFound: false,
                batters: [], updatedBatters: [], bowlers: [], updatedBowlers: [],
                allBatters: [], allBowlers: [], fow: [],
                warnings: ['Gemini API Key not set — tap "🔑 Add AI Key" to paste your key.'],
                checks: [], repairs: [], dedupeLog: [],
                qualityReport: null,
                stageLogs: [{ stage: 'api_key_check', durationMs: 0, error: 'No Gemini API key' }]
            };
        }

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            return {
                scanMode,
                scanModeLabel: 'Offline (API-Only)',
                engineUsed: 'api_blocked',
                apiFallbackReason: 'Internet connection required — Offline OCR is disabled (API-Only Mode).',
                unsupported: false,
                sectionNotFound: false,
                batters: [], updatedBatters: [], bowlers: [], updatedBowlers: [],
                allBatters: [], allBowlers: [], fow: [],
                warnings: ['Internet connection required — Offline OCR is disabled.'],
                checks: [], repairs: [], dedupeLog: [],
                qualityReport: null,
                stageLogs: [{ stage: 'network_check', durationMs: 0, error: 'Device offline' }]
            };
        }

        if (typeof onStatus === 'function') {
            onStatus(list.length > 1
                ? `Scanning ${list.length} screenshots in parallel via Gemini AI...`
                : 'Gemini AI Vision scanning...');
        }

        const tScanStart = nowMs();
        let wasCancelled = false;
        let lastModelUsed = '';
        let maxPayloadKB = 0;
        let anyHedged = false;
        let totalRetries = 0;

        // Sequential for multi-SS to respect Gemini free-tier RPM limits; hedged race handles single-SS speed
        const BATCH_SIZE = 1;
        const indexedFrames = new Array(list.length);
        for (let start = 0; start < list.length; start += BATCH_SIZE) {
            if (signal?.aborted) { wasCancelled = true; break; }
            const batch = list.slice(start, start + BATCH_SIZE);
            await Promise.all(batch.map(async (file, offset) => {
                const idx = start + offset;
                const apiRes = await scanScreenshotWithGeminiApi(file, {
                    scanMode, targetInnings, targetTeam, matchTeams,
                    signal,
                    onStatus: list.length === 1 ? onStatus : null,
                    fileIndex: idx, totalFiles: list.length
                });
                if (apiRes.cancelled) {
                    wasCancelled = true;
                } else if (apiRes.ok && apiRes.frame) {
                    indexedFrames[idx] = apiRes.frame;
                    geminiFrames++;
                    if (apiRes.modelUsed) lastModelUsed = apiRes.modelUsed;
                    if ((apiRes.payloadKB || 0) > maxPayloadKB) maxPayloadKB = apiRes.payloadKB;
                    if (apiRes.hedged) anyHedged = true;
                    totalRetries += (apiRes.retries || 0);
                    // TEACHER: Self-Learning Brain + Automatic Firebase Cloud Sync stays ACTIVE!
                    const teachRes = learnFromGeminiFrame(apiRes.frame, matchTeams);
                    learnedNewPlayers += (teachRes.newPlayers || 0);
                } else {
                    apiErrors.push(apiRes.fallbackReason || `SS ${idx + 1}: Gemini API failed`);
                }
            }));
        }

        if (wasCancelled && geminiFrames === 0) {
            return {
                cancelled: true,
                scanMode,
                scanModeLabel: 'Cancelled',
                engineUsed: 'cancelled',
                unsupported: false,
                sectionNotFound: false,
                batters: [], updatedBatters: [], bowlers: [], updatedBowlers: [],
                allBatters: [], allBowlers: [], fow: [],
                warnings: [], checks: [], repairs: [], dedupeLog: [],
                qualityReport: null, stageLogs: []
            };
        }

        for (let i = 0; i < indexedFrames.length; i++) {
            const f = indexedFrames[i];
            if (!f) continue;
            frames.push(f);
            if (Array.isArray(f.stageLogs)) {
                allStageLogs.push({ fileIndex: i, fileName: list[i]?.name || `ss_${i + 1}`, stages: f.stageLogs });
            }
        }

        if (frames.length === 0) {
            const errMsg = apiErrors[0] || 'Gemini API scan failed — please check your API key or network.';
            return {
                scanMode,
                scanModeLabel: 'API Scan Failed',
                engineUsed: 'api_error',
                apiFallbackReason: errMsg,
                unsupported: false,
                sectionNotFound: false,
                batters: [], updatedBatters: [], bowlers: [], updatedBowlers: [],
                allBatters: [], allBowlers: [], fow: [],
                warnings: apiErrors.length ? apiErrors : [errMsg],
                checks: [], repairs: [], dedupeLog: [],
                qualityReport: null,
                stageLogs: [{ stage: 'gemini_api', durationMs: 0, error: errMsg }]
            };
        }

        const merged = mergeAndValidateExtractions(frames, existingBatKeys, existingBowlKeys, {
            scanMode, targetInnings, format, matchTeams, existingMatchMeta, existingSquadMeta, existingBatKeysByInn, existingBowlKeysByInn, existingBatRows, existingBowlRows, existingBatRowsByInn, existingBowlRowsByInn, resolvePlayerId, resolvePlayerProfile
        });

        if (apiErrors.length > 0) {
            merged.warnings = [...new Set([...apiErrors, ...(merged.warnings || [])])];
        }

        const primaryProfile = frames[0]?.visualProfile || {};
        const qualityReport = frames[0]?.qualityReport || null;
        return {
            ...merged,
            engineUsed: 'gemini_api',
            apiFallbackReason: apiErrors[0] || null,
            modelUsed: lastModelUsed || primaryProfile.provider || '',
            totalScanMs: Math.round(nowMs() - tScanStart),
            payloadKB: maxPayloadKB,
            hedged: anyHedged,
            retries: totalRetries,
            geminiFrames,
            offlineFrames: 0,
            learnedFixesApplied: 0,
            learnedNewPlayers,
            brainSummary: getOcrBrainSummary(),
            framesCount: frames.length,
            primaryProfile,
            qualityReport,
            frameQualityReports: frames.map(f => f.qualityReport).filter(Boolean),
            stageLogs: allStageLogs
        };
    };

    const queued = scanQueue.then(runTask, runTask);
    scanQueue = queued.catch(() => {});
    return queued;
}
