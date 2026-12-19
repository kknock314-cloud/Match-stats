/**
 * PitchStats Pro V95 — Cricket-Specific Context-Aware OCR Correction,
 * Mathematical Validation, Cross-Linking & Order-Preserving Multi-SS Merger
 */

import { normalizePlayerKey, cleanPlayerName } from './ocr-layout.js';

export function oversToBalls(oVal) {
    const n = Number(oVal);
    if (!Number.isFinite(n) || n < 0) return 0;
    const whole = Math.floor(n);
    const fracBalls = Math.round((n - whole) * 10);
    return whole * 6 + Math.min(5, Math.max(0, fracBalls));
}

export function ballsToOversNotation(totalBalls) {
    const b = Math.max(0, Math.round(totalBalls));
    return Number(`${Math.floor(b / 6)}.${b % 6}`);
}

export function oversToDecimal(oVal) {
    const b = oversToBalls(oVal);
    return b / 6;
}

/**
 * Checks if two integers are plausible 1-digit OCR confusions (e.g. 20 <-> 29, 5 <-> 6, 8 <-> 3, 1 <-> 7).
 */
function isPlausibleDigitConfusion(a, b) {
    const sa = String(Math.round(a));
    const sb = String(Math.round(b));
    if (sa === sb) return true;
    if (Math.abs(sa.length - sb.length) > 1) return false;
    if (sa.length === sb.length) {
        let diffs = 0;
        for (let i = 0; i < sa.length; i++) {
            if (sa[i] !== sb[i]) diffs++;
        }
        return diffs <= 1;
    }
    return false;
}

/**
 * Context-aware batting row validator & mathematical repair:
 * 1. Enforces R >= 4*fours + 6*sixes.
 * 2. Uses Strike Rate equation SR = (R / B) * 100 to detect & repair OCR digit errors
 *    (e.g. David Miller R=20, B=18, SR=161.11 -> impliedR = round(161.11*18/100) = 29!).
 * 3. Checks implied balls if B was misread.
 */
export function validateAndRepairBatter(batter) {
    const repairs = [];
    const warnings = [];
    const out = { ...batter };

    let r = Math.max(0, Number(out.r) || 0);
    let b = Math.max(0, Number(out.b) || 0);
    let fours = Math.max(0, Number(out.fours) || 0);
    let sixes = Math.max(0, Number(out.sixes) || 0);
    const sr = (out.ocrSr !== null && out.ocrSr !== undefined && Number.isFinite(Number(out.ocrSr)))
        ? Number(out.ocrSr)
        : null;

    // Boundary lower bound check
    const minBoundaryRuns = fours * 4 + sixes * 6;
    if (fours > b && b > 0 && fours <= 70) {
        warnings.push(`4s (${fours}) > balls (${b})`);
    }

    if (sr !== null && b > 0 && sr >= 0 && sr <= 600) {
        const expectedSr = (r / b) * 100;
        if (Math.abs(expectedSr - sr) > 1.8) {
            const impliedR = Math.round((sr * b) / 100);
            const impliedSrCheck = (impliedR / b) * 100;
            const srMatchesImpliedR = Math.abs(impliedSrCheck - sr) <= 0.85;

            if (srMatchesImpliedR && impliedR >= minBoundaryRuns && impliedR <= 350 &&
                (isPlausibleDigitConfusion(r, impliedR) || r < minBoundaryRuns)) {
                repairs.push(`Batter ${out.name}: R ${r} -> ${impliedR} (verified by SR ${sr} & B=${b})`);
                r = impliedR;
            } else if (sr > 0 && r > 0) {
                // Maybe balls B was misread
                const impliedB = Math.round((r * 100) / sr);
                if (impliedB > 0 && impliedB <= 300 && Math.abs(((r / impliedB) * 100) - sr) <= 0.85 &&
                    isPlausibleDigitConfusion(b, impliedB)) {
                    repairs.push(`Batter ${out.name}: B ${b} -> ${impliedB} (verified by SR ${sr} & R=${r})`);
                    b = impliedB;
                } else {
                    warnings.push(`${out.name}: SR mismatch (calc ${expectedSr.toFixed(1)} vs OCR ${sr})`);
                }
            }
        }
    }

    if (r < fours * 4 + sixes * 6) {
        // Check if 4s or 6s was misread (e.g. 0 read as 6 or 8)
        if (r === 0 && (fours > 0 || sixes > 0)) {
            repairs.push(`Batter ${out.name}: reset impossible boundaries (${fours}x4, ${sixes}x6) on 0 runs`);
            fours = 0;
            sixes = 0;
        } else {
            warnings.push(`${out.name}: R (${r}) < boundary runs (${fours * 4 + sixes * 6})`);
        }
    }

    out.r = r;
    out.b = b;
    out.fours = fours;
    out.sixes = sixes;
    out.repairs = repairs;
    out.warnings = warnings;
    return out;
}

