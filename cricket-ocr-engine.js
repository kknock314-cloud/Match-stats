/**
 * PitchStats Pro — Advanced Offline-First 11-Stage Cricket OCR Engine
 *
 * Pipeline:
 *  1. Original image analysis (dimensions, theme, contrast, blur)
 *  2. Visual layout, table row band, dark banner & Not-Out bar detection
 *  3. Full-image / overlapping-tile preprocessing (zero destructive cropping)
 *  4. Pass 1 OCR extraction (color-isolated crisp variant) preserving word bboxes
 *  5. Coordinate-aware table, row & column segmentation
 *  6. Visual-vs-extracted completeness gap detection
 *  7. Multi-pass reconciliation (Pass 2 alternate full pass when needed + Pass 3 zoomed row-crop retries)
 *  8. Multi-screenshot deduplication & strict reading-order preservation
 *  9. Cricket-specific semantic & statistical validation (SR, ER, cricket overs, boundaries)
 * 10. Extraction Completeness Report generation (never claims complete if visual rows remain unprocessed)
 * 11. PitchStats Pro Firestore schema mapping
 */

import {
    analyzeImageMetrics,
    computeOptimalScale,
    decodeImageToCanvas,
    detectVisualTableStructure,
    planOverlappingTiles,
    releaseCanvas,
    renderPreprocessedTile,
    renderRowCropCanvas
} from './image-preprocessor.js';
import {
    extractSpatialWords,
    groupWordsIntoLines,
    mapLineToTableColumns,
    parseSpatialScorecard
} from './table-layout-engine.js';
import {
    cleanPlayerName,
    normalizePlayerKey,
    parseDismissal,
    reconcileInningsTotals,
    validateBatterRecord,
    validateBowlerRecord
} from './cricket-validator.js';

const LOCAL_VENDOR_BASE = './vendor/tesseract/';
const REQUIRED_LOCAL_FILES = [
    'tesseract.min.js',
    'worker.min.js',
    'tesseract-core.wasm.js',
    'eng.traineddata.gz'
];

let cachedOfflineStatus = null;
let tesseractLoadPromise = null;
let sharedWorker = null;
let sharedWorkerMode = null;
let activeScanLock = false;

/**
 * Inspect whether the local 100% offline Tesseract WASM + English model assets are bundled.
 */
export async function checkOfflineAssets(forceRecheck = false) {
    if (cachedOfflineStatus && !forceRecheck) return cachedOfflineStatus;

    const missing = [];
    const present = [];
    for (const file of REQUIRED_LOCAL_FILES) {
        const url = `${LOCAL_VENDOR_BASE}${file}`;
        try {
            const resp = await fetch(url, { method: 'HEAD', cache: 'no-store' });
            if (resp.ok) {
                // Guard against tiny placeholder or SPA HTML fallback responses
                const cType = (resp.headers.get('content-type') || '').toLowerCase();
                const cLen = Number(resp.headers.get('content-length') || 0);
                const isHtmlFallback = cType.includes('text/html');
                if (!isHtmlFallback && (cLen === 0 || cLen > 500)) {
                    present.push(file);
                } else {
                    missing.push(file);
                }
            } else {
                missing.push(file);
            }
        } catch (e) {
            missing.push(file);
        }
    }

    cachedOfflineStatus = {
        localReady: missing.length === 0,
        present,
        missing,
        mode: missing.length === 0 ? 'local-offline' : 'missing-local-bundle'
    };
    return cachedOfflineStatus;
}

function loadScriptTag(url) {
    return new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${url}"]`);
        if (existing && window.Tesseract) {
            resolve(window.Tesseract);
            return;
        }
        const sc = document.createElement('script');
        sc.src = url;
        sc.async = true;
        sc.onload = () => {
            if (window.Tesseract) resolve(window.Tesseract);
            else reject(new Error(`Loaded ${url} but window.Tesseract was not defined`));
        };
        sc.onerror = () => reject(new Error(`Failed to load ${url}`));
        document.head.appendChild(sc);
    });
}

/**
 * Load Tesseract.js strictly preferring local ./vendor/tesseract/ offline bundle.
 * If allowOnlineFallback is false (strict offline mode), throws a clear setup message if local assets are missing.
 */
