/**
 * PitchStats Pro V98 — Independent CREX Session Table & Phase-Wise Run Engine (Addendum v3)
 *
 * Measured CREX column bands (reference 1080x2408):
 *   Session < 0.31 | Min 0.31-0.49 (0.408) | Max 0.49-0.64 (0.563) |
 *   Open 0.64-0.77 (0.719) | chevron 0.77-0.87 (0.82) | Pass 0.87-0.96 (0.922)
 *
 * Per-record-type dedupe key: (inningsNumber, overN) with explicit dedupeLog.
 * Supports merged brackets (e.g. SYT 11-17 = 83 with split_available = false & wicketsSplit { '11-15': 2, '16-17': 1 })
 * and derived final brackets (e.g. SYS 16-17 = 21, DC 16-18.2 = 17 with source = 'derived_from_total').
 */

import { parseCricketOverBall } from './ocr-fow-engine.js?v=127';

export const SESSION_BANDS = Object.freeze({
    sessionMax: 0.31,
    min: [0.31, 0.49, 0.408],
    max: [0.49, 0.64, 0.563],
    open: [0.64, 0.77, 0.719],
    chevron: [0.77, 0.87, 0.820],
    pass: [0.87, 0.965, 0.922]
});

export const PHASE_DEFINITIONS = [
    { key: '1-6',   field: 'ov6',  startOver: 1,  endOver: 6,  prevMilestone: 0  },
    { key: '7-10',  field: 'ov10', startOver: 7,  endOver: 10, prevMilestone: 6  },
    { key: '11-15', field: 'ov15', startOver: 11, endOver: 15, prevMilestone: 10 },
    { key: '16-20', field: 'ov20', startOver: 16, endOver: 20, prevMilestone: 15 }
];

export function parseCrexSessionInningsHeading(text) {
    const raw = String(text || '').trim();
    const m = raw.match(/\b([A-Za-z]{2,5})\s*[-–]\s*(1st|2nd|Ist|lst|1nd|lnd|2st)\s*Inn(?:ings?)?\b/i);
    if (!m) return null;
    const tag = m[2].toLowerCase();
    return {
        teamCode: m[1].toUpperCase(),
        inningsNumber: tag.startsWith('2') ? 2 : 1
    };
}