/**
 * Context-aware bowling row validator & mathematical repair:
 * 1. Enforces strict 6-ball over notation (.0 to .5).
 * 2. Repairs dropped decimal in ER (e.g. 545 -> 5.5, 117 -> 11.7) or O (e.g. 40 -> 4.0) via ER = R / decO.
 * 3. Repairs maiden M <= floor(O) and W <= 10.
 */
export function validateAndRepairBowler(bowler) {
    const repairs = [];
    const warnings = [];
    const out = { ...bowler };

    let o = Number(out.o);
    let m = Math.max(0, Math.round(Number(out.m) || 0));
    let r = Math.max(0, Math.round(Number(out.r) || 0));
    let w = Math.max(0, Math.round(Number(out.w) || 0));
    let er = (out.ocrEr !== null && out.ocrEr !== undefined && Number.isFinite(Number(out.ocrEr)))
        ? Number(out.ocrEr)
        : null;

    // Repair dropped decimal point in ER (e.g. 545 -> 5.5 or 117 -> 11.7)
    if (er !== null && er > 40 && o > 0 && o <= 20) {
        const calcEr = r / Math.max(0.166, oversToDecimal(o));
        const div10 = er / 10;
        const div100 = er / 100;
        if (Math.abs(div10 - calcEr) <= 0.35) {
            repairs.push(`Bowler ${out.name}: ER ${er} -> ${div10}`);
            er = div10;
        } else if (Math.abs(div100 - calcEr) <= 0.35) {
            repairs.push(`Bowler ${out.name}: ER ${er} -> ${div100}`);
            er = div100;
        }
    }

    // Repair invalid 6-ball over notation (e.g. 4.6 -> 5.0, or 545 -> 5.5, or 40 -> 4.0)
    if (!Number.isFinite(o) || o <= 0 || o > 20 || Math.round((o - Math.floor(o)) * 10) >= 6) {
        if (er !== null && er > 0 && r > 0) {
            const impliedDec = r / er;
            const impliedBalls = Math.round(impliedDec * 6);
            const impliedO = ballsToOversNotation(impliedBalls);
            if (impliedO > 0 && impliedO <= 20) {
                repairs.push(`Bowler ${out.name}: O ${out.o} -> ${impliedO} (via R=${r}, ER=${er})`);
                o = impliedO;
            }
        } else if (Number.isFinite(o) && o > 20 && o % 10 === 0 && o / 10 <= 20) {
            repairs.push(`Bowler ${out.name}: O ${o} -> ${o / 10}`);
            o = o / 10;
        } else if (Number.isFinite(o) && Math.round((o - Math.floor(o)) * 10) >= 6) {
            const fixedO = Math.floor(o) + 1;
            repairs.push(`Bowler ${out.name}: invalid 6-ball over ${o} -> ${fixedO}`);
            o = fixedO;
        }
    }

    // Cross-check ER = R / decO
    const decO = oversToDecimal(o);
    if (er !== null && er > 0 && decO > 0) {
        const expectedEr = r / decO;
        if (Math.abs(expectedEr - er) > 0.45) {
            // Check if R was misread by 1 digit
            const impliedR = Math.round(er * decO);
            if (Math.abs((impliedR / decO) - er) <= 0.25 && isPlausibleDigitConfusion(r, impliedR)) {
                repairs.push(`Bowler ${out.name}: R ${r} -> ${impliedR} (verified by O=${o} & ER=${er})`);
                r = impliedR;
            } else {
                // Check if O was misread
                const impliedBalls = Math.round((r / er) * 6);
                const impliedO = ballsToOversNotation(impliedBalls);
                if (impliedO > 0 && impliedO <= 20 && Math.abs((r / oversToDecimal(impliedO)) - er) <= 0.25) {
                    repairs.push(`Bowler ${out.name}: O ${o} -> ${impliedO} (verified by R=${r} & ER=${er})`);
                    o = impliedO;
                } else {
                    warnings.push(`${out.name}: ER mismatch (calc ${expectedEr.toFixed(2)} vs OCR ${er})`);
                }
            }
        }
    }

    if (m > Math.floor(o)) {
        repairs.push(`Bowler ${out.name}: M ${m} -> 0 (exceeds overs ${o})`);
        m = 0;
    }
    if (w > 10) {
        warnings.push(`${out.name}: W (${w}) clamped to 10`);
        w = 10;
    }

    out.o = o;
    out.m = m;
    out.r = r;
    out.w = w;
    out.repairs = repairs;
    out.warnings = warnings;
    return out;
}