async function ensureTesseractLibrary({ allowOnlineFallback = false } = {}) {
    if (window.Tesseract) {
        const status = await checkOfflineAssets();
        return { T: window.Tesseract, useLocal: status.localReady };
    }
    if (tesseractLoadPromise) return tesseractLoadPromise;

    tesseractLoadPromise = (async () => {
        const status = await checkOfflineAssets(true);
        if (status.localReady) {
            const T = await loadScriptTag(`${LOCAL_VENDOR_BASE}tesseract.min.js`);
            return { T, useLocal: true };
        }

        if (!allowOnlineFallback) {
            throw new Error(
                `Offline OCR assets missing in ./vendor/tesseract/ (${status.missing.join(', ')}). ` +
                `Run scripts/download-offline-ocr-assets.sh (see OFFLINE_SETUP.md) to enable 100% offline scanning.`
            );
        }

        // Optional fallback only when explicitly enabled by user while online
        const cdnUrls = [
            'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
            'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js'
        ];
        for (const u of cdnUrls) {
            try {
                const T = await loadScriptTag(u);
                return { T, useLocal: false };
            } catch (e) {}
        }
        throw new Error('Offline OCR bundle not installed and device is offline.');
    })().catch((err) => {
        tesseractLoadPromise = null;
        throw err;
    });

    return tesseractLoadPromise;
}

/**
 * Reuse a single persistent Tesseract worker to keep mobile RAM stable and avoid freeze/churn.
 */
async function getOrCreateWorker({ allowOnlineFallback = false, onProgress = null } = {}) {
    const { T, useLocal } = await ensureTesseractLibrary({ allowOnlineFallback });
    const targetMode = useLocal ? 'local' : 'cdn';

    if (sharedWorker && sharedWorkerMode === targetMode) {
        return { worker: sharedWorker, useLocal };
    }
    if (sharedWorker) {
        try { await sharedWorker.terminate(); } catch (e) {}
        sharedWorker = null;
    }

    const baseHref = new URL(LOCAL_VENDOR_BASE, window.location.href).href;
    const workerOpts = useLocal
        ? {
            workerPath: `${baseHref}worker.min.js`,
            corePath: baseHref,
            langPath: baseHref,
            gzip: true,
            cacheMethod: 'none',
            logger: (m) => {
                if (m?.status === 'recognizing text' && typeof m.progress === 'number' && onProgress) {
                    onProgress(Math.round(m.progress * 100));
                }
            }
        }
        : {
            logger: (m) => {
                if (m?.status === 'recognizing text' && typeof m.progress === 'number' && onProgress) {
                    onProgress(Math.round(m.progress * 100));
                }
            }
        };

    const worker = await T.createWorker('eng', 1, workerOpts);
    try {
        await worker.setParameters({
            tessedit_pageseg_mode: '6',
            preserve_interword_spaces: '1'
        });
    } catch (e) {}

    sharedWorker = worker;
    sharedWorkerMode = targetMode;
    return { worker, useLocal };
}

export async function terminateOcrWorker() {
    if (sharedWorker) {
        try { await sharedWorker.terminate(); } catch (e) {}
        sharedWorker = null;
        sharedWorkerMode = null;
    }
}

/**
 * Run OCR on a single image across all overlapping tiles for a given preprocessing variant.
 */
async function runVariantAcrossTiles(worker, sourceCanvas, tiles, metrics, visualLayout, variant, onTileProgress) {
    const allWords = [];
    const rawTexts = [];

    for (let t = 0; t < tiles.length; t++) {
        const tile = tiles[t];
        const rendered = renderPreprocessedTile(sourceCanvas, tile, metrics, visualLayout, variant);
        try {
            if (onTileProgress) onTileProgress(t + 1, tiles.length, variant);
            const res = await worker.recognize(rendered.canvas);
            const tileWords = extractSpatialWords(res, rendered);
            for (const w of tileWords) allWords.push(w);
            if (res?.data?.text) rawTexts.push(res.data.text);
        } finally {
            releaseCanvas(rendered.canvas);
        }
    }

    return { words: allWords, rawText: rawTexts.join('\n') };
}

/**
 * Score a validated batter/bowler record so multi-pass reconciliation always picks
 * the mathematically consistent, higher-confidence extraction without blind merging.
 */
function recordQualityScore(rec) {
    if (!rec) return -1;
    let score = rec.confidenceScore || 0;
    if (rec.type === 'bat') {
        if (rec.srMatches === true) score += 28;
        else if (rec.srMatches === false) score -= 24;
        if (rec.r !== null && rec.b !== null) score += 10;
        if (rec.dismissedBy || rec.dismissalText) score += 6;
    } else if (rec.type === 'bowl') {
        if (rec.erMatches === true) score += 28;
        else if (rec.erMatches === false) score -= 24;
        if (rec.o !== null && rec.r !== null && rec.w !== null) score += 10;
    }
    score -= (rec.warnings?.length || 0) * 14;
    if (rec.name && rec.name.includes(' ')) score += 5;
    return score;
}

