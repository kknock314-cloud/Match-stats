/**
 * PitchStats Pro V96 — Independent CREX Session Table & Phase-Wise Run Calculation Engine
 * Completely decoupled from OCR text extraction.
 *
 * Core Cricket Domain Rules Enforced:
 * 1. Preserves all 5 CREX Session Table columns independently: Session, Min, Max, Open, Pass.
 * 2. NEVER uses Min, Max, or Open as actual runs scored.
 * 3. Treats Pass strictly as CUMULATIVE innings runs at that over milestone (NOT phase runs).
 * 4. Dynamically handles:
 *    - Standard 20-over innings (1-6, 7-10, 11-15, 16-20)
 *    - Rain/DLS shortened innings (e.g., 17 overs: 1-6, 7-10, 11-17 or 11-15 + 16-17)
 *    - Early chases completed before 20 overs (e.g., 15 overs or 17 overs)
 *    - All-out innings before completing allotted overs
 *    - Missing intermediate milestones (e.g., missing 10-over Pass or 15-over Pass)
 *      without fabricating fake numbers!
 * 5. Never substitutes DLS target, revised target, or match margin for actual innings runs.
 */

import { parseCricketOverBall } from './ocr-fow-engine.js';

export const STANDARD_MILESTONES = [6, 10, 15, 20];

export const PHASE_DEFINITIONS = [
    { key: '1-6',   field: 'ov6',  startOver: 1,  endOver: 6,  prevMilestone: 0  },
    { key: '7-10',  field: 'ov10', startOver: 7,  endOver: 10, prevMilestone: 6  },
    { key: '11-15', field: 'ov15', startOver: 11, endOver: 15, prevMilestone: 10 },
    { key: '16-20', field: 'ov20', startOver: 16, endOver: 20, prevMilestone: 15 }
];

/**
 * Extracts a clean CREX Session Table row from coordinate-mapped row words.
 * Columns: Session | Min | Max | Open | [< / >] | Pass
 */