/**
 * Converts Fall of Wickets array into phase-wise wicket counts (1-6, 7-10, 11-15, 16-20).
 */
export function computePhaseWicketsFromFow(fowList = []) {
    if (!Array.isArray(fowList) || fowList.length === 0) return null;
    const counts = { ov6Wkt: 0, ov10Wkt: 0, ov15Wkt: 0, ov20Wkt: 0 };
    for (const item of fowList) {
        const ov = Number(item.over);
        if (!Number.isFinite(ov) || ov < 0) continue;
        if (ov <= 6.0) counts.ov6Wkt++;
        else if (ov <= 10.0) counts.ov10Wkt++;
        else if (ov <= 15.0) counts.ov15Wkt++;
        else counts.ov20Wkt++;
    }
    return counts;
}

/**
 * Converts cumulative Session Pass scores (6, 10, 15, 20 Overs) into individual phase-bracket runs.
 */
export function computePhaseRunsFromSessionPass(sessionPass = {}, actualFinalRuns = null) {
    const p6 = Number.isFinite(sessionPass[6]) ? sessionPass[6] : null;
    const p10 = Number.isFinite(sessionPass[10]) ? sessionPass[10] : null;
    const p15 = Number.isFinite(sessionPass[15]) ? sessionPass[15] : null;
    const p20 = Number.isFinite(sessionPass[20]) ? sessionPass[20] : (Number.isFinite(actualFinalRuns) ? actualFinalRuns : null);

    if (p6 === null && p10 === null && p15 === null) return null;
    return {
        ov6: p6,
        ov10: (p6 !== null && p10 !== null && p10 >= p6) ? (p10 - p6) : null,
        ov15: (p10 !== null && p15 !== null && p15 >= p10) ? (p15 - p10) : null,
        ov20: (p15 !== null && p20 !== null && p20 >= p15) ? (p20 - p15) : null
    };
}

/**
 * Links batter.dismissedBy names to canonical bowler names (handles surname-only like "Bazley" -> "James Bazley")
 * and populates bowler.dismissals lists automatically.
 */
export function linkDismissalsToBowlers(batters, bowlers) {
    const bowlerMap = bowlers.map(bw => {
        const clean = cleanPlayerName(bw.name);
        const low = clean.toLowerCase();
        const tokens = low.split(/\s+/).filter(Boolean);
        return {
            ref: bw,
            clean,
            low,
            key: normalizePlayerKey(clean),
            last: tokens[tokens.length - 1] || ''
        };
    });

    const matchBowler = (rawName) => {
        const c = cleanPlayerName(rawName);
        if (!c) return null;
        const cKey = normalizePlayerKey(c);
        const exact = bowlerMap.find(b => b.key === cKey);
        if (exact) return exact;
        const cLow = c.toLowerCase();
        const cParts = cLow.split(/\s+/).filter(Boolean);
        const cLast = cParts[cParts.length - 1] || '';
        if (cLast.length >= 4) {
            const byLast = bowlerMap.find(b => b.last === cLast || b.low.includes(cLast) || cLow.includes(b.last));
            if (byLast) return byLast;
        }
        return null;
    };

    for (const bat of batters) {
        if (!bat.dismissedBy) continue;
        const matched = matchBowler(bat.dismissedBy);
        if (matched) {
            bat.dismissedBy = matched.clean;
            if (!Array.isArray(matched.ref.dismissals)) matched.ref.dismissals = [];
            if (!matched.ref.dismissals.includes(bat.name)) {
                matched.ref.dismissals.push(bat.name);
            }
        }
    }
}