/**
 * Reconcile two spatial parses of the SAME screenshot by vertical Y-overlap (never duplicates!).
 */
function reconcileTwoParses(primary, secondary) {
    const mergeList = (listA, listB) => {
        const merged = [...listA];
        for (const cand of listB) {
            const matchIdx = merged.findIndex(existing => {
                if (existing.bbox && cand.bbox) {
                    const overlap = Math.min(existing.bbox.y1, cand.bbox.y1) - Math.max(existing.bbox.y0, cand.bbox.y0);
                    const minH = Math.max(6, Math.min(existing.bbox.y1 - existing.bbox.y0, cand.bbox.y1 - cand.bbox.y0));
                    if (overlap >= minH * 0.35) return true;
                }
                const kA = normalizePlayerKey(existing.name);
                const kB = normalizePlayerKey(cand.name);
                return kA && kB && kA === kB;
            });

            if (matchIdx === -1) {
                merged.push({ ...cand, recoveredInPass: 'pass2_full' });
            } else if (recordQualityScore(cand) > recordQualityScore(merged[matchIdx]) + 3) {
                const prev = merged[matchIdx];
                merged[matchIdx] = {
                    ...cand,
                    // Preserve dismissal if primary caught it cleanly and secondary missed it
                    dismissedBy: cand.dismissedBy || prev.dismissedBy || '',
                    dismissalText: cand.dismissalText || prev.dismissalText || '',
                    dismissalMode: cand.dismissalText ? cand.dismissalMode : prev.dismissalMode,
                    status: cand.dismissalText ? cand.status : prev.status,
                    recoveredInPass: 'pass2_improved'
                };
            }
        }
        return merged.sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0));
    };

    const batters = mergeList(primary.batters, secondary.batters);
    const bowlers = mergeList(primary.bowlers, secondary.bowlers);

    // Recompute unmatched visual rows against the merged set
    const mergedBoxes = [
        ...primary.tables.map(t => t.bbox),
        ...batters.map(b => b.bbox),
        ...bowlers.map(bw => bw.bbox)
    ].filter(Boolean);

    const remainingUnmatched = (primary.unmatchedVisualRows || []).filter(vr =>
        !mergedBoxes.some(box => !(vr.y1 < box.y0 - 4 || vr.y0 > box.y1 + 4))
    );

    return {
        ...primary,
        batters,
        bowlers,
        inningsTotal: primary.inningsTotal || secondary.inningsTotal,
        extras: primary.extras || secondary.extras,
        unmatchedVisualRows: remainingUnmatched
    };
}

/**
 * Targeted Pass-3 recovery: zoom 3.4x onto an unmatched visual row band (or low/med confidence row)
 * and map its spatial words strictly against the owning table's locked column anchors.
 */