export function parseCrexSessionRow(row, colCenters) {
    const txt = String(row?.text || '').trim();
    const overM = txt.match(/^(\d{1,2})\s*overs?\b/i);
    if (!overM) return null;

    const sessionOver = parseInt(overM[1], 10);
    if (Number.isNaN(sessionOver) || sessionOver <= 0 || sessionOver > 50) return null;

    const cols = {
        min: colCenters?.min ?? SESSION_BANDS.min[2],
        max: colCenters?.max ?? SESSION_BANDS.max[2],
        open: colCenters?.open ?? SESSION_BANDS.open[2],
        pass: colCenters?.pass ?? SESSION_BANDS.pass[2]
    };
    const words = Array.isArray(row?.words) ? row.words : [];

    let minVal = null, maxVal = null, openVal = null, passVal = null;
    let passColor = null, trend = null;
    const confs = [];

    if (words.length > 0) {
        const rightNums = [];
        for (const w of words) {
            if (w.nxc < SESSION_BANDS.sessionMax) continue;
            const raw = String(w.text || '').trim();
            if (raw === '<' || raw === '>' || raw === '‹' || raw === '›') {
                trend = (raw === '<' || raw === '‹') ? '<' : '>';
                continue;
            }
            const clean = raw.replace(/[oO]/g, '0').replace(/[lI|!]/g, '1').replace(/[^0-9]/g, '');
            if (!clean || !/^\d{1,3}$/.test(clean)) continue;
            const num = parseInt(clean, 10);
            rightNums.push({ num, nxc: w.nxc, conf: w.conf ?? 85, colorTag: w.color?.tag || null });

            // Assign strictly by measured CREX band + nearest calibrated center
            let slot = null;
            if (w.nxc >= 0.31 && w.nxc < 0.49) slot = 'min';
            else if (w.nxc >= 0.49 && w.nxc < 0.64) slot = 'max';
            else if (w.nxc >= 0.64 && w.nxc < 0.77) slot = 'open';
            else if (w.nxc >= 0.85 && w.nxc <= 0.97) slot = 'pass';
            else {
                const dists = [
                    ['min', Math.abs(w.nxc - cols.min)],
                    ['max', Math.abs(w.nxc - cols.max)],
                    ['open', Math.abs(w.nxc - cols.open)],
                    ['pass', Math.abs(w.nxc - cols.pass)]
                ].sort((a, b) => a[1] - b[1]);
                if (dists[0][1] <= 0.085) slot = dists[0][0];
            }

            if (slot) {
                confs.push(w.conf ?? 85);
                if (slot === 'min' && minVal === null) minVal = num;
                else if (slot === 'max' && maxVal === null) maxVal = num;
                else if (slot === 'open' && openVal === null) openVal = num;
                else if (slot === 'pass' && passVal === null) {
                    passVal = num;
                    if (w.color?.tag === 'pass_green') passColor = 'green';
                    else if (w.color?.tag === 'pass_red') passColor = 'red';
                }
            }
        }
        // Fallback: right-most numeric token in the row >= 0.80 is Pass
        if (passVal === null && rightNums.length > 0) {
            rightNums.sort((a, b) => b.nxc - a.nxc);
            if (rightNums[0].nxc >= 0.80) {
                passVal = rightNums[0].num;
                if (rightNums[0].colorTag === 'pass_green') passColor = 'green';
                else if (rightNums[0].colorTag === 'pass_red') passColor = 'red';
            }
        }
    } else {
        const rest = txt.replace(/^(\d{1,2})\s*overs?\b/i, '').trim();
        const trendM = rest.match(/([<>])/);
        if (trendM) trend = trendM[1];
        const nums = rest.match(/\b\d{1,3}\b/g)?.map(n => parseInt(n, 10)) || [];
        if (nums.length >= 4) {
            minVal = nums[0]; maxVal = nums[1]; openVal = nums[2]; passVal = nums[nums.length - 1];
        } else if (nums.length >= 1) {
            passVal = nums[nums.length - 1];
        }
    }

    if (passVal === null || passVal < 0 || passVal > 450) return null;

    const rowWarnings = [];
    if (minVal !== null && openVal !== null && maxVal !== null) {
        if (!(minVal <= openVal && openVal <= maxVal)) {
            rowWarnings.push(`${sessionOver}o market bounds anomaly: Min=${minVal}, Open=${openVal}, Max=${maxVal}`);
        }
    }
    if (openVal !== null && passColor) {
        if (passVal > openVal && passColor === 'red') {
            rowWarnings.push(`${sessionOver}o colour mismatch: Pass(${passVal}) > Open(${openVal}) but sampled red`);
        } else if (passVal < openVal && passColor === 'green') {
            rowWarnings.push(`${sessionOver}o colour mismatch: Pass(${passVal}) < Open(${openVal}) but sampled green`);
        }
    }

    return {
        type: 'SESSION_DATA',
        sessionLabel: `${sessionOver} Overs`,
        over: sessionOver,
        min: minVal,
        max: maxVal,
        open: openVal,
        trend,
        pass: passVal,
        passColor,
        nyc: row?.nyc ?? null,
        ny0: row?.ny0 ?? null,
        ny1: row?.ny1 ?? null,
        confidence: confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : 85,
        warnings: rowWarnings,
        rawText: txt
    };
}

function formatPhaseEndOver(totalBalls) {
    if (totalBalls === null || totalBalls === undefined || totalBalls <= 0) return '';
    const whole = Math.floor(totalBalls / 6);
    const rem = totalBalls % 6;
    return rem === 0 ? String(whole) : `${whole}.${rem}`;
}

