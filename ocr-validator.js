/**
 * PitchStats Pro V96 — Cricket-Specific Context-Aware OCR Correction,
 * Mathematical Validation, Dual-Innings Session & FOW Orchestration,
 * and Canonical Structured Match JSON Output Builder
 */

import { normalizePlayerKey, cleanPlayerName, isMatchResultOrBannerLine } from './ocr-layout.js';
import { calculateInningsSessionPhases } from './ocr-session-engine.js';
import { classifyWicketsByPhase, normalizeAndSortFallOfWickets, parseCricketOverBall } from './ocr-fow-engine.js';

export function oversToBalls(oVal) {
    const parsed = parseCricketOverBall(oVal);
    if (parsed) return parsed.totalBalls;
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

export function ballsToOversString(totalBalls) {
    const b = Math.max(0, Math.round(totalBalls));
    return `${Math.floor(b / 6)}.${b % 6}`;
}

export function oversToDecimal(oVal) {
    return oversToBalls(oVal) / 6;
}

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
 * Context-aware bowling validator & mathematical repair:
 * - Fixes dropped decimal in ER (e.g. 545 -> 5.5, 117 -> 11.7)
 * - Fixes misread Overs (e.g. Chris Green O=11, R=11, ER=11.00 -> O=1.0! or O=40 -> 4.0)
 * - Enforces strict 6-ball over notation (.0 to .5 for completed bowler spells)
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

    // 1. Repair dropped decimal in ER (e.g. 545 -> 5.5 or 117 -> 11.7)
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

    // 2. Repair invalid 6-ball over notation or out-of-range overs
    if (!Number.isFinite(o) || o <= 0 || o > 20 || Math.round((o - Math.floor(o)) * 10) >= 6) {
        if (er !== null && er > 0 && r > 0) {
            const impliedBalls = Math.round((r / er) * 6);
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

    // 3. Cross-check ER = R / decO (catches Chris Green O=11, R=11, ER=11.00 -> O=1.0!)
    const decO = oversToDecimal(o);
    if (er !== null && er > 0 && decO > 0) {
        const expectedEr = r / decO;
        if (Math.abs(expectedEr - er) > 0.45) {
            // Prioritize repairing O when O > 4 in T20 (e.g. O=11 when R=11, ER=11.0 -> impliedO=1.0!)
            const impliedBalls = Math.round((r / er) * 6);
            const impliedO = ballsToOversNotation(impliedBalls);
            const impliedErViaO = impliedBalls > 0 ? (r / (impliedBalls / 6)) : -1;

            if (impliedO > 0 && impliedO <= 10 && Math.abs(impliedErViaO - er) <= 0.25 && (o > 4 || isPlausibleDigitConfusion(o, impliedO))) {
                repairs.push(`Bowler ${out.name}: O ${o} -> ${impliedO} (verified by R=${r} & ER=${er})`);
                o = impliedO;
            } else {
                const impliedR = Math.round(er * decO);
                if (Math.abs((impliedR / decO) - er) <= 0.25 && isPlausibleDigitConfusion(r, impliedR)) {
                    repairs.push(`Bowler ${out.name}: R ${r} -> ${impliedR} (verified by O=${o} & ER=${er})`);
                    r = impliedR;
                } else if (impliedO > 0 && impliedO <= 20 && Math.abs(impliedErViaO - er) <= 0.25) {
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
 * Merges multiple frames (including mixed CREX Batting, Bowling, FOW, and dual-innings Session Table),
 * maintains strict separation between Innings 1 and Innings 2, and outputs BOTH:
 *   - Backward-compatible active-innings PitchStats fields (`batters`, `bowlers`, `fow`, `phaseRuns`, `phaseWkts`, `extras`, `totalMeta`)
 *   - Complete dual-innings `structuredMatchOutput` matching the canonical JSON schema.
 */
export function mergeAndValidateExtractions(frameResults = [], existingBatKeys = new Set(), existingBowlKeys = new Set(), options = {}) {
    const targetInnings = options.targetInnings === 2 ? 2 : 1;

    const batters = [];
    const batterIdxByKey = new Map();
    const bowlers = [];
    const bowlerIdxByKey = new Map();
    const fowByInnings = { 1: [], 2: [] };
    const sessionRowsByInnings = { 1: [], 2: [] };
    const inningsHeaderMeta = { 1: {}, 2: {} };
    const powerplay = [];
    const ppKeySet = new Set();
    const didNotBatSet = new Set();
    const screenProfiles = new Set();

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';
    const repairs = [];
    const warnings = [];

    for (const frame of frameResults) {
        if (!frame) continue;
        (frame.screenClassification?.profiles || []).forEach(p => screenProfiles.add(p));

        if (frame.matchResultText && !matchResultText) matchResultText = frame.matchResultText;
        if (frame.matchResult) {
            matchResult = matchResult
                ? { ...matchResult, ...Object.fromEntries(Object.entries(frame.matchResult).filter(([, v]) => v !== null)) }
                : { ...frame.matchResult };
        }

        // Capture dual-innings actual scores from top header pills
        for (const innNo of [1, 2]) {
            const h = frame.inningsScoreHeader?.[innNo];
            if (h) {
                inningsHeaderMeta[innNo] = {
                    team: h.team || inningsHeaderMeta[innNo].team || null,
                    totalRuns: h.totalRuns ?? inningsHeaderMeta[innNo].totalRuns ?? null,
                    wickets: h.wickets ?? inningsHeaderMeta[innNo].wickets ?? null,
                    overs: h.overs ?? inningsHeaderMeta[innNo].overs ?? null
                };
            }
            if (frame.sessionTeamLabels?.[innNo] && !inningsHeaderMeta[innNo].team) {
                inningsHeaderMeta[innNo].team = frame.sessionTeamLabels[innNo];
            }
            if (Array.isArray(frame.sessionTablesByInnings?.[innNo])) {
                sessionRowsByInnings[innNo].push(...frame.sessionTablesByInnings[innNo]);
            }
        }

        const frameInnNo = frame.activeInnings || targetInnings;

        if (frame.extras && (!extras || frame.extras.total >= extras.total)) extras = frame.extras;
        if (frame.totalMeta && (!totalMeta || (frame.totalMeta.runs > 0 && !totalMeta.runs))) {
            totalMeta = { ...(totalMeta || {}), ...frame.totalMeta };
        }
        if (frame.totalMeta && !inningsHeaderMeta[frameInnNo].totalRuns) {
            inningsHeaderMeta[frameInnNo] = {
                team: frame.totalMeta.team || inningsHeaderMeta[frameInnNo].team || null,
                totalRuns: frame.totalMeta.runs ?? null,
                wickets: frame.totalMeta.wkts ?? null,
                overs: frame.totalMeta.oversStr || (frame.totalMeta.overs != null ? String(frame.totalMeta.overs) : null)
            };
        }

        (frame.didNotBat || []).forEach(n => didNotBatSet.add(n));

        // Batters (anti-contamination double check!)
        for (const rawBat of (frame.batters || [])) {
            if (isMatchResultOrBannerLine(rawBat.name)) {
                warnings.push(`Blocked match-result contamination from batters: "${rawBat.name}"`);
                continue;
            }
            const bat = validateAndRepairBatter(rawBat);
            repairs.push(...bat.repairs);
            warnings.push(...bat.warnings);
            const key = normalizePlayerKey(bat.name);
            if (!key) continue;

            if (batterIdxByKey.has(key)) {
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

        // Bowlers
        for (const rawBowl of (frame.bowlers || [])) {
            if (isMatchResultOrBannerLine(rawBowl.name)) {
                warnings.push(`Blocked match-result contamination from bowlers: "${rawBowl.name}"`);
                continue;
            }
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

        // Fall of Wickets routed to the exact detected innings (1 or 2)!
        for (const f of (frame.fow || [])) {
            fowByInnings[frameInnNo].push(f);
        }

        for (const pp of (frame.powerplay || [])) {
            const pk = `${pp.type.toLowerCase()}-${pp.oversRange}`;
            if (!ppKeySet.has(pk)) {
                ppKeySet.add(pk);
                powerplay.push(pp);
            }
        }
    }

    linkDismissalsToBowlers(batters, bowlers);

    // Run independent FOW & Session engines for BOTH innings!
    const inningsStructured = [];
    const inningsEngines = {};

    for (const innNo of [1, 2]) {
        const meta = inningsHeaderMeta[innNo] || {};
        const fowCalc = classifyWicketsByPhase(fowByInnings[innNo], meta.overs);
        const sessCalc = calculateInningsSessionPhases(
            sessionRowsByInnings[innNo],
            {
                totalRuns: meta.totalRuns,
                wickets: meta.wickets,
                overs: meta.overs,
                allottedOvers: matchResult?.reducedOvers || 20
            },
            fowCalc.hasEvents ? fowCalc.phaseWickets : null
        );

        warnings.push(...sessCalc.warnings);
        if (sessCalc.errors.length) warnings.push(...sessCalc.errors);

        inningsEngines[innNo] = { meta, fowCalc, sessCalc };

        // Only include innings in JSON output if we actually have data for it (or it's inn 1)
        const hasAnyInnData = meta.totalRuns !== null || fowCalc.hasEvents || sessCalc.rawSessionRows.length > 0 || innNo === targetInnings;
        if (hasAnyInnData) {
            inningsStructured.push({
                inningsNumber: innNo,
                team: meta.team || null,
                totalRuns: meta.totalRuns ?? null,
                wickets: meta.wickets ?? null,
                overs: meta.overs ?? null,
                sessions: sessCalc.sessions.map(s => ({
                    phase: s.phase,
                    runs: s.runs,
                    wickets: s.wickets,
                    status: s.status,
                    source: s.source
                })),
                partialSessions: sessCalc.partialSessions,
                rawSessionTable: sessCalc.rawSessionRows,
                fallOfWickets: fowCalc.fallOfWickets.map(e => ({
                    wicket: e.wicket,
                    score: e.score,
                    over: e.over,
                    batsman: e.batsman
                })),
                cumulativeWicketsAtMilestones: fowCalc.cumulativeAtMilestones
            });
        }
    }

    const activeEngine = inningsEngines[targetInnings];
    const activeFow = activeEngine.fowCalc;
    const activeSess = activeEngine.sessCalc;

    // Cross-validation checks for the active innings
    const checks = [];
    const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
    const extrasRuns = extras ? (Number(extras.total) || 0) : 0;
    const computedTotalRuns = batRunsSum + extrasRuns;

    const effTotalRuns = totalMeta?.runs ?? inningsHeaderMeta[targetInnings]?.totalRuns ?? null;
    const effTotalWkts = totalMeta?.wkts ?? inningsHeaderMeta[targetInnings]?.wickets ?? null;
    const effTotalOvers = totalMeta?.overs ?? (inningsHeaderMeta[targetInnings]?.overs ? parseFloat(inningsHeaderMeta[targetInnings].overs) : null);

    if (effTotalRuns !== null && batters.length > 0) {
        const diff = effTotalRuns - computedTotalRuns;
        if (diff === 0) {
            checks.push({ ok: true, label: `Runs verified: ${batRunsSum} + ${extrasRuns} extras = ${effTotalRuns}` });
        } else {
            checks.push({ ok: false, label: `Runs delta ${diff > 0 ? '+' : ''}${diff}: Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} vs Total(${effTotalRuns})` });
        }
    }

    if (effTotalOvers !== null && bowlers.length > 0) {
        const sumBalls = bowlers.reduce((s, bw) => s + oversToBalls(bw.o), 0);
        const targetBalls = oversToBalls(effTotalOvers);
        const sumOversDisp = ballsToOversString(sumBalls);
        if (sumBalls === targetBalls) {
            checks.push({ ok: true, label: `Overs verified: ${sumOversDisp} ov` });
        } else {
            checks.push({ ok: false, label: `Overs sum ${sumOversDisp} vs Innings ${effTotalOvers}` });
        }

        const sumBowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
        const runOuts = batters.filter(b => b.dismissalMode === 'run_out' || b.runOut).length;
        const expectedBowlWkts = Math.max(0, (effTotalWkts || 0) - runOuts);
        if (sumBowlWkts === expectedBowlWkts || sumBowlWkts === effTotalWkts) {
            checks.push({ ok: true, label: `Bowler wickets verified: ${sumBowlWkts}w${runOuts ? ` + ${runOuts} run-out` : ''}` });
        } else {
            checks.push({ ok: false, label: `Bowler wkts (${sumBowlWkts}) + run-outs (${runOuts}) vs Total wkts (${effTotalWkts})` });
        }
    }

    if (activeFow.hasEvents) {
        const pw = activeFow.phaseWickets;
        checks.push({ ok: true, label: `Inn ${targetInnings} FOW (${activeFow.totalEvents}w): 1-6:${pw['1-6'] ?? '-'} | 7-10:${pw['7-10'] ?? '-'} | 11-15:${pw['11-15'] ?? '-'} | 16-20:${pw['16-20'] ?? '-'}` });
    }

    for (const innNo of [1, 2]) {
        const sc = inningsEngines[innNo].sessCalc;
        if (sc.rawSessionRows.length > 0) {
            const summaryStr = sc.sessions.map(s => `${s.phase}:${s.runs ?? '-'}`).join(' | ');
            const partialStr = sc.finalPartialPhase ? ` • Partial ${sc.finalPartialPhase.phase}:${sc.finalPartialPhase.runs}` : '';
            checks.push({ ok: sc.errors.length === 0, label: `Inn ${innNo} Sessions: ${summaryStr}${partialStr}` });
        }
    }

    const structuredMatchOutput = {
        matchResult: {
            winner: matchResult?.winner ?? null,
            margin: matchResult?.margin ?? null,
            resultType: matchResult?.resultType ?? null,
            method: matchResult?.method ?? null,
            target: matchResult?.target ?? null,
            revisedTarget: matchResult?.revisedTarget ?? null,
            reducedOvers: matchResult?.reducedOvers ?? null
        },
        innings: inningsStructured
    };

    const newBatters = batters.filter(b => !existingBatKeys.has(normalizePlayerKey(b.name)));
    const newBowlers = bowlers.filter(bw => !existingBowlKeys.has(normalizePlayerKey(bw.name)));
    const skippedDuplicates = (batters.length - newBatters.length) + (bowlers.length - newBowlers.length);

    return {
        batters: newBatters,
        bowlers: newBowlers,
        allBatters: batters,
        allBowlers: bowlers,
        fow: activeFow.fallOfWickets,
        fowByInnings: { 1: inningsEngines[1].fowCalc, 2: inningsEngines[2].fowCalc },
        sessionsByInnings: { 1: inningsEngines[1].sessCalc, 2: inningsEngines[2].sessCalc },
        inningsHeaderMeta,
        powerplay,
        didNotBat: [...didNotBatSet],
        extras,
        totalMeta: totalMeta || (effTotalRuns !== null ? { runs: effTotalRuns, wkts: effTotalWkts, overs: effTotalOvers } : null),
        matchResult,
        matchResultText,
        phaseWkts: activeFow.hasEvents ? activeFow.pitchStatsPhaseWkts : null,
        phaseRuns: activeSess.rawSessionRows.length > 0 ? activeSess.pitchStatsPhaseRuns : null,
        screenProfiles: [...screenProfiles],
        structuredMatchOutput,
        checks,
        repairs,
        warnings,
        skippedDuplicates,
        reconciledRuns: effTotalRuns ? Math.max(effTotalRuns, computedTotalRuns) : computedTotalRuns
    };
}