async function attemptRowCropRecovery({
    worker,
    sourceCanvas,
    y0,
    y1,
    nextRowY0,
    tableSpec,
    metrics,
    visualLayout,
    hasNotOutBar = false
}) {
    if (!tableSpec) return null;

    // For batting rows, include dismissal sub-line zone below up to the next visual row (capped cleanly)
    const sublineLimit = tableSpec.type === 'bat'
        ? Math.min(sourceCanvas.height, nextRowY0 ? (nextRowY0 - 2) : (y1 + Math.max(30, (y1 - y0) * 3.0)))
        : y1;

    const variants = ['adaptive_threshold', 'clean_upscaled'];
    let bestRec = null;

    for (const variant of variants) {
        const cropMeta = renderRowCropCanvas(sourceCanvas, y0, sublineLimit, metrics, visualLayout, variant);
        try {
            const res = await worker.recognize(cropMeta.canvas);
            const cropWords = extractSpatialWords(res, cropMeta);
            const cropLines = groupWordsIntoLines(cropWords);
            if (cropLines.length === 0) continue;

            // Main data row is the line overlapping [y0, y1] with the most numeric columns
            let dataLine = null;
            let bestMapped = null;
            for (const ln of cropLines) {
                if (ln.bbox.y0 > y1 + 10) continue;
                const mapped = mapLineToTableColumns(ln, tableSpec);
                if (mapped.filledNumericSlots >= 3 && (!bestMapped || mapped.filledNumericSlots > bestMapped.filledNumericSlots)) {
                    dataLine = ln;
                    bestMapped = mapped;
                }
            }

            if (!dataLine || !bestMapped) continue;
            const nameCheck = cleanPlayerName(bestMapped.rawName);
            if (!nameCheck.isValid) continue;

            let candidate = null;
            if (tableSpec.type === 'bat') {
                // Collect dismissal sub-lines strictly below dataLine inside this row's exclusive crop
                const dismLines = cropLines
                    .filter(ln => ln.bbox.y0 > dataLine.bbox.y1 - 1 && ln.bbox.x0 < tableSpec.nameMaxX)
                    .map(ln => ln.text)
                    .filter(Boolean);
                const stitchedDism = dismLines.join(' ').trim();
                const dInfo = stitchedDism ? parseDismissal(stitchedDism) : null;

                candidate = validateBatterRecord({
                    type: 'bat',
                    tableId: tableSpec.id || 'table_bat',
                    name: nameCheck.name,
                    rawName: bestMapped.rawName,
                    r: bestMapped.values.r,
                    b: bestMapped.values.b,
                    fours: bestMapped.values.fours ?? 0,
                    sixes: bestMapped.values.sixes ?? 0,
                    ocrSR: bestMapped.values.sr,
                    dismissalMode: dInfo ? dInfo.dismissalMode : (hasNotOutBar ? 'not_out' : 'out'),
                    status: dInfo ? dInfo.status : (hasNotOutBar ? 'not_out' : 'out'),
                    runOut: dInfo ? dInfo.runOut : false,
                    retiredHurt: dInfo ? dInfo.retiredHurt : false,
                    dismissedBy: dInfo ? dInfo.bowler : '',
                    dismissalText: dInfo ? dInfo.dismissalText : (hasNotOutBar ? 'not out' : ''),
                    hasNotOutBar,
                    bbox: dataLine.bbox,
                    rawOcrText: bestMapped.rawLineText,
                    ocrConfidence: bestMapped.ocrConfidence,
                    fieldConfidence: bestMapped.fieldConfidence,
                    recoveredInPass: `pass3_${variant}`
                });
            } else {
                candidate = validateBowlerRecord({
                    type: 'bowl',
                    tableId: tableSpec.id || 'table_bowl',
                    name: nameCheck.name,
                    rawName: bestMapped.rawName,
                    o: bestMapped.values.o,
                    rawOvers: bestMapped.values.raw_o ?? bestMapped.values.o,
                    m: bestMapped.values.m ?? 0,
                    r: bestMapped.values.r,
                    w: bestMapped.values.w,
                    ocrER: bestMapped.values.er,
                    wd: bestMapped.values.wd ?? null,
                    nb: bestMapped.values.nb ?? null,
                    bowlType: 'pace',
                    dismissals: [],
                    bbox: dataLine.bbox,
                    rawOcrText: bestMapped.rawLineText,
                    ocrConfidence: bestMapped.ocrConfidence,
                    fieldConfidence: bestMapped.fieldConfidence,
                    recoveredInPass: `pass3_${variant}`
                });
            }

            if (candidate && (!bestRec || recordQualityScore(candidate) > recordQualityScore(bestRec))) {
                bestRec = candidate;
            }
            if (bestRec && bestRec.confidenceTier === 'high' && bestRec.warnings.length === 0) {
                break; // High-confidence math-verified recovery achieved
            }
        } finally {
            releaseCanvas(cropMeta.canvas);
        }
    }

    return bestRec;
}

/**
 * Process a single screenshot through all 11 stages.
 */