export function calculateInningsSessionPhases(sessionRows = [], inningsMeta = {}, wicketPhases = null, inningsNumber = 1) {
    const errors = [];
    const warnings = [];
    const rawExtractedRows = [];
    const dedupeLog = [];

    const passByOver = new Map();
    for (const row of (sessionRows || [])) {
        if (!row || !Number.isFinite(Number(row.over)) || !Number.isFinite(Number(row.pass))) continue;
        const ov = Math.round(Number(row.over));
        const passVal = Math.round(Number(row.pass));
        if (ov <= 0 || passVal < 0) continue;

        if (Array.isArray(row.warnings)) warnings.push(...row.warnings);

        const dedupeKey = `inn${inningsNumber}::session_ov:${ov}`;
        const existing = passByOver.get(ov);
        if (existing) {
            const upgrade = (row.confidence ?? 85) > (existing.confidence ?? 85);
            dedupeLog.push({
                recordType: 'session',
                key: dedupeKey,
                rule: 'session_key=(innings,overN)',
                action: upgrade ? 'merged_upgraded' : 'skipped_duplicate',
                kept: `${ov}o=${existing.pass}`,
                incoming: `${ov}o=${passVal}`
            });
            if (upgrade) {
                passByOver.set(ov, { over: ov, pass: passVal, source: 'pass_table', confidence: row.confidence ?? 85 });
            }
        } else {
            passByOver.set(ov, { over: ov, pass: passVal, source: 'pass_table', confidence: row.confidence ?? 85 });
            rawExtractedRows.push({
                over: ov,
                min: row.min ?? null,
                max: row.max ?? null,
                open: row.open ?? null,
                pass: passVal,
                trend: row.trend ?? null,
                passColor: row.passColor ?? null,
                confidence: row.confidence ?? 85
            });
        }
    }

    const actualRuns = (inningsMeta?.totalRuns !== null && inningsMeta?.totalRuns !== undefined && !Number.isNaN(Number(inningsMeta.totalRuns)))
        ? Math.round(Number(inningsMeta.totalRuns))
        : null;
    const actualWickets = (inningsMeta?.wickets !== null && inningsMeta?.wickets !== undefined && !Number.isNaN(Number(inningsMeta.wickets)))
        ? Math.round(Number(inningsMeta.wickets))
        : null;
    const parsedEndOver = (inningsMeta?.overs !== null && inningsMeta?.overs !== undefined && String(inningsMeta.overs).trim() !== '')
        ? parseCricketOverBall(inningsMeta.overs)
        : null;

    const actualBalls = parsedEndOver ? parsedEndOver.totalBalls : null;
    const oversPlayedStr = parsedEndOver ? parsedEndOver.over : null;
    const isShortened = actualBalls !== null && actualBalls < 120;

    const sortedMilestones = [...passByOver.values()].sort((a, b) => a.over - b.over);
    for (let i = 1; i < sortedMilestones.length; i++) {
        if (sortedMilestones[i].pass < sortedMilestones[i - 1].pass) {
            errors.push(`Non-increasing Pass: ${sortedMilestones[i - 1].over}o=${sortedMilestones[i - 1].pass} > ${sortedMilestones[i].over}o=${sortedMilestones[i].pass}`);
        }
    }
    if (sortedMilestones.length > 0 && actualRuns !== null) {
        const lastM = sortedMilestones[sortedMilestones.length - 1];
        if (lastM.pass > actualRuns) {
            errors.push(`Last Pass (${lastM.over}o=${lastM.pass}) exceeds innings total (${actualRuns})`);
        }
        const exactEndWhole = (actualBalls !== null && actualBalls % 6 === 0) ? (actualBalls / 6) : null;
        if (exactEndWhole !== null && lastM.over === exactEndWhole && lastM.pass !== actualRuns) {
            warnings.push(`Last Pass at ${exactEndWhole}o (${lastM.pass}) != innings total (${actualRuns}); header total is source of truth.`);
        }
    }

    const brackets = [];
    const pitchStatsPhaseRuns = { ov6: null, ov10: null, ov15: null, ov20: null };
    const standardFieldByEnd = { 6: 'ov6', 10: 'ov10', 15: 'ov15', 20: 'ov20' };

    let prevOver = 0;
    let prevCum = 0;

    for (const cp of sortedMilestones) {
        const startOv = prevOver + 1;
        const endOv = cp.over;
        const phaseLabel = `${startOv}-${endOv}`;
        const runs = cp.pass - prevCum;

        const skippedStandards = [6, 10, 15].filter(m => m > prevOver && m < endOv);
        const isMerged = skippedStandards.length > 0;

        let wktsInBracket = null;
        let wicketsSplit = null;
        if (wicketPhases && typeof wicketPhases === 'object') {
            if (phaseLabel === '1-6') wktsInBracket = wicketPhases['1-6'] ?? null;
            else if (phaseLabel === '7-10') wktsInBracket = wicketPhases['7-10'] ?? null;
            else if (phaseLabel === '11-15') wktsInBracket = wicketPhases['11-15'] ?? null;
            else if (phaseLabel === '16-20') wktsInBracket = wicketPhases['16-20'] ?? null;
            else if (startOv === 11 && endOv > 15) {
                const w11 = wicketPhases['11-15'], w16 = wicketPhases['16-20'];
                if (w11 !== null && w11 !== undefined && w16 !== null && w16 !== undefined) {
                    wktsInBracket = w11 + w16;
                    wicketsSplit = { '11-15': w11, [`16-${endOv}`]: w16 };
                }
            }
        }

        const entry = {
            phase: phaseLabel,
            startOver: startOv,
            endOver: endOv,
            runs: runs >= 0 ? runs : null,
            wickets: wktsInBracket,
            ...(wicketsSplit ? { wicketsSplit } : {}),
            cumulativeStart: prevCum,
            cumulativeEnd: cp.pass,
            source: prevOver === 0 ? 'pass_milestone' : 'pass_difference',
            split_available: !isMerged,
            overs_played: oversPlayedStr,
            status: runs >= 0 ? (isMerged ? 'merged_bracket' : 'complete') : 'validation_error',
            confidence: cp.confidence
        };
        brackets.push(entry);

        if (!isMerged && runs >= 0 && standardFieldByEnd[endOv]) {
            const expectedStarts = { 6: 1, 10: 7, 15: 11, 20: 16 };
            if (startOv === expectedStarts[endOv]) pitchStatsPhaseRuns[standardFieldByEnd[endOv]] = runs;
        }

        prevOver = endOv;
        prevCum = cp.pass;
    }

    let finalPartialPhase = null;
    const hasPlayedBeyondLastPass = actualBalls !== null && actualBalls > prevOver * 6;
    const hasRunsBeyondLastPass = sortedMilestones.length > 0 && actualRuns !== null && actualRuns > prevCum;
    const lastPassEqualsTotal = sortedMilestones.length > 0 && actualRuns !== null && prevCum === actualRuns &&
        (actualBalls === null || actualBalls <= prevOver * 6);

    // Fix V99: Derive missing final session (especially 2nd Innings 16-20 ov when CREX omits 20 Overs row)
    // whenever totalRuns > lastPass OR overs played > lastPass over — even if actualBalls was not parsed!
    if (!lastPassEqualsTotal && actualRuns !== null && sortedMilestones.length > 0 && (hasPlayedBeyondLastPass || hasRunsBeyondLastPass)) {
        const allottedOvers = Number(inningsMeta?.allottedOvers) || 20;
        const endLabel = hasPlayedBeyondLastPass
            ? formatPhaseEndOver(actualBalls)
            : String(Math.max(prevOver + 1, allottedOvers));
        const effEndBalls = hasPlayedBeyondLastPass ? actualBalls : Math.max((prevOver + 1) * 6, allottedOvers * 6);
        const startOv = prevOver + 1;
        const derivedRuns = actualRuns - prevCum;
        const skippedStandards = [6, 10, 15].filter(m => m > prevOver && m * 6 < effEndBalls);
        const isMerged = skippedStandards.length > 0;

        let derivedWkts = null;
        if (wicketPhases && typeof wicketPhases === 'object') {
            if (startOv === 16) derivedWkts = wicketPhases['16-20'] ?? null;
            else if (startOv === 11) {
                const w11 = wicketPhases['11-15'], w16 = wicketPhases['16-20'];
                if (w11 !== null && w11 !== undefined && w16 !== null && w16 !== undefined) derivedWkts = w11 + w16;
            }
        } else if (actualWickets !== null && brackets.every(b => b.wickets !== null)) {
            const prevW = brackets.reduce((s, b) => s + (b.wickets || 0), 0);
            derivedWkts = Math.max(0, actualWickets - prevW);
        }

        if (derivedRuns >= 0) {
            finalPartialPhase = {
                phase: `${startOv}-${endLabel}`,
                startOver: startOv,
                endOver: oversPlayedStr || endLabel,
                runs: derivedRuns,
                wickets: derivedWkts,
                cumulativeStart: prevCum,
                cumulativeEnd: actualRuns,
                source: 'derived_from_total',
                split_available: !isMerged,
                overs_played: oversPlayedStr || endLabel,
                isPartial: effEndBalls < 120,
                status: 'derived_final_bracket',
                confidence: 95
            };
            brackets.push(finalPartialPhase);

            if (startOv === 16 && !isMerged) pitchStatsPhaseRuns.ov20 = derivedRuns;
            else if (startOv === 11 && effEndBalls <= 90 && !isMerged) pitchStatsPhaseRuns.ov15 = derivedRuns;
            else if (startOv === 7 && effEndBalls <= 60 && !isMerged) pitchStatsPhaseRuns.ov10 = derivedRuns;
        } else {
            errors.push(`Actual total (${actualRuns}) < last Pass (${prevOver}o=${prevCum})`);
        }
    }

    const sessions = PHASE_DEFINITIONS.map(def => {
        const exact = brackets.find(b => b.phase === def.key);
        if (exact) return exact;
        const derivedInSlot = (def.key === '16-20') ? brackets.find(b => b.startOver === 16 && b.source === 'derived_from_total') : null;
        if (derivedInSlot) return derivedInSlot;
        const reached = actualBalls === null || actualBalls >= def.endOver * 6;
        return {
            phase: def.key,
            runs: null,
            wickets: (wicketPhases && typeof wicketPhases === 'object') ? (wicketPhases[def.key] ?? null) : null,
            status: reached ? 'missing_milestone' : 'innings_ended_early',
            source: 'unavailable',
            split_available: false,
            confidence: 0
        };
    });

    const partialSessions = brackets.filter(b => b.source === 'derived_from_total' || b.split_available === false);
    const sumBrackets = brackets.reduce((s, b) => s + (b.runs ?? 0), 0);
    const reconciled = actualRuns !== null && brackets.length > 0 && sumBrackets === actualRuns;

    return {
        brackets,
        sessions,
        partialSessions,
        finalPartialPhase,
        pitchStatsPhaseRuns,
        rawSessionRows: rawExtractedRows,
        cumulativeMilestones: Object.fromEntries(sortedMilestones.map(m => [m.over, m.pass])),
        overs_played: oversPlayedStr,
        isShortenedInnings: isShortened,
        reconciled,
        dedupeLog,
        errors,
        warnings
    };
}