/**
 * Merges multiple overlapping screenshots while strictly preserving batting & bowling order.
 * If the same player appears in SS1 (clipped/partial) and SS2 (full), upgrades fields in-place
 * WITHOUT duplicating or scrambling player order!
 */
export function mergeAndValidateExtractions(frameResults = [], existingBatKeys = new Set(), existingBowlKeys = new Set()) {
    const batters = [];
    const batterIdxByKey = new Map();
    const bowlers = [];
    const bowlerIdxByKey = new Map();
    const fow = [];
    const fowKeySet = new Set();
    const powerplay = [];
    const ppKeySet = new Set();
    const sessionPass = {};
    const didNotBatSet = new Set();

    let extras = null;
    let totalMeta = null;
    let matchResultText = '';
    const repairs = [];
    const warnings = [];

    for (const frame of frameResults) {
        if (!frame) continue;
        if (frame.matchResultText && !matchResultText) matchResultText = frame.matchResultText;
        if (frame.extras && (!extras || frame.extras.total >= extras.total)) extras = frame.extras;
        if (frame.totalMeta && (!totalMeta || (frame.totalMeta.runs > 0 && !totalMeta.runs))) {
            totalMeta = { ...(totalMeta || {}), ...frame.totalMeta };
        }
        if (frame.sessionPass) {
            Object.assign(sessionPass, frame.sessionPass);
        }
        (frame.didNotBat || []).forEach(n => didNotBatSet.add(n));

        // Merge batters preserving exact appearance order
        for (const rawBat of (frame.batters || [])) {
            const bat = validateAndRepairBatter(rawBat);
            repairs.push(...bat.repairs);
            warnings.push(...bat.warnings);
            const key = normalizePlayerKey(bat.name);
            if (!key) continue;

            if (batterIdxByKey.has(key)) {
                // Upgrade existing row if new scan has dismissal info or higher confidence
                const existing = batters[batterIdxByKey.get(key)];
                if (!existing.dismissedBy && bat.dismissedBy) existing.dismissedBy = bat.dismissedBy;
                if ((!existing.dismissalText || existing.dismissalText === '') && bat.dismissalText) {
                    existing.dismissalText = bat.dismissalText;
                    existing.dismissalMode = bat.dismissalMode;
                    existing.status = bat.status;
                    if (bat.runOut) existing.runOut = true;
                    if (bat.retiredHurt) existing.retiredHurt = true;
                }
                if ((bat.confidence || 0) > (existing.confidence || 0) && bat.warnings.length === 0) {
                    existing.r = bat.r;
                    existing.b = bat.b;
                    existing.fours = bat.fours;
                    existing.sixes = bat.sixes;
                }
            } else {
                batterIdxByKey.set(key, batters.length);
                batters.push(bat);
            }
        }

        // Merge bowlers preserving exact appearance order
        for (const rawBowl of (frame.bowlers || [])) {
            const bw = validateAndRepairBowler(rawBowl);
            repairs.push(...bw.repairs);
            warnings.push(...bw.warnings);
            const key = normalizePlayerKey(bw.name);
            if (!key) continue;

            if (bowlerIdxByKey.has(key)) {
                const existing = bowlers[bowlerIdxByKey.get(key)];
                if ((bw.confidence || 0) > (existing.confidence || 0) && bw.warnings.length === 0) {
                    existing.o = bw.o;
                    existing.m = bw.m;
                    existing.r = bw.r;
                    existing.w = bw.w;
                }
            } else {
                bowlerIdxByKey.set(key, bowlers.length);
                bowlers.push(bw);
            }
        }

        // Merge FOW strictly sorted by wicket number / over
        for (const f of (frame.fow || [])) {
            const fk = `${f.wktNo}-${f.score}-${f.over}`;
            if (!fowKeySet.has(fk)) {
                fowKeySet.add(fk);
                fow.push(f);
            }
        }

        for (const pp of (frame.powerplay || [])) {
            const pk = `${pp.type.toLowerCase()}-${pp.oversRange}`;
            if (!ppKeySet.has(pk)) {
                ppKeySet.add(pk);
                powerplay.push(pp);
            }
        }
    }

    fow.sort((a, b) => (a.wktNo - b.wktNo) || (a.over - b.over));

    // Cross-link dismissals to bowlers
    linkDismissalsToBowlers(batters, bowlers);

    // Cross-validate Innings Totals, Overs, and Wickets
    const checks = [];
    const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
    const extrasRuns = extras ? (Number(extras.total) || 0) : 0;
    const computedTotalRuns = batRunsSum + extrasRuns;

    if (totalMeta && batters.length > 0) {
        const diff = totalMeta.runs - computedTotalRuns;
        if (diff === 0) {
            checks.push({ ok: true, label: `Runs verified: ${batRunsSum} + ${extrasRuns} extras = ${totalMeta.runs}` });
        } else {
            checks.push({ ok: false, label: `Runs delta ${diff > 0 ? '+' : ''}${diff}: Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} vs Total(${totalMeta.runs})` });
            warnings.push(`Batters + Extras (${computedTotalRuns}) != Total (${totalMeta.runs})`);
        }
    }

    if (totalMeta && bowlers.length > 0) {
        const sumBalls = bowlers.reduce((s, bw) => s + oversToBalls(bw.o), 0);
        const targetBalls = oversToBalls(totalMeta.overs);
        const sumOversDisp = ballsToOversNotation(sumBalls);
        if (sumBalls === targetBalls) {
            checks.push({ ok: true, label: `Overs verified: ${sumOversDisp} ov` });
        } else {
            checks.push({ ok: false, label: `Overs sum ${sumOversDisp} vs Innings ${totalMeta.overs}` });
        }

        const sumBowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
        const runOuts = batters.filter(b => b.dismissalMode === 'run_out' || b.runOut).length;
        const expectedBowlWkts = Math.max(0, (totalMeta.wkts || 0) - runOuts);
        if (sumBowlWkts === expectedBowlWkts || sumBowlWkts === totalMeta.wkts) {
            checks.push({ ok: true, label: `Bowler wickets verified: ${sumBowlWkts}w${runOuts ? ` + ${runOuts} run-out` : ''}` });
        } else {
            checks.push({ ok: false, label: `Bowler wkts (${sumBowlWkts}) + run-outs (${runOuts}) vs Total wkts (${totalMeta.wkts})` });
        }
    }

    // Filter out players already present in UI modal (if caller passed existing keys)
    const newBatters = batters.filter(b => !existingBatKeys.has(normalizePlayerKey(b.name)));
    const newBowlers = bowlers.filter(bw => !existingBowlKeys.has(normalizePlayerKey(bw.name)));
    const skippedDuplicates = (batters.length - newBatters.length) + (bowlers.length - newBowlers.length);

    const phaseWkts = computePhaseWicketsFromFow(fow);
    const phaseRuns = computePhaseRunsFromSessionPass(sessionPass, totalMeta?.runs ?? null);

    return {
        batters: newBatters,
        bowlers: newBowlers,
        allBatters: batters,
        allBowlers: bowlers,
        fow,
        powerplay,
        didNotBat: [...didNotBatSet],
        extras,
        totalMeta,
        matchResultText,
        phaseWkts,
        phaseRuns,
        checks,
        repairs,
        warnings,
        skippedDuplicates,
        reconciledRuns: totalMeta?.runs ? Math.max(totalMeta.runs, computedTotalRuns) : computedTotalRuns
    };
}