async function processSingleScreenshot(file, fileIdx, totalFiles, { worker, scanMode, onStatus }) {
    onStatus?.(`SS ${fileIdx + 1}/${totalFiles} • Stage 1: Analyzing image & layout...`);
    const decoded = await decodeImageToCanvas(file);
    const sourceCanvas = decoded.canvas;

    try {
        const metrics = analyzeImageMetrics(sourceCanvas);
        const visualLayout = detectVisualTableStructure(sourceCanvas, metrics);
        const optScale = computeOptimalScale(metrics.width, metrics.height);
        const tiles = planOverlappingTiles(metrics.width, metrics.height, optScale);

        // Pass 1: Color-Isolated Crisp (best for CREX orange dismissals + sharp digits + dark/light support)
        const pass1 = await runVariantAcrossTiles(
            worker,
            sourceCanvas,
            tiles,
            metrics,
            visualLayout,
            'color_isolated_crisp',
            (tCur, tTot) => onStatus?.(`SS ${fileIdx + 1}/${totalFiles} • Pass 1/3 (tile ${tCur}/${tTot})...`)
        );

        let parsed = parseSpatialScorecard({
            words: pass1.words,
            imageWidth: metrics.width,
            imageHeight: metrics.height,
            visualLayout,
            scanMode
        });

        const passesExecuted = ['pass1_color_isolated_crisp'];

        // Pass 2: Alternate full-image pass if rows were missed, 0 tables detected, or image is blurry
        const needsPass2 = (
            parsed.unmatchedVisualRows.length >= 1 ||
            (parsed.batters.length === 0 && parsed.bowlers.length === 0) ||
            metrics.isBlurry ||
            parsed.batters.some(b => b.needsRetry) ||
            parsed.bowlers.some(bw => bw.needsRetry)
        );

        let pass2RawText = '';
        if (needsPass2) {
            const p2Variant = metrics.isBlurry ? 'adaptive_threshold' : 'clean_upscaled';
            passesExecuted.push(`pass2_${p2Variant}`);
            const pass2 = await runVariantAcrossTiles(
                worker,
                sourceCanvas,
                tiles,
                metrics,
                visualLayout,
                p2Variant,
                (tCur, tTot) => onStatus?.(`SS ${fileIdx + 1}/${totalFiles} • Pass 2/3 verification (${tCur}/${tTot})...`)
            );
            pass2RawText = pass2.rawText;
            const parsed2 = parseSpatialScorecard({
                words: pass2.words,
                imageWidth: metrics.width,
                imageHeight: metrics.height,
                visualLayout,
                scanMode
            });
            parsed = reconcileTwoParses(parsed, parsed2);
        }

        // Pass 3: Targeted 3.4x zoomed row-crop recovery for EVERY remaining unmatched visual row AND medium/low confidence rows
        const tableSpecs = parsed.activeTableSpecs || [];
        const findOwnerSpec = (yVal) => {
            let owner = null;
            for (const sp of tableSpecs) {
                if (sp.bbox.y0 <= yVal + 6) owner = sp;
            }
            return owner || tableSpecs[0] || null;
        };

        const sortedMultiRows = [...(visualLayout.multiColumnRows || [])].sort((a, b) => a.y0 - b.y0);
        const findNextVisualRowY0 = (y1) => {
            const nxt = sortedMultiRows.find(r => r.y0 > y1 + 4);
            return nxt ? nxt.y0 : null;
        };

        const stillUnprocessed = [];
        if (parsed.unmatchedVisualRows.length > 0 && tableSpecs.length > 0) {
            passesExecuted.push('pass3_unmatched_row_crops');
            for (let u = 0; u < parsed.unmatchedVisualRows.length; u++) {
                const ur = parsed.unmatchedVisualRows[u];
                const ownerSpec = findOwnerSpec(ur.y0);
                if (!ownerSpec) {
                    stillUnprocessed.push(ur);
                    continue;
                }
                if ((scanMode === 'bat' && ownerSpec.type === 'bowl') || (scanMode === 'bowl' && ownerSpec.type === 'bat')) {
                    continue; // Intentionally excluded by user's scanMode
                }

                onStatus?.(`SS ${fileIdx + 1}/${totalFiles} • Pass 3: Recovering row ${u + 1}/${parsed.unmatchedVisualRows.length}...`);
                const recovered = await attemptRowCropRecovery({
                    worker,
                    sourceCanvas,
                    y0: ur.y0,
                    y1: ur.y1,
                    nextRowY0: findNextVisualRowY0(ur.y1),
                    tableSpec: ownerSpec,
                    metrics,
                    visualLayout,
                    hasNotOutBar: ur.hasNotOutBar
                });

                if (recovered) {
                    if (recovered.type === 'bat') parsed.batters.push(recovered);
                    else parsed.bowlers.push(recovered);
                } else {
                    stillUnprocessed.push(ur);
                }
            }
        }

        // Targeted Pass 3 retry on any medium/low-confidence or math-mismatched extracted row (max 6 retries per SS for mobile responsiveness)
        const retryTargets = [
            ...parsed.batters.map((rec, idx) => ({ kind: 'bat', idx, rec })),
            ...parsed.bowlers.map((rec, idx) => ({ kind: 'bowl', idx, rec }))
        ].filter(x => x.rec.needsRetry && x.rec.bbox).slice(0, 6);

        if (retryTargets.length > 0 && tableSpecs.length > 0) {
            passesExecuted.push('pass3_low_conf_retries');
            for (let r = 0; r < retryTargets.length; r++) {
                const tgt = retryTargets[r];
                const ownerSpec = findOwnerSpec(tgt.rec.bbox.y0);
                if (!ownerSpec) continue;
                onStatus?.(`SS ${fileIdx + 1}/${totalFiles} • Verifying uncertain row (${tgt.rec.name})...`);
                const retried = await attemptRowCropRecovery({
                    worker,
                    sourceCanvas,
                    y0: tgt.rec.bbox.y0,
                    y1: tgt.rec.bbox.y1,
                    nextRowY0: findNextVisualRowY0(tgt.rec.bbox.y1),
                    tableSpec: ownerSpec,
                    metrics,
                    visualLayout,
                    hasNotOutBar: Boolean(tgt.rec.hasNotOutBar)
                });
                if (retried && recordQualityScore(retried) > recordQualityScore(tgt.rec)) {
                    if (tgt.kind === 'bat') parsed.batters[tgt.idx] = retried;
                    else parsed.bowlers[tgt.idx] = retried;
                }
            }
        }

        // Preserve strict vertical screenshot reading order
        parsed.batters.sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0));
        parsed.bowlers.sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0));

        // Re-link any newly recovered batter dismissals to bowlers
        const dismMap = new Map();
        for (const b of parsed.batters) {
            if (b.dismissedBy) {
                const k = normalizePlayerKey(b.dismissedBy);
                if (k) {
                    if (!dismMap.has(k)) dismMap.set(k, []);
                    dismMap.get(k).push(b.name);
                }
            }
        }
        for (const bw of parsed.bowlers) {
            const k = normalizePlayerKey(bw.name);
            if (k && dismMap.has(k)) {
                bw.dismissals = [...new Set([...(bw.dismissals || []), ...dismMap.get(k)])];
            }
        }

        // Count visible non-header multi-column data rows in this screenshot
        const headerBoxes = parsed.tables.map(t => t.bbox).filter(Boolean);
        const firstTableY0 = headerBoxes.length > 0 ? Math.min(...headerBoxes.map(b => b.y0)) : 0;
        const visualDataRows = (visualLayout.multiColumnRows || []).filter(vr => {
            if (firstTableY0 > 0 && vr.y1 < firstTableY0 - 4) return false;
            const isHeader = headerBoxes.some(hb => !(vr.y1 < hb.y0 - 3 || vr.y0 > hb.y1 + 3));
            return !isHeader;
        });

        return {
            fileName: file?.name || `screenshot_${fileIdx + 1}`,
            metrics,
            passesExecuted,
            tables: parsed.tables,
            batters: parsed.batters,
            bowlers: parsed.bowlers,
            inningsTotal: parsed.inningsTotal,
            extras: parsed.extras,
            detectedVisualDataRows: visualDataRows.length,
            unprocessedRegions: stillUnprocessed,
            notOutBarsDetected: visualLayout.notOutBars.length,
            rawOcrDebug: pass1.rawText + (pass2RawText ? `\n--- PASS 2 ---\n${pass2RawText}` : '')
        };
    } finally {
        releaseCanvas(sourceCanvas);
    }
}

