/**
 * PitchStats Pro — Coordinate-Aware Cricket Table, Row & Column Layout Engine
 *
 * Core Principles:
 * - Never flattens OCR results into a single string before establishing table structure.
 * - Preserves word-level (x0, y0, x1, y1) bounding boxes and per-word confidence scores.
 * - Locks exact column X-boundaries from detected table headers (with headerless clustering fallback).
 * - Prevents cross-row data bleeding (e.g., attaching a skipped batter's dismissal to the previous batter)
 *   by validating vertical proximity AND checking visual multi-column row barriers.
 * - Supports multiple tables per screenshot (Batting + Bowling), dark/light themes, wrapped dismissals,
 *   Not-Out visual indicator bars, Extras, Yet to bat / Did not bat, and Innings Totals.
 */

import {
    cleanPlayerName,
    normalizePlayerKey,
    parseCricketOvers,
    parseDismissal,
    parseOcrNumber,
    validateBatterRecord,
    validateBowlerRecord
} from './cricket-validator.js';

/**
 * Extract normalized word tokens with full-image source coordinates from a Tesseract v4/v5 result.
 */
export function extractSpatialWords(tesseractResult, tileRenderMeta) {
    const data = tesseractResult?.data || {};
    const rawWords = [];

    if (Array.isArray(data.words) && data.words.length > 0) {
        for (const w of data.words) rawWords.push(w);
    } else if (Array.isArray(data.blocks)) {
        for (const blk of data.blocks) {
            for (const par of (blk.paragraphs || [])) {
                for (const ln of (par.lines || [])) {
                    for (const w of (ln.words || [])) rawWords.push(w);
                }
            }
        }
    } else if (Array.isArray(data.lines)) {
        for (const ln of data.lines) {
            for (const w of (ln.words || [])) rawWords.push(w);
        }
    }

    const mapped = [];
    for (const w of rawWords) {
        const txt = String(w?.text || '').trim();
        if (!txt || !w?.bbox) continue;
        const srcBox = tileRenderMeta.mapBBoxToSource(w.bbox);
        const bw = srcBox.x1 - srcBox.x0;
        const bh = srcBox.y1 - srcBox.y0;
        if (bw <= 0 || bh <= 0) continue;

        mapped.push({
            text: txt,
            confidence: Number.isFinite(w.confidence) ? Number(w.confidence) : 70,
            bbox: srcBox,
            xMid: (srcBox.x0 + srcBox.x1) / 2,
            yMid: (srcBox.y0 + srcBox.y1) / 2,
            width: bw,
            height: bh,
            tileIndex: tileRenderMeta.tileIndex,
            variant: tileRenderMeta.variant
        });
    }
    return mapped;
}

/**
 * Deduplicate words from overlapping horizontal tiles using spatial IoU + text agreement.
 */