/**
 * V99 Auto-Derivation Helper:
 * If 1-6, 7-10, 11-15 phase runs exist and 16-20 (`ov20`) is blank/missing while `runs > (ov6 + ov10 + ov15)`,
 * automatically calculates `ov20 = runs - (ov6 + ov10 + ov15)` (never leaves 2nd innings last session blank!).
 * Also auto-derives missing `ov20Wkt` when earlier phase wickets exist and `wkts >= sum`.
 */
export function fillMissingFinalSessionFromTotal(innObj) {
    if (!innObj || typeof innObj !== 'object') return innObj;
    const toPos = (v) => (v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v))) ? Number(v) : null;

    const totalRuns = toPos(innObj.runs);
    const r6 = toPos(innObj.ov6);
    const r10 = toPos(innObj.ov10);
    const r15 = toPos(innObj.ov15);
    const r20 = toPos(innObj.ov20);
    const oversNum = toPos(innObj.overs);

    // Strictly derive final phase from observed session milestones + authoritative total (never guess earlier phases!)
    // Also recalculates a stale previously-derived ov20 (e.g. 31 from stale 134 -> 39 once total is fixed to 142).
    if (totalRuns !== null && totalRuns > 0 && r6 !== null && r10 !== null && r15 !== null) {
        const sum15 = r6 + r10 + r15;
        const rem = totalRuns - sum15;
        const derivedSlot = Array.isArray(innObj.partialSessions)
            ? innObj.partialSessions.find(p => p?.startOver === 16 && p?.source === 'derived_from_total')
            : null;
        const isMissingOrStaleDerived = (r20 === null || r20 === 0) || (derivedSlot && (sum15 + r20 !== totalRuns));

        if (isMissingOrStaleDerived && (rem > 0 || (rem === 0 && oversNum !== null && oversNum > 15))) {
            innObj.ov20 = rem;
            const endLbl = oversNum !== null && oversNum > 15 && oversNum < 20 ? String(oversNum) : '20';
            if (!Array.isArray(innObj.partialSessions)) innObj.partialSessions = [];
            if (derivedSlot) {
                derivedSlot.runs = rem;
                derivedSlot.phase = `16-${endLbl}`;
                derivedSlot.endOver = endLbl;
            } else {
                innObj.partialSessions.push({
                    phase: `16-${endLbl}`,
                    startOver: 16,
                    endOver: endLbl,
                    runs: rem,
                    source: 'derived_from_total',
                    split_available: true
                });
            }
        }
    } else if (totalRuns !== null && totalRuns > 0 && r6 !== null && r10 !== null && r15 === null && r20 === null && oversNum !== null && oversNum > 10 && oversNum <= 15) {
        const rem = totalRuns - (r6 + r10);
        if (rem >= 0) innObj.ov15 = rem;
    }

    const totalWkts = toPos(innObj.wkts);
    const w6 = toPos(innObj.ov6Wkt);
    const w10 = toPos(innObj.ov10Wkt);
    const w15 = toPos(innObj.ov15Wkt);
    const w20 = toPos(innObj.ov20Wkt);
    if (totalWkts !== null && w6 !== null && w10 !== null && w15 !== null && w20 === null) {
        const remW = totalWkts - (w6 + w10 + w15);
        if (remW >= 0 && (innObj.ov20 !== null && innObj.ov20 !== undefined)) {
            innObj.ov20Wkt = remW;
        }
    }
    return innObj;
}