/**
 * Convert validated internal OCR records cleanly into PitchStats Pro's exact Firestore schema.
 */
export function mapToPitchStatsRecords(batters, bowlers, lookupBowlerTypeFn = null) {
    const mappedBatters = batters.map(b => ({
        name: b.name,
        r: Number.isFinite(b.r) ? b.r : 0,
        b: Number.isFinite(b.b) ? b.b : 0,
        fours: Number.isFinite(b.fours) ? b.fours : 0,
        sixes: Number.isFinite(b.sixes) ? b.sixes : 0,
        dismissalMode: b.dismissalMode || 'out',
        status: b.status || 'out',
        ...(b.dismissedBy ? { dismissedBy: b.dismissedBy } : {}),
        ...(b.dismissalText ? { dismissalText: b.dismissalText } : {}),
        ...(b.runOut ? { runOut: true } : {}),
        ...(b.retiredHurt ? { retiredHurt: true } : {}),
        _ocrMeta: {
            confidenceScore: b.confidenceScore,
            confidenceTier: b.confidenceTier,
            warnings: b.warnings || [],
            rawOcrText: b.rawOcrText || '',
            bbox: b.bbox || null,
            recoveredInPass: b.recoveredInPass || 'pass1'
        }
    }));

    const mappedBowlers = bowlers.map(bw => {
        const recorded = typeof lookupBowlerTypeFn === 'function' ? lookupBowlerTypeFn(bw.name) : null;
        return {
            name: bw.name,
            o: Number.isFinite(bw.o) ? bw.o : 0,
            m: Number.isFinite(bw.m) ? bw.m : 0,
            r: Number.isFinite(bw.r) ? bw.r : 0,
            w: Number.isFinite(bw.w) ? bw.w : 0,
            ...(Number.isFinite(bw.wd) ? { wd: bw.wd } : {}),
            ...(Number.isFinite(bw.nb) ? { nb: bw.nb } : {}),
            bowlType: recorded || bw.bowlType || 'pace',
            ...(Array.isArray(bw.dismissals) && bw.dismissals.length ? { dismissals: bw.dismissals } : {}),
            _ocrMeta: {
                confidenceScore: bw.confidenceScore,
                confidenceTier: bw.confidenceTier,
                warnings: bw.warnings || [],
                rawOcrText: bw.rawOcrText || '',
                bbox: bw.bbox || null,
                recoveredInPass: bw.recoveredInPass || 'pass1'
            }
        };
    });

    return { batters: mappedBatters, bowlers: mappedBowlers };
}