export function deduplicateTileWords(words) {
    if (!words || words.length <= 1) return words || [];
    const sorted = [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
    const kept = [];

    const bboxIoU = (a, b) => {
        const ix0 = Math.max(a.x0, b.x0);
        const iy0 = Math.max(a.y0, b.y0);
        const ix1 = Math.min(a.x1, b.x1);
        const iy1 = Math.min(a.y1, b.y1);
        const iw = Math.max(0, ix1 - ix0);
        const ih = Math.max(0, iy1 - iy0);
        const inter = iw * ih;
        if (inter <= 0) return 0;
        const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
        const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
        return inter / Math.max(1, areaA + areaB - inter);
    };

    for (const w of sorted) {
        let dupIdx = -1;
        for (let i = kept.length - 1; i >= Math.max(0, kept.length - 40); i--) {
            const k = kept[i];
            if (Math.abs(k.yMid - w.yMid) > Math.max(k.height, w.height) * 1.1) continue;
            const iou = bboxIoU(k.bbox, w.bbox);
            if (iou >= 0.45) {
                dupIdx = i;
                break;
            }
        }
        if (dupIdx === -1) {
            kept.push(w);
        } else if (w.confidence > kept[dupIdx].confidence) {
            kept[dupIdx] = w;
        }
    }
    return kept;
}

/**
 * Group spatial words into horizontal visual lines preserving exact coordinates.
 */
export function groupWordsIntoLines(words) {
    if (!words || words.length === 0) return [];
    const sorted = [...words].sort((a, b) => a.yMid - b.yMid || a.bbox.x0 - b.bbox.x0);
    const lines = [];

    for (const w of sorted) {
        let target = null;
        for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
            const ln = lines[i];
            const minH = Math.min(ln.avgHeight, w.height);
            const tol = Math.max(5.5, minH * 0.62);
            const yOverlap = Math.min(ln.bbox.y1, w.bbox.y1) - Math.max(ln.bbox.y0, w.bbox.y0);
            if (Math.abs(w.yMid - ln.yMid) <= tol || yOverlap >= minH * 0.42) {
                target = ln;
                break;
            }
        }

        if (!target) {
            lines.push({
                words: [w],
                bbox: { ...w.bbox },
                yMid: w.yMid,
                avgHeight: w.height
            });
        } else {
            target.words.push(w);
            target.bbox.x0 = Math.min(target.bbox.x0, w.bbox.x0);
            target.bbox.y0 = Math.min(target.bbox.y0, w.bbox.y0);
            target.bbox.x1 = Math.max(target.bbox.x1, w.bbox.x1);
            target.bbox.y1 = Math.max(target.bbox.y1, w.bbox.y1);
            target.yMid = target.words.reduce((s, x) => s + x.yMid, 0) / target.words.length;
            target.avgHeight = target.words.reduce((s, x) => s + x.height, 0) / target.words.length;
        }
    }

    return lines
        .map((ln, idx) => {
            ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
            const text = ln.words.map(w => w.text).join(' ').trim();
            const avgConf = ln.words.reduce((s, x) => s + x.confidence, 0) / ln.words.length;
            return {
                lineIndex: idx,
                words: ln.words,
                text,
                bbox: ln.bbox,
                yMid: ln.yMid,
                height: ln.bbox.y1 - ln.bbox.y0,
                avgHeight: ln.avgHeight,
                avgConfidence: Math.round(avgConf)
            };
        })
        .sort((a, b) => a.bbox.y0 - b.bbox.y0);
}

/**
 * Normalize table header column token into canonical batting/bowling field keys.
 */