export function parseCrexSessionRow(row, colCenters) {
    const txt = String(row?.text || '').trim();
    const low = txt.toLowerCase();
    // Must match "<N> Over(s)" in left column
    const overM = low.match(/^(\d{1,2})\s*overs?\b/i);
    if (!overM) return null;

    const sessionOver = parseInt(overM[1], 10);
    if (!Number.isFinite(sessionOver) || sessionOver <= 0 || sessionOver > 50) return null;

    const cols = colCenters || { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 };
    const words = Array.isArray(row.words) ? row.words : [];

    let minVal = null;
    let maxVal = null;
    let openVal = null;
    let passVal = null;
    let passColor = null;
    let trend = null;
    const confs = [];

    if (words.length > 0) {
        for (const w of words) {
            if (w.nxc < 0.30) continue;
            const raw = String(w.text || '').trim();
            if (raw === '<' || raw === '>' || raw === '‹' || raw === '›') {
                trend = (raw === '<' || raw === '‹') ? '<' : '>';
                continue;
            }
            const clean = raw.replace(/[oO]/g, '0').replace(/[lI|!]/g, '1').replace(/[^0-9]/g, '');
            if (!clean || !/^\d{1,3}$/.test(clean)) continue;
            const num = parseInt(clean, 10);
            const dists = [
                ['min', Math.abs(w.nxc - cols.min)],
                ['max', Math.abs(w.nxc - cols.max)],
                ['open', Math.abs(w.nxc - cols.open)],
                ['pass', Math.abs(w.nxc - cols.pass)]
            ].sort((a, b) => a[1] - b[1]);

            if (dists[0][1] <= 0.085) {
                const slot = dists[0][0];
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
    } else {
        // Text-only fallback if row came without word bboxes (strictly keeps all 4 columns separate)
        const rest = txt.replace(/^(\d{1,2})\s*overs?\b/i, '').trim();
        const trendM = rest.match(/([<>])/);
        if (trendM) trend = trendM[1];
        const nums = rest.match(/\b\d{1,3}\b/g)?.map(n => parseInt(n, 10)) || [];
        if (nums.length >= 4) {
            minVal = nums[0];
            maxVal = nums[1];
            openVal = nums[2];
            passVal = nums[nums.length - 1];
        } else if (nums.length >= 1) {
            passVal = nums[nums.length - 1];
        }
    }

    // Validate Pass is a sensible cumulative cricket total
    if (passVal === null || passVal < 0 || passVal > 450) return null;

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
        confidence: confs.length ? Math.round(confs.reduce((a, b) => a + b, 0) / confs.length) : 85,
        rawText: txt
    };
}

/**
 * Formats an exact over boundary label cleanly (e.g. "17.0" -> "17", "18.2" -> "18.2").
 */
function formatPhaseEndOver(overStr, totalBalls) {
    if (!totalBalls || totalBalls <= 0) return String(overStr || '');
    const whole = Math.floor(totalBalls / 6);
    const rem = totalBalls % 6;
    return rem === 0 ? String(whole) : `${whole}.${rem}`;
}

/**
 * Core Phase-Wise Run Calculation Engine for a single innings.
 *
 * @param {Array} sessionRows   Extracted CREX Session Table rows [{ over, min, max, open, pass, ... }]
 * @param {Object} inningsMeta  Actual observed innings totals { totalRuns, wickets, overs, allottedOvers, isAllOut, isEarlyChase }
 * @param {Object} wicketPhases Optional validated phase wicket counts { '1-6': n, '7-10': n, '11-15': n, '16-20': n }
 * @returns {Object} Structured session calculation result with standard phases, partial/span phases, audit notes, and PitchStats map
 */
export function calculateInningsSessionPhases(sessionRows = [], inningsMeta = {}, wicketPhases = null) {
    const errors = [];
    const warnings = [];
    const rawExtractedRows = [];

    // 1. Deduplicate and sort cumulative Pass checkpoints strictly by over number
    const passByOver = new Map();
    for (const row of (sessionRows || [])) {
        if (!row || !Number.isFinite(Number(row.over)) || !Number.isFinite(Number(row.pass))) continue;
        const ov = Math.round(Number(row.over));
        const passVal = Math.round(Number(row.pass));
        if (ov <= 0 || passVal < 0) continue;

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

        const existing = passByOver.get(ov);
        if (!existing || (row.confidence ?? 85) >= (existing.confidence ?? 85)) {
            passByOver.set(ov, {
                over: ov,
                pass: passVal,
                source: 'pass_table',
                confidence: row.confidence ?? 85
            });
        }
    }

    // 2. Parse actual innings finish over/balls and actual final score (NEVER target/revisedTarget!)
    const actualRuns = (inningsMeta?.totalRuns !== null && inningsMeta?.totalRuns !== undefined && Number.isFinite(Number(inningsMeta.totalRuns)))
        ? Math.round(Number(inningsMeta.totalRuns))
        : null;
    const actualWickets = (inningsMeta?.wickets !== null && inningsMeta?.wickets !== undefined && Number.isFinite(Number(inningsMeta.wickets)))
        ? Math.round(Number(inningsMeta.wickets))
        : null;
    const parsedEndOver = (inningsMeta?.overs !== null && inningsMeta?.overs !== undefined && String(inningsMeta.overs).trim() !== '')
        ? parseCricketOverBall(inningsMeta.overs)
        : null;

    const actualBalls = parsedEndOver ? parsedEndOver.totalBalls : null;
    const actualDecimalOvers = actualBalls !== null ? (actualBalls / 6) : null;
    const allottedOvers = Number.isFinite(Number(inningsMeta?.allottedOvers)) ? Number(inningsMeta.allottedOvers) : 20;
    const isShortened = actualBalls !== null && actualBalls < 120; // < 20.0 overs

    // Validate monotonic cumulative Pass values (a later milestone cannot have fewer runs than an earlier milestone)
    const sortedMilestones = [...passByOver.values()].sort((a, b) => a.over - b.over);
    for (let i = 1; i < sortedMilestones.length; i++) {
        if (sortedMilestones[i].pass < sortedMilestones[i - 1].pass) {
            errors.push(`Non-monotonic Pass values: ${sortedMilestones[i - 1].over}o=${sortedMilestones[i - 1].pass} > ${sortedMilestones[i].over}o=${sortedMilestones[i].pass}`);
        }
    }

    // Check if an explicit final Pass checkpoint exists at the exact completed innings over (e.g., 17 Overs Pass = 163)
    const exactEndWholeOver = (actualBalls !== null && actualBalls % 6 === 0) ? (actualBalls / 6) : null;
    if (actualRuns !== null && exactEndWholeOver !== null && exactEndWholeOver > 0) {
        const endPass = passByOver.get(exactEndWholeOver);
        if (endPass && endPass.pass !== actualRuns) {
            warnings.push(`Final Pass at ${exactEndWholeOver}o (${endPass.pass}) differs from actual innings score (${actualRuns}); using actual innings score.`);
        }
    }

    // Build unified verified cumulative lookup (Pass milestones + verified actual final innings score)
    const getCumulativeAtStandardMilestone = (ov) => {
        // If innings finished BEFORE this milestone, it was never reached!
        if (actualBalls !== null && actualBalls < ov * 6) {
            return { value: null, status: 'innings_ended_early', source: 'unavailable', confidence: 0 };
        }
        // If innings finished EXACTLY at this milestone (e.g., 15.0 or 20.0), actual final score is authoritative
        if (actualBalls !== null && actualBalls === ov * 6 && actualRuns !== null) {
            const pRow = passByOver.get(ov);
            return {
                value: actualRuns,
                status: 'complete',
                source: pRow ? 'pass_and_final_verified' : 'actual_final_score',
                confidence: pRow ? Math.max(92, pRow.confidence) : 95
            };
        }
        const pRow = passByOver.get(ov);
        if (pRow) {
            return {
                value: pRow.pass,
                status: 'complete',
                source: 'pass_table',
                confidence: pRow.confidence
            };
        }
        return { value: null, status: 'missing_milestone', source: 'unavailable', confidence: 0 };
    };

    const sessions = [];
    const partialSessions = [];
    const pitchStatsPhaseRuns = { ov6: null, ov10: null, ov15: null, ov20: null };

    let lastVerifiedOver = 0;
    let lastVerifiedCum = 0;

    for (const def of PHASE_DEFINITIONS) {
        const phaseWktVal = (wicketPhases && wicketPhases[def.key] !== undefined) ? wicketPhases[def.key] : null;
        const milestoneReached = (actualBalls === null) || (actualBalls >= def.endOver * 6);

        if (!milestoneReached) {
            // Innings ended before completing this standard phase!
            sessions.push({
                phase: def.key,
                runs: null,
                wickets: phaseWktVal,
                status: 'innings_ended_early',
                isPartial: false,
                source: 'unavailable',
                confidence: 0
            });
            continue;
        }

        const currM = getCumulativeAtStandardMilestone(def.endOver);
        const prevM = def.prevMilestone === 0
            ? { value: 0, status: 'complete', source: 'start', confidence: 100 }
            : getCumulativeAtStandardMilestone(def.prevMilestone);

        if (currM.value !== null && prevM.value !== null) {
            const diffRuns = currM.value - prevM.value;
            if (diffRuns < 0) {
                errors.push(`Negative phase runs in ${def.key}: ${currM.value} - ${prevM.value} = ${diffRuns}`);
                sessions.push({
                    phase: def.key,
                    runs: null,
                    wickets: phaseWktVal,
                    status: 'validation_error',
                    isPartial: false,
                    source: 'invalid_negative_delta',
                    confidence: 0
                });
            } else {
                let src = def.prevMilestone === 0 ? 'pass_milestone' : 'pass_difference';
                if (currM.source === 'actual_final_score') {
                    src = isShortened ? 'early_finish_final_difference' : 'final_innings_difference';
                }
                sessions.push({
                    phase: def.key,
                    runs: diffRuns,
                    wickets: phaseWktVal,
                    status: 'complete',
                    isPartial: false,
                    cumulativeStart: prevM.value,
                    cumulativeEnd: currM.value,
                    source: src,
                    confidence: Math.min(currM.confidence, prevM.confidence)
                });
                pitchStatsPhaseRuns[def.field] = diffRuns;
            }
            lastVerifiedOver = def.endOver;
            lastVerifiedCum = currM.value;
        } else {
            // Milestone missing! Never fabricate. Check if we can record a verified multi-phase span when currM exists.
            const statusReason = currM.value === null ? 'missing_milestone' : 'missing_previous_milestone';
            sessions.push({
                phase: def.key,
                runs: null,
                wickets: phaseWktVal,
                status: statusReason,
                isPartial: false,
                source: 'unavailable',
                confidence: 0
            });

            if (currM.value !== null && lastVerifiedOver < def.endOver) {
                const spanRuns = currM.value - lastVerifiedCum;
                if (spanRuns >= 0) {
                    partialSessions.push({
                        phase: `${lastVerifiedOver + 1}-${def.endOver}`,
                        runs: spanRuns,
                        wickets: null,
                        status: 'combined_span_missing_intermediate',
                        isPartial: false,
                        isCombinedSpan: true,
                        cumulativeStart: lastVerifiedCum,
                        cumulativeEnd: currM.value,
                        source: 'verified_span_difference',
                        confidence: currM.confidence
                    });
                }
                lastVerifiedOver = def.endOver;
                lastVerifiedCum = currM.value;
            }
        }
    }

    // 3. Handle shortened innings / early chase / all-out final partial phase!
    // E.g.:
    //   - SYT 1st Inn: 6=55, 10=80, final=163 at 17.0 (no 15o Pass) -> lastVerifiedOver=10, final partial phase = "11-17" = 83 runs!
    //   - SYS 2nd Inn: 6=55, 10=96, 15=142, final=163 at 17.0 -> lastVerifiedOver=15, final partial phase = "16-17" = 21 runs!
    //   - All-out at 18.2 with 114 runs (15=97) -> lastVerifiedOver=15, final partial phase = "16-18.2" = 17 runs!
    let finalPartialPhase = null;
    if (actualBalls !== null && actualRuns !== null && actualBalls > lastVerifiedOver * 6) {
        // Also check if there is any non-standard Pass checkpoint between lastVerifiedOver and actualBalls
        const endLabel = formatPhaseEndOver(inningsMeta.overs, actualBalls);
        const startOv = lastVerifiedOver + 1;
        const partialRuns = actualRuns - lastVerifiedCum;
        if (partialRuns >= 0) {
            // Compute wickets in this partial phase from wicketPhases if exact alignment with 16-20
            let partialWkts = null;
            if (wicketPhases) {
                if (startOv === 16) partialWkts = wicketPhases['16-20'] ?? null;
                else if (startOv === 11) {
                    const w11 = wicketPhases['11-15'];
                    const w16 = wicketPhases['16-20'];
                    if (w11 !== null && w11 !== undefined && w16 !== null && w16 !== undefined) {
                        partialWkts = w11 + w16;
                    }
                }
            }
            finalPartialPhase = {
                phase: `${startOv}-${endLabel}`,
                runs: partialRuns,
                wickets: partialWkts,
                status: 'partial_final_phase',
                isPartial: true,
                actualEndOver: parsedEndOver.over,
                cumulativeStart: lastVerifiedCum,
                cumulativeEnd: actualRuns,
                source: actualBalls < allottedOvers * 6 ? 'early_finish_final_difference' : 'final_innings_difference',
                confidence: 94
            };
            partialSessions.push(finalPartialPhase);
        } else {
            errors.push(`Final innings runs (${actualRuns}) < previous milestone (${lastVerifiedOver}o=${lastVerifiedCum})`);
        }
    }

    // 4. Overall reconciliation check
    const completedSum = sessions.reduce((s, x) => s + (x.runs ?? 0), 0);
    const allStandardComplete = sessions.every(s => s.status === 'complete' && s.runs !== null);
    let reconciled = false;
    if (actualRuns !== null) {
        if (allStandardComplete && completedSum === actualRuns) {
            reconciled = true;
        } else if (finalPartialPhase && (completedSum + finalPartialPhase.runs) === actualRuns) {
            reconciled = true;
        } else if (!allStandardComplete && !finalPartialPhase && actualBalls !== null) {
            const reachedCompleteSum = sessions.filter(s => s.status === 'complete').reduce((a, b) => a + b.runs, 0);
            const spanSum = partialSessions.reduce((a, b) => a + (b.runs ?? 0), 0);
            if (reachedCompleteSum + spanSum === actualRuns) reconciled = true;
        }
    }

    return {
        sessions,
        partialSessions,
        finalPartialPhase,
        pitchStatsPhaseRuns,
        rawSessionRows: rawExtractedRows,
        cumulativeMilestones: Object.fromEntries(sortedMilestones.map(m => [m.over, m.pass])),
        isShortenedInnings: isShortened,
        reconciled,
        errors,
        warnings
    };
}