/**
 * Master Public Entry Point: Scan 1 or more cricket scorecard screenshots with full validation,
 * multi-screenshot overlap reconciliation, duplicate-execution guard, and Completeness Report.
 */
export async function scanCricketScreenshots(files, options = {}) {
    if (activeScanLock) {
        throw new Error('A scan is already running — please wait for it to finish.');
    }
    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0) {
        throw new Error('No screenshot selected.');
    }

    const {
        scanMode = 'auto',
        existingBatterKeys = new Set(),
        existingBowlerKeys = new Set(),
        lookupBowlerTypeFn = null,
        allowOnlineFallback = false,
        onStatus = null
    } = options;

    activeScanLock = true;
    const startTs = performance.now();

    try {
        onStatus?.('Initializing offline OCR engine...');
        const { worker, useLocal } = await getOrCreateWorker({
            allowOnlineFallback,
            onProgress: (pct) => {
                if (pct > 0 && pct < 100 && pct % 20 === 0) {
                    onStatus?.(`Recognizing text (${pct}%)...`);
                }
            }
        });

        const perImageResults = [];
        const mergedBatters = [];
        const mergedBowlers = [];
        const seenBatMap = new Map(); // key -> index in mergedBatters
        const seenBowlMap = new Map(); // key -> index in mergedBowlers
        let duplicateRecordsSkipped = 0;
        let inningsTotal = null;
        let extras = null;

        for (let i = 0; i < fileList.length; i++) {
            const imgRes = await processSingleScreenshot(fileList[i], i, fileList.length, {
                worker,
                scanMode,
                onStatus
            });
            perImageResults.push(imgRes);

            if (imgRes.inningsTotal && !inningsTotal) inningsTotal = imgRes.inningsTotal;
            if (imgRes.extras && !extras) extras = imgRes.extras;

            // Merge batters carefully across overlapping multi-screenshots (no blind merge, no duplicates)
            for (const b of imgRes.batters) {
                const key = normalizePlayerKey(b.name);
                if (!key) continue;
                if (existingBatterKeys.has(key)) {
                    duplicateRecordsSkipped++;
                    continue;
                }
                if (seenBatMap.has(key)) {
                    duplicateRecordsSkipped++;
                    const prevIdx = seenBatMap.get(key);
                    if (recordQualityScore(b) > recordQualityScore(mergedBatters[prevIdx])) {
                        mergedBatters[prevIdx] = b;
                    }
                    continue;
                }
                seenBatMap.set(key, mergedBatters.length);
                mergedBatters.push(b);
            }

            // Merge bowlers independently (note: a player CAN appear in both batting & bowling of different innings,
            // or in same match if bowling/batting screenshots are scanned — never drop a bowler just because of batting list!)
            for (const bw of imgRes.bowlers) {
                const key = normalizePlayerKey(bw.name);
                if (!key) continue;
                if (existingBowlerKeys.has(key)) {
                    duplicateRecordsSkipped++;
                    continue;
                }
                if (seenBowlMap.has(key)) {
                    duplicateRecordsSkipped++;
                    const prevIdx = seenBowlMap.get(key);
                    if (recordQualityScore(bw) > recordQualityScore(mergedBowlers[prevIdx])) {
                        mergedBowlers[prevIdx] = bw;
                    }
                    continue;
                }
                seenBowlMap.set(key, mergedBowlers.length);
                mergedBowlers.push(bw);
            }
        }

        // Cross-screenshot dismissal link (batter in SS 1 dismissed by bowler in SS 2!)
        const globalDismissals = new Map();
        for (const b of mergedBatters) {
            if (b.dismissedBy) {
                const bk = normalizePlayerKey(b.dismissedBy);
                if (bk) {
                    if (!globalDismissals.has(bk)) globalDismissals.set(bk, []);
                    globalDismissals.get(bk).push(b.name);
                }
            }
        }
        for (const bw of mergedBowlers) {
            const bk = normalizePlayerKey(bw.name);
            if (bk && globalDismissals.has(bk)) {
                bw.dismissals = [...new Set([...(bw.dismissals || []), ...globalDismissals.get(bk)])];
            }
        }

        // Stage 9: Innings-level cross-validation
        const totalsAudit = reconcileInningsTotals({
            batters: mergedBatters,
            bowlers: mergedBowlers,
            inningsTotal,
            extras
        });

        // Stage 10: Build Extraction Completeness Report
        const allTables = perImageResults.flatMap(r => r.tables);
        const totalDetectedVisualRows = perImageResults.reduce((s, r) => s + r.detectedVisualDataRows, 0);
        const allUnprocessedRegions = perImageResults.flatMap((r, idx) =>
            r.unprocessedRegions.map(ur => ({
                screenshot: r.fileName || `SS ${idx + 1}`,
                yRange: `${Math.round(ur.y0)}–${Math.round(ur.y1)}px`,
                columnsDetected: ur.colCount,
                tableType: ur.ownerTableType || 'unknown'
            }))
        );

        const missingFields = [];
        const lowConfidenceValues = [];
        const validationWarnings = [];

        const inspectRecordForReport = (rec) => {
            for (const [fKey, fObj] of Object.entries(rec.fieldConfidence || {})) {
                if (fObj.score <= 22) {
                    missingFields.push({ player: rec.name, type: rec.type, field: fKey });
                } else if (fObj.tier === 'low') {
                    lowConfidenceValues.push({ player: rec.name, type: rec.type, field: fKey, score: fObj.score });
                }
            }
            for (const w of (rec.warnings || [])) {
                validationWarnings.push({ player: rec.name, type: rec.type, message: w });
            }
        };

        mergedBatters.forEach(inspectRecordForReport);
        mergedBowlers.forEach(inspectRecordForReport);

        const extractedRowCount = mergedBatters.length + mergedBowlers.length;
        const isComplete = allUnprocessedRegions.length === 0 && missingFields.length === 0 && extractedRowCount > 0;

        const completenessReport = {
            engineMode: useLocal ? '100% Offline Local Bundle' : 'Online-Cached Fallback',
            durationMs: Math.round(performance.now() - startTs),
            screenshotsProcessed: fileList.length,
            detectedTables: allTables.length,
            tableBreakdown: allTables.map(t => ({ type: t.type, heading: t.heading, rows: t.rowCount, inferred: t.inferred })),
            detectedVisualRows: totalDetectedVisualRows,
            extractedRows: extractedRowCount,
            extractedBattersCount: mergedBatters.length,
            extractedBowlersCount: mergedBowlers.length,
            recognizedPlayerNames: [
                ...mergedBatters.map(b => b.name),
                ...mergedBowlers.map(bw => bw.name)
            ],
            missingFields,
            duplicateRecordsSkipped,
            lowConfidenceValues,
            validationWarnings,
            unprocessedRegions: allUnprocessedRegions,
            inningsTotal,
            extras,
            totalsAudit,
            isComplete
        };

        // Stage 11: Map to PitchStats Pro Firestore schema
        const mapped = mapToPitchStatsRecords(mergedBatters, mergedBowlers, lookupBowlerTypeFn);

        return {
            batters: mapped.batters,
            bowlers: mapped.bowlers,
            rawBatters: mergedBatters,
            rawBowlers: mergedBowlers,
            completenessReport,
            perImageResults
        };
    } finally {
        activeScanLock = false;
    }
}