function matchBatHeaderToken(tok) {
    const t = String(tok || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (t === 'r' || t === 'runs') return 'r';
    if (t === 'b' || t === 'balls') return 'b';
    if (t === '4s' || t === '45' || t === '4' || t === 'fours') return 'fours';
    if (t === '6s' || t === '65' || t === '6' || t === 'sixes') return 'sixes';
    if (t === 'sr' || t === '5r' || t === 'srate' || t === 'strikerate') return 'sr';
    return null;
}

function matchBowlHeaderToken(tok) {
    const t = String(tok || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (t === 'o' || t === '0' || t === 'ov' || t === 'overs') return 'o';
    if (t === 'm' || t === 'mdn' || t === 'maidens') return 'm';
    if (t === 'r' || t === 'runs') return 'r';
    if (t === 'w' || t === 'wkts' || t === 'wickets') return 'w';
    if (t === 'er' || t === 'econ' || t === 'eco' || t === 'ec' || t === 'economy') return 'er';
    if (t === 'wd' || t === 'wides') return 'wd';
    if (t === 'nb' || t === 'noballs') return 'nb';
    return null;
}

/**
 * Build Voronoi X-coordinate boundaries from ordered header columns.
 */
function buildColumnBoundaries(cols, imageWidth) {
    const sorted = [...cols].sort((a, b) => a.xCenter - b.xCenter);
    const firstStatX = sorted[0].xCenter;
    const colGap = sorted.length >= 2 ? (sorted[1].xCenter - sorted[0].xCenter) : Math.max(36, imageWidth * 0.09);
    const nameMaxX = Math.max(imageWidth * 0.28, firstStatX - Math.max(18, colGap * 0.48));

    const bounds = sorted.map((c, idx) => {
        const xMin = idx === 0
            ? nameMaxX
            : (sorted[idx - 1].xCenter + c.xCenter) / 2;
        const xMax = idx === sorted.length - 1
            ? imageWidth + 20
            : (c.xCenter + sorted[idx + 1].xCenter) / 2;
        return {
            key: c.key,
            xCenter: c.xCenter,
            xMin,
            xMax
        };
    });

    return { nameMaxX, cols: bounds };
}

/**
 * Detect whether a visual line is a Batting or Bowling table header and lock its column X-anchors.
 */
export function detectTableHeader(line, imageWidth) {
    const words = line.words || [];
    if (words.length < 3) return null;

    const fullLow = line.text.toLowerCase();
    const rightWords = words.filter(w => w.xMid > imageWidth * 0.30);

    // Check Bowling Header first (more distinctive keys: O, M, W, ER/Econ)
    const hasBowlerWord = /\b(bowler|bowlers|bowling)\b/i.test(fullLow);
    const bowlCols = [];
    const seenBowl = new Set();
    for (const w of rightWords) {
        const key = matchBowlHeaderToken(w.text);
        if (key && !seenBowl.has(key)) {
            seenBowl.add(key);
            bowlCols.push({ key, xCenter: w.xMid, word: w });
        }
    }
    const bowlCoreCount = ['o', 'm', 'r', 'w', 'er'].filter(k => seenBowl.has(k)).length;
    if ((hasBowlerWord && bowlCoreCount >= 3) || (bowlCoreCount >= 4 && seenBowl.has('w') && (seenBowl.has('o') || seenBowl.has('er')))) {
        return {
            type: 'bowl',
            heading: line.text,
            bbox: line.bbox,
            ...buildColumnBoundaries(bowlCols, imageWidth)
        };
    }

    // Check Batting Header (Batter/Batsman + R, B, 4s, 6s, SR)
    const hasBatterWord = /\b(batter|batters|batsman|batsmen|batting)\b/i.test(fullLow);
    const batCols = [];
    const seenBat = new Set();
    for (const w of rightWords) {
        const key = matchBatHeaderToken(w.text);
        if (key && !seenBat.has(key)) {
            seenBat.add(key);
            batCols.push({ key, xCenter: w.xMid, word: w });
        }
    }
    const batCoreCount = ['r', 'b', 'fours', 'sixes', 'sr'].filter(k => seenBat.has(k)).length;
    if ((hasBatterWord && batCoreCount >= 3) || (batCoreCount >= 4 && seenBat.has('r') && seenBat.has('b'))) {
        return {
            type: 'bat',
            heading: line.text,
            bbox: line.bbox,
            ...buildColumnBoundaries(batCols, imageWidth)
        };
    }

    return null;
}

/**
 * Fallback column detector for scrolled screenshots that have no visible table header row.
 * Clusters right-side numeric word X-centers into 4-6 columns and infers Bat vs Bowl mathematically.
 */
function inferHeaderlessTableLayout(lines, imageWidth, scanMode = 'auto') {
    const rightNums = [];
    const candidateLines = [];

    for (const ln of lines) {
        const rWords = ln.words.filter(w => w.xMid > imageWidth * 0.34 && parseOcrNumber(w.text, { allowDecimal: true }).valid);
        const lWords = ln.words.filter(w => w.xMid <= imageWidth * 0.42 && /[A-Za-z]{2,}/.test(w.text));
        if (rWords.length >= 4 && lWords.length >= 1) {
            candidateLines.push({ line: ln, rWords });
            for (const rw of rWords) rightNums.push(rw.xMid);
        }
    }

    if (candidateLines.length === 0) return null;

    // 1D agglomerative clustering on X-centers
    rightNums.sort((a, b) => a - b);
    const clusterTol = Math.max(18, imageWidth * 0.048);
    const clusters = [];
    for (const x of rightNums) {
        const last = clusters[clusters.length - 1];
        if (!last || Math.abs(x - last.mean) > clusterTol) {
            clusters.push({ vals: [x], mean: x });
        } else {
            last.vals.push(x);
            last.mean = last.vals.reduce((s, v) => s + v, 0) / last.vals.length;
        }
    }

    const strongClusters = clusters
        .filter(c => c.vals.length >= Math.max(1, Math.floor(candidateLines.length * 0.35)))
        .sort((a, b) => a.mean - b.mean);

    if (strongClusters.length < 4) return null;

    // Classify Batting vs Bowling using actual cricket math across candidate rows (never blindly assume Bat!)
    let batVotes = 0;
    let bowlVotes = 0;
    for (const { rWords } of candidateLines) {
        const vals = rWords.map(w => parseOcrNumber(w.text, { allowDecimal: true }));
        if (vals.length >= 5) {
            const v0 = vals[0], v1 = vals[1], v2 = vals[2], v3 = vals[3], v4 = vals[4];
            if (v0.valid && v1.valid && v2.valid && v4.valid) {
                // Check Bowling ER = R / overs(O)
                const ov = parseCricketOvers(v0.raw);
                if (ov.notationValid && ov.actualOvers > 0 && v0.value <= 20 && v1.value <= 5 && v3.value <= 10) {
                    const expER = v2.value / ov.actualOvers;
                    if (Math.abs(expER - v4.value) <= 0.35) bowlVotes += 2;
                    if (v0.isDecimal) bowlVotes += 1;
                }
                // Check Batting SR = (R / B) * 100
                if (!v0.isDecimal && !v1.isDecimal && v1.value > 0) {
                    const expSR = (v0.value / v1.value) * 100;
                    if (Math.abs(expSR - v4.value) <= 2.5) batVotes += 2;
                }
                if (!v0.isDecimal && v0.value > 25) batVotes += 1;
            }
        }
    }

    let tableType = 'bat';
    if (scanMode === 'bowl') tableType = 'bowl';
    else if (scanMode === 'bat') tableType = 'bat';
    else tableType = bowlVotes > batVotes ? 'bowl' : 'bat';

    const keys = tableType === 'bowl'
        ? ['o', 'm', 'r', 'w', 'er', 'wd', 'nb']
        : ['r', 'b', 'fours', 'sixes', 'sr'];

    const cols = strongClusters.slice(0, keys.length).map((c, idx) => ({
        key: keys[idx],
        xCenter: c.mean
    }));

    return {
        type: tableType,
        heading: `Inferred ${tableType === 'bowl' ? 'Bowling' : 'Batting'} Table (Headerless)`,
        bbox: candidateLines[0].line.bbox,
        inferred: true,
        ...buildColumnBoundaries(cols, imageWidth)
    };
}

/**
 * Extract Innings Total (e.g., "Gulf Giants 163/9 (19.5)" or "Total 164-10 (20.0)")
 */
function parseInningsTotalLine(text) {
    const raw = String(text || '').trim();
    const m = raw.match(/(\d{1,3})\s*[\/-]\s*(\d{1,2})\s*\(\s*(\d{1,2}(?:\.[0-5])?)\s*(?:ov|overs?)?\s*\)/i);
    if (!m) return null;
    const runs = parseInt(m[1], 10);
    const wkts = parseInt(m[2], 10);
    const overs = parseFloat(m[3]);
    if (wkts > 10 || runs > 999) return null;
    const teamPart = raw.slice(0, m.index).replace(/\b(total|innings|score|scorecard)\b/gi, '').trim();
    return {
        team: teamPart.length >= 2 && teamPart.length <= 40 ? teamPart : '',
        runs,
        wkts,
        overs,
        raw
    };
}

/**
 * Extract Extras line (e.g., "Extras: 2 (0 b, 2 lb, 0 wd, 0 nb, 0 p)" or "Extras 12 (b 2, lb 4, w 5, nb 1)")
 */
function parseExtrasLine(text) {
    const raw = String(text || '').trim();
    if (!/^extras?\b/i.test(raw)) return null;
    const totalMatch = raw.match(/^extras?[:\s-]*(\d{1,3})\b/i);
    const total = totalMatch ? parseInt(totalMatch[1], 10) : null;
    return { total, raw };
}

/**
 * Check if line is a section terminator or non-player footer/UI line.
 */
function getSectionStopType(text) {
    const l = String(text || '').trim().toLowerCase();
    if (!l) return 'empty';
    if (/^extras?\b/i.test(l)) return 'extras';
    if (/^(total|innings\s*total)\b/i.test(l)) return 'total';
    if (/^(yet\s*to\s*bat|did\s*not\s*bat|dnb)\b/i.test(l)) return 'yet_to_bat';
    if (/^(fall\s*of\s*wickets?|fow)\b/i.test(l)) return 'fow';
    if (/^(powerplay|partnership|match\s*info|highlights|commentary|points\s*table|squads)\b/i.test(l)) return 'ui_noise';
    return null;
}

/**
 * Map a single visual line's spatial words strictly to locked table column slots.
 */
export function mapLineToTableColumns(line, tableSpec) {
    const nameWords = [];
    const slotWords = {};
    for (const col of tableSpec.cols) slotWords[col.key] = [];

    for (const w of line.words) {
        // Purely alphabetic words starting inside or near name zone stay in nameWords (prevents long-name clipping)
        const isPureAlpha = /^[A-Za-z][A-Za-z.'-]*$/.test(w.text) && !/^[OoIl]$/.test(w.text);
        if (w.xMid < tableSpec.nameMaxX || (isPureAlpha && w.bbox.x0 < tableSpec.nameMaxX + 14)) {
            nameWords.push(w);
            continue;
        }

        // Assign strictly to the Voronoi column containing w.xMid
        let matchedCol = null;
        for (const col of tableSpec.cols) {
            if (w.xMid >= col.xMin && w.xMid < col.xMax) {
                matchedCol = col;
                break;
            }
        }
        if (matchedCol) {
            slotWords[matchedCol.key].push(w);
        } else if (w.xMid < tableSpec.cols[0].xMin) {
            nameWords.push(w);
        }
    }

    const rawName = nameWords.map(w => w.text).join(' ').trim();
    const nameConf = nameWords.length
        ? nameWords.reduce((s, w) => s + w.confidence, 0) / nameWords.length
        : 0;

    const values = {};
    const fieldConfidence = { name: Math.round(nameConf) };
    let filledNumericSlots = 0;

    for (const col of tableSpec.cols) {
        const ws = slotWords[col.key];
        if (!ws || ws.length === 0) {
            values[col.key] = null;
            fieldConfidence[col.key] = 0;
            continue;
        }
        const joined = ws.map(w => w.text).join('');
        const allowDecimal = (col.key === 'sr' || col.key === 'er' || col.key === 'o');
        const parsed = parseOcrNumber(joined, { allowDecimal });
        const avgC = ws.reduce((s, w) => s + w.confidence, 0) / ws.length;
        if (parsed.valid) {
            values[col.key] = parsed.value;
            values[`raw_${col.key}`] = joined;
            fieldConfidence[col.key] = Math.round(parsed.corrected ? Math.max(40, avgC - 12) : avgC);
            filledNumericSlots++;
        } else {
            values[col.key] = null;
            values[`raw_${col.key}`] = joined;
            fieldConfidence[col.key] = Math.round(Math.min(35, avgC));
        }
    }

    return {
        rawName,
        nameWords,
        values,
        fieldConfidence,
        filledNumericSlots,
        rawLineText: line.text,
        bbox: line.bbox,
        ocrConfidence: line.avgConfidence
    };
}

/**
 * Main Stage 4–7 Parser: Segment full-image spatial lines into structured Batting & Bowling tables,
 * attach dismissals safely without cross-row bleeding, and identify any visual rows that went unmatched.
 */
export function parseSpatialScorecard({ words, imageWidth, imageHeight, visualLayout, scanMode = 'auto' }) {
    const dedupWords = deduplicateTileWords(words);
    const lines = groupWordsIntoLines(dedupWords);

    const tables = [];
    const batters = [];
    const bowlers = [];
    const dismissalByBowlerKey = new Map();

    let inningsTotal = null;
    let extras = null;
    let activeTable = null;
    let activeSectionStopped = false;
    let lastBatter = null;
    let lastSublineY1 = null;

    // Pre-scan for headerless fallback if no explicit headers exist at all
    const explicitHeaders = lines.map(ln => ({ ln, hdr: detectTableHeader(ln, imageWidth) })).filter(x => x.hdr);
    let headerlessSpec = null;
    if (explicitHeaders.length === 0) {
        headerlessSpec = inferHeaderlessTableLayout(lines, imageWidth, scanMode);
        if (headerlessSpec) {
            activeTable = headerlessSpec;
            tables.push({
                id: 'table_inferred_0',
                type: headerlessSpec.type,
                heading: headerlessSpec.heading,
                inferred: true,
                bbox: headerlessSpec.bbox,
                columns: headerlessSpec.cols.map(c => c.key),
                rowCount: 0
            });
        }
    }

    const visualMultiRows = (visualLayout?.multiColumnRows || []).filter(b => b.y0 > imageHeight * 0.12);
    const notOutBars = visualLayout?.notOutBars || [];

    const hasVisualRowBetween = (yTop, yBottom) => {
        for (const vr of visualMultiRows) {
            if (vr.y0 > yTop + 3 && vr.y1 < yBottom - 2) {
                return true;
            }
        }
        return false;
    };

    const overlapsNotOutBar = (bbox) => {
        for (const bar of notOutBars) {
            if (!(bbox.y1 < bar.y0 - 3 || bbox.y0 > bar.y1 + 3)) {
                return true;
            }
        }
        return false;
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // 1. Capture Innings Total banner anywhere above/around tables (e.g., "Gulf Giants 163/9 (19.5)")
        if (!inningsTotal) {
            const tot = parseInningsTotalLine(line.text);
            if (tot) inningsTotal = tot;
        }

        // 2. Check for explicit Batting / Bowling table header
        const hdr = detectTableHeader(line, imageWidth);
        if (hdr) {
            activeTable = hdr;
            activeSectionStopped = false;
            lastBatter = null;
            lastSublineY1 = null;
            tables.push({
                id: `table_${tables.length}`,
                type: hdr.type,
                heading: hdr.heading,
                inferred: false,
                bbox: hdr.bbox,
                columns: hdr.cols.map(c => c.key),
                rowCount: 0
            });
            continue;
        }

        // 3. Check section terminators (Extras, Yet to bat, Did not bat, FOW, Total)
        const stopType = getSectionStopType(line.text);
        if (stopType === 'extras') {
            extras = parseExtrasLine(line.text);
            lastBatter = null;
            lastSublineY1 = null;
            activeSectionStopped = true;
            continue;
        }
        if (stopType === 'total') {
            const tot = parseInningsTotalLine(line.text);
            if (tot) inningsTotal = tot;
            lastBatter = null;
            lastSublineY1 = null;
            activeSectionStopped = true;
            continue;
        }
        if (stopType === 'yet_to_bat' || stopType === 'fow') {
            lastBatter = null;
            lastSublineY1 = null;
            activeSectionStopped = true;
            continue;
        }

        if (!activeTable || activeSectionStopped) continue;

        // 4. Map line strictly to locked table columns
        const mapped = mapLineToTableColumns(line, activeTable);

        // 5. Check if this line is a dismissal sub-line (or continuation of a wrapped dismissal)
        // Strict rule: left-aligned (no stat columns filled) and sits cleanly below lastBatter with NO visual row in between!
        if (activeTable.type === 'bat' && mapped.filledNumericSlots === 0 && lastBatter) {
            const anchorY1 = lastSublineY1 ?? lastBatter.bbox.y1;
            const gapY = line.bbox.y0 - anchorY1;
            const maxGap = Math.max(22, lastBatter.bbox.y1 - lastBatter.bbox.y0) * 2.2;
            const lineInNameZone = line.bbox.x0 < activeTable.nameMaxX;

            if (lineInNameZone && gapY >= -2 && gapY <= maxGap && !hasVisualRowBetween(lastBatter.bbox.y1, line.bbox.y0)) {
                const candidateRaw = lastBatter._rawDismissalLines
                    ? [...lastBatter._rawDismissalLines, line.text].join(' ')
                    : line.text;
                const dInfo = parseDismissal(candidateRaw);

                // Attach if it parses as a dismissal OR continues an incomplete previous dismissal line (wrapped surname/closing paren)
                const isContinuation = Boolean(
                    lastBatter._rawDismissalLines &&
                    lastBatter._rawDismissalLines.length > 0 &&
                    line.text.length <= 32 &&
                    !parseInningsTotalLine(line.text)
                );

                if (dInfo || isContinuation) {
                    if (!lastBatter._rawDismissalLines) lastBatter._rawDismissalLines = [];
                    lastBatter._rawDismissalLines.push(line.text);
                    const stitched = lastBatter._rawDismissalLines.join(' ');
                    const finalD = parseDismissal(stitched);
                    if (finalD) {
                        lastBatter.dismissalMode = finalD.dismissalMode;
                        lastBatter.status = finalD.status;
                        lastBatter.runOut = finalD.runOut;
                        lastBatter.retiredHurt = finalD.retiredHurt;
                        lastBatter.dismissalText = finalD.dismissalText;
                        lastBatter.dismissedBy = finalD.bowler || '';
                    } else {
                        lastBatter.dismissalText = stitched;
                    }
                    lastSublineY1 = line.bbox.y1;
                    continue;
                }
            }
            // If we encountered a non-dismissal left-column line far below, clear lastBatter to prevent accidental bleeding
            if (gapY > maxGap) {
                lastBatter = null;
                lastSublineY1 = null;
            }
            continue;
        }

        // 6. Player Data Row Extraction (requires >= 3 populated stat columns and a valid name)
        const nameCheck = cleanPlayerName(mapped.rawName);
        if (!nameCheck.isValid || mapped.filledNumericSlots < 3) {
            // If a numeric row failed to parse cleanly, CLEAR lastBatter so its dismissal line CANNOT bleed into previous player!
            if (mapped.filledNumericSlots >= 2) {
                lastBatter = null;
                lastSublineY1 = null;
            }
            continue;
        }

        const currentTableMeta = tables[tables.length - 1];

        if (activeTable.type === 'bat') {
            if (scanMode === 'bowl') continue;

            const hasBar = overlapsNotOutBar(line.bbox);
            const rawRec = {
                type: 'bat',
                tableId: currentTableMeta?.id || 'table_bat',
                name: nameCheck.name,
                rawName: mapped.rawName,
                r: mapped.values.r,
                b: mapped.values.b,
                fours: mapped.values.fours ?? 0,
                sixes: mapped.values.sixes ?? 0,
                ocrSR: mapped.values.sr,
                dismissalMode: hasBar ? 'not_out' : 'out',
                status: hasBar ? 'not_out' : 'out',
                runOut: false,
                retiredHurt: false,
                dismissedBy: '',
                dismissalText: hasBar ? 'not out' : '',
                hasNotOutBar: hasBar,
                bbox: line.bbox,
                rawOcrText: mapped.rawLineText,
                ocrConfidence: mapped.ocrConfidence,
                fieldConfidence: mapped.fieldConfidence,
                _rawDismissalLines: []
            };

            batters.push(rawRec);
            if (currentTableMeta) currentTableMeta.rowCount++;
            lastBatter = rawRec;
            lastSublineY1 = null;
        } else if (activeTable.type === 'bowl') {
            if (scanMode === 'bat') continue;

            const rawRec = {
                type: 'bowl',
                tableId: currentTableMeta?.id || 'table_bowl',
                name: nameCheck.name,
                rawName: mapped.rawName,
                o: mapped.values.o,
                rawOvers: mapped.values.raw_o ?? mapped.values.o,
                m: mapped.values.m ?? 0,
                r: mapped.values.r,
                w: mapped.values.w,
                ocrER: mapped.values.er,
                wd: mapped.values.wd ?? null,
                nb: mapped.values.nb ?? null,
                bowlType: 'pace',
                dismissals: [],
                bbox: line.bbox,
                rawOcrText: mapped.rawLineText,
                ocrConfidence: mapped.ocrConfidence,
                fieldConfidence: mapped.fieldConfidence
            };

            bowlers.push(rawRec);
            if (currentTableMeta) currentTableMeta.rowCount++;
            lastBatter = null;
            lastSublineY1 = null;
        }
    }

    // Post-process dismissals -> link bowlers to dismissed batters, and finalize validation
    const validatedBatters = batters.map((b) => {
        // Clean internal temp array
        const rawDism = (b._rawDismissalLines || []).join(' ');
        delete b._rawDismissalLines;

        // If batter had no dismissal text AND overlapped a Not-Out indicator bar, keep not_out
        if (!rawDism && b.hasNotOutBar) {
            b.dismissalMode = 'not_out';
            b.status = 'not_out';
            b.dismissalText = 'not out';
        }

        if (b.dismissedBy) {
            const bKey = normalizePlayerKey(b.dismissedBy);
            if (bKey) {
                if (!dismissalByBowlerKey.has(bKey)) dismissalByBowlerKey.set(bKey, []);
                dismissalByBowlerKey.get(bKey).push(b.name);
            }
        }
        return validateBatterRecord(b);
    });

    const validatedBowlers = bowlers.map((bw) => {
        const bKey = normalizePlayerKey(bw.name);
        if (bKey && dismissalByBowlerKey.has(bKey)) {
            bw.dismissals = [...new Set(dismissalByBowlerKey.get(bKey))];
        }
        return validateBowlerRecord(bw);
    });

    // Identify visual multi-column rows that were NOT matched to any header or extracted player!
    const allExtractedBoxes = [
        ...tables.map(t => t.bbox),
        ...validatedBatters.map(b => b.bbox),
        ...validatedBowlers.map(bw => bw.bbox)
    ].filter(Boolean);

    const unmatchedVisualRows = [];
    for (const vr of visualMultiRows) {
        // Ignore bands above the first table header (app bar / scoreboard header)
        if (tables.length > 0 && vr.y1 < tables[0].bbox.y0 - 4) continue;
        // Ignore if this visual band overlaps any extracted header or player row
        const matched = allExtractedBoxes.some(box => !(vr.y1 < box.y0 - 4 || vr.y0 > box.y1 + 4));
        if (!matched) {
            // Find which table owns this Y coordinate
            let ownerTable = null;
            for (const tbl of tables) {
                if (tbl.bbox.y0 <= vr.y0) ownerTable = tbl;
            }
            // Only flag if inside an active table region (above Extras/Yet to bat if batter table)
            unmatchedVisualRows.push({
                bandId: vr.id,
                y0: vr.y0,
                y1: vr.y1,
                colCount: vr.colCount,
                hasNotOutBar: vr.hasNotOutBar,
                ownerTableId: ownerTable?.id || null,
                ownerTableType: ownerTable?.type || null
            });
        }
    }

    return {
        tables,
        batters: validatedBatters,
        bowlers: validatedBowlers,
        inningsTotal,
        extras,
        unmatchedVisualRows,
        rawLines: lines.map(l => ({ text: l.text, bbox: l.bbox, confidence: l.avgConfidence })),
        activeTableSpecs: explicitHeaders.map(x => x.hdr).concat(headerlessSpec ? [headerlessSpec] : [])
    };
}
