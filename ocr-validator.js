/**
 * PitchStats Pro V97 — Cricket Rules Engine (R1, R2, R3, R4, R5)
 *
 * Enforces:
 * - R1: Strict non-player rejection & batter validity (4s*4 + 6s*6 <= R, SR ~= R/B*100, dismissal/table context).
 *       Impossible rows (e.g. R=5, B=1, 4s=5 -> 20 > 5) are DROPPED with a warning.
 * - R2: Header is the authoritative source of truth for innings total, wickets, and overs.
 *       Rows only VALIDATE against header — never overwrite header!
 * - R3: Bowler overs hard cap = Math.ceil(scheduledOvers / 5) (T20=4, T10=2, ODI=10) & ball digit <= 5.
 *       Cross-bowler constraint solver: if 1 bowler is invalid (e.g. Chris Green O=11, ECON=1.00 when
 *       innings=17.0=102 balls and others=96 balls), repairs O = 102 - 96 = 6 balls = 1.0 & recomputes ECON=11.00!
 *       Never lets an impossible O > cap survive; marks unresolvable fields `needs_review: true`.
 * - R4: Per-innings independent Session Table calculation with derived final brackets & merged-bracket detection.
 * - R5: Per-innings independent FOW over.ball bucketing with full stage logging & contiguity checks.
 */

import { normalizePlayerKey, cleanPlayerName, isNonPlayerLine } from './ocr-layout.js';
import { calculateInningsSessionPhases } from './ocr-session-engine.js';
import { classifyWicketsByPhase, parseCricketOverBall } from './ocr-fow-engine.js';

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

export function getMaxOversPerBowler(scheduledOvers = 20) {
    const sched = Number(scheduledOvers);
    if (!Number.isFinite(sched) || sched <= 0) return 4;
    return Math.ceil(sched / 5);
}

function isPlausibleDigitConfusion(a, b) {
    const sa = String(Math.round(a));
    const sb = String(Math.round(b));
    if (sa === sb) return true;
    if (Math.abs(sa.length - sb.length) > 1) return false;
    if (sa.length === sb.length) {
        let diffs = 0;
        for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) diffs++;
        return diffs <= 1;
    }
    return false;
}

/**
 * Rule R1 — Strict Batter Validation & Repair.
 * Returns { valid: true, batter } OR { valid: false, dropReason }.
 */
export function validateAndRepairBatter(batter) {
    const repairs = [];
    const warnings = [];
    const out = { ...batter };

    if (!out.name || isNonPlayerLine(out.name)) {
        return { valid: false, dropReason: `Blocked non-player batter text: "${out.name}"` };
    }

    let r = Math.max(0, Number(out.r) || 0);
    let b = Math.max(0, Number(out.b) || 0);
    let fours = Math.max(0, Number(out.fours) || 0);
    let sixes = Math.max(0, Number(out.sixes) || 0);
    const sr = (out.ocrSr !== null && out.ocrSr !== undefined && Number.isFinite(Number(out.ocrSr)))
        ? Number(out.ocrSr)
        : null;

    // Try SR math repair ONLY if a single-digit OCR error explains a mismatch cleanly
    if (sr !== null && b > 0 && sr >= 0 && sr <= 600) {
        const expectedSr = (r / b) * 100;
        if (Math.abs(expectedSr - sr) > 0.6) {
            const impliedR = Math.round((sr * b) / 100);
            const impliedSrCheck = (impliedR / b) * 100;
            const minBound = fours * 4 + sixes * 6;
            if (Math.abs(impliedSrCheck - sr) <= 0.6 && impliedR >= minBound && impliedR <= 350 && isPlausibleDigitConfusion(r, impliedR)) {
                repairs.push(`Batter ${out.name}: R ${r} -> ${impliedR} (SR ${sr} & B=${b})`);
                r = impliedR;
            } else if (sr > 0 && r > 0) {
                const impliedB = Math.round((r * 100) / sr);
                if (impliedB > 0 && impliedB <= 300 && Math.abs(((r / impliedB) * 100) - sr) <= 0.6 && isPlausibleDigitConfusion(b, impliedB)) {
                    repairs.push(`Batter ${out.name}: B ${b} -> ${impliedB} (SR ${sr} & R=${r})`);
                    b = impliedB;
                }
            }
        }
    }

    // Rule R1 hard check 1: 4s*4 + 6s*6 <= R
    const boundaryRuns = fours * 4 + sixes * 6;
    if (boundaryRuns > r) {
        return {
            valid: false,
            dropReason: `Dropped invalid batter "${out.name}": 4s*4 + 6s*6 (${boundaryRuns}) > R (${r})`
        };
    }

    // Rule R1 hard check 2: 4s + 6s <= B (when B > 0)
    if (b > 0 && (fours + sixes) > b) {
        return {
            valid: false,
            dropReason: `Dropped invalid batter "${out.name}": boundaries (${fours + sixes}) > balls (${b})`
        };
    }

    // Rule R1 hard check 3: SR ~= R/B*100 (+-0.5 tolerance for 1-decimal/2-decimal rounding)
    if (sr !== null && b > 0) {
        const calcSr = (r / b) * 100;
        if (Math.abs(calcSr - sr) > 1.0) {
            if (!out.hasDismissalText && !out.inConfirmedBatSection) {
                return {
                    valid: false,
                    dropReason: `Dropped unverified batter "${out.name}": SR mismatch (calc ${calcSr.toFixed(2)} vs OCR ${sr})`
                };
            }
            out.needs_review = true;
            warnings.push(`${out.name}: SR mismatch (calc ${calcSr.toFixed(2)} vs OCR ${sr})`);
        }
    }

    // Rule R1 check 4: must have OUT/NOT OUT/dismissal text OR come from confirmed batting section
    if (!out.hasDismissalText && !out.inConfirmedBatSection) {
        return {
            valid: false,
            dropReason: `Dropped "${out.name}": no dismissal/status line and outside confirmed batting table`
        };
    }

    out.r = r;
    out.b = b;
    out.fours = fours;
    out.sixes = sixes;
    out.repairs = repairs;
    out.warnings = warnings;
    return { valid: true, batter: out };
}

/**
 * Checks if a single bowler's overs value is valid under Rule R3.
 */
function isBowlerOversValid(oVal, rawO, maxOversCap, provider = '') {
    if (oVal === null || oVal === undefined || !Number.isFinite(Number(oVal))) return false;
    const o = Number(oVal);
    if (o <= 0 || o > maxOversCap) return false;

    const whole = Math.floor(o);
    const ballDigit = Math.round((o - whole) * 10);
    if (ballDigit < 0 || ballDigit > 5) return false;
    if (whole === maxOversCap && ballDigit > 0) return false;

    // On CREX, bowling O ALWAYS has a decimal point ("1.0", "2.0").
    // If rawO was integer-looking with >=2 digits (e.g. "10", "11", "20", "30"), decimal was dropped!
    if ((provider === 'crex-dark' || provider === 'crex-light') && rawO && /^\d{2,}$/.test(String(rawO))) {
        return false;
    }
    return true;
}

/**
 * Rule R3 — Bowling Unit Constraint Solver & Individual Repair.
 * Fixes Chris Green O="11", R=11, W=1, ECON=1.00 -> O=1.0, ECON=11.00 even though 11/11 == 1.00!
 */
export function repairBowlingUnitWithConstraints(bowlers = [], options = {}) {
    const scheduledOvers = options.scheduledOvers || 20;
    const inningsOversStr = options.inningsOversStr || null;
    const provider = options.provider || '';
    const maxCap = getMaxOversPerBowler(scheduledOvers);
    const maxCapBalls = maxCap * 6;
    const inningsParsed = inningsOversStr ? parseCricketOverBall(inningsOversStr) : null;
    const inningsBalls = inningsParsed ? inningsParsed.totalBalls : null;

    const repairs = [];
    const warnings = [];

    // Step 1: Tag every bowler for R3 overs validity & sanitize basic fields
    const list = bowlers.map(raw => {
        const bw = { ...raw, repairs: [], warnings: [], needs_review: false };
        bw.m = Math.max(0, Math.round(Number(bw.m) || 0));
        bw.r = Math.max(0, Math.round(Number(bw.r) || 0));
        bw.w = Math.min(10, Math.max(0, Math.round(Number(bw.w) || 0)));

        let o = Number(bw.o);
        let er = (bw.ocrEr !== null && bw.ocrEr !== undefined && Number.isFinite(Number(bw.ocrEr)))
            ? Number(bw.ocrEr)
            : null;

        // Fix obviously dropped decimal in ER when O is already valid (e.g. 545 -> 5.5, 117 -> 11.7)
        if (isBowlerOversValid(o, bw.rawO, maxCap, provider) && er !== null && er > 40) {
            const calcEr = bw.r / Math.max(0.166, oversToDecimal(o));
            if (Math.abs(er / 10 - calcEr) <= 0.35) {
                bw.repairs.push(`Bowler ${bw.name}: ER ${er} -> ${er / 10}`);
                er = er / 10;
            } else if (Math.abs(er / 100 - calcEr) <= 0.35) {
                bw.repairs.push(`Bowler ${bw.name}: ER ${er} -> ${er / 100}`);
                er = er / 100;
            }
        }

        bw.o = Number.isFinite(o) ? o : null;
        bw.ocrEr = er;
        bw._oValid = isBowlerOversValid(bw.o, bw.rawO, maxCap, provider);
        return bw;
    });

    // Step 2: Cross-bowler constraint repair (Rule R3 primary solver!)
    const invalidIndices = list.map((bw, idx) => (!bw._oValid ? idx : -1)).filter(idx => idx !== -1);

    if (invalidIndices.length === 1 && inningsBalls !== null && inningsBalls > 0) {
        const badIdx = invalidIndices[0];
        const badBw = list[badIdx];
        const otherBalls = list.reduce((s, bw, idx) => (idx === badIdx ? s : s + oversToBalls(bw.o)), 0);
        const remBalls = inningsBalls - otherBalls;

        if (remBalls > 0 && remBalls <= maxCapBalls) {
            const repairedO = ballsToOversNotation(remBalls);
            const recomputedEcon = Number((badBw.r / (remBalls / 6)).toFixed(2));
            const msg = `Bowler ${badBw.name}: O ${badBw.rawO || badBw.o} -> ${repairedO.toFixed(1)} via innings balls constraint (${inningsBalls} - ${otherBalls} = ${remBalls}b), recomputed ECON=${recomputedEcon.toFixed(2)}`;
            badBw.repairs.push(msg);
            repairs.push(msg);
            badBw.o = repairedO;
            badBw.ocrEr = recomputedEcon;
            badBw._oValid = true;
        }
    }

    // Step 3: Secondary single-bowler repair for any remaining invalid bowler (lost decimal like "10"->"1.0", "11"->"1.0"/"1.1", or R/ER when ER is sane)
    for (const bw of list) {
        if (!bw._oValid) {
            const rawStr = String(bw.rawO || bw.o || '').replace(/[^0-9]/g, '');
            let repaired = false;

            // Try restoring dropped decimal point on 2-digit integer (e.g. "20" -> 2.0, "34" -> 3.4)
            if (rawStr.length === 2) {
                const candWhole = parseInt(rawStr[0], 10);
                const candBall = parseInt(rawStr[1], 10);
                if (candWhole > 0 && candWhole <= maxCap && candBall <= 5 && !(candWhole === maxCap && candBall > 0)) {
                    const candO = Number(`${candWhole}.${candBall}`);
                    const candDec = candWhole + candBall / 6;
                    const calcEr = bw.r / candDec;
                    // Confirm with ECON if ECON is reasonable (not the corrupted 1.00 from 11/11)
                    if (bw.ocrEr !== null && Math.abs(calcEr - bw.ocrEr) <= 0.35) {
                        const msg = `Bowler ${bw.name}: restored lost decimal O ${rawStr} -> ${candO.toFixed(1)} (ER ${bw.ocrEr})`;
                        bw.repairs.push(msg);
                        repairs.push(msg);
                        bw.o = candO;
                        bw._oValid = true;
                        repaired = true;
                    }
                }
            }

            // Try ER-implied overs ONLY if implied overs <= maxCap and ER > 2.5 (avoids 11/11=1.00 trap!)
            if (!repaired && bw.ocrEr !== null && bw.ocrEr > 2.5 && bw.r > 0) {
                const impBalls = Math.round((bw.r / bw.ocrEr) * 6);
                if (impBalls > 0 && impBalls <= maxCapBalls) {
                    const impO = ballsToOversNotation(impBalls);
                    if (Math.abs((bw.r / (impBalls / 6)) - bw.ocrEr) <= 0.3) {
                        const msg = `Bowler ${bw.name}: O ${bw.o} -> ${impO.toFixed(1)} (R=${bw.r}, ER=${bw.ocrEr}, cap=${maxCap})`;
                        bw.repairs.push(msg);
                        repairs.push(msg);
                        bw.o = impO;
                        bw._oValid = true;
                        repaired = true;
                    }
                }
            }

            // Rule R3 strict guarantee: NEVER keep an impossible O > cap!
            if (!repaired) {
                const wMsg = `Bowler ${bw.name}: invalid overs "${bw.rawO || bw.o}" exceeds cap (${maxCap} ov) and could not be uniquely resolved — flagged needs_review`;
                bw.warnings.push(wMsg);
                warnings.push(wMsg);
                bw.o = null;
                bw.needs_review = true;
            }
        }

        if (bw.o !== null && bw.m > Math.floor(bw.o)) {
            const mMsg = `Bowler ${bw.name}: M ${bw.m} -> 0 (exceeds O=${bw.o})`;
            bw.repairs.push(mMsg);
            repairs.push(mMsg);
            bw.m = 0;
        }
        delete bw._oValid;
    }

    return { bowlers: list, repairs, warnings };
}

export function validateAndRepairBowler(bowler, options = {}) {
    const res = repairBowlingUnitWithConstraints([bowler], options);
    return res.bowlers[0];
}

export function linkDismissalsToBowlers(batters, bowlers) {
    const bowlerMap = bowlers.map(bw => {
        const clean = cleanPlayerName(bw.name);
        const low = clean.toLowerCase();
        const tokens = low.split(/\s+/).filter(Boolean);
        return { ref: bw, clean, low, key: normalizePlayerKey(clean), last: tokens[tokens.length - 1] || '' };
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
            return bowlerMap.find(b => b.last === cLast || b.low.includes(cLast) || cLow.includes(b.last)) || null;
        }
        return null;
    };

    for (const bat of batters) {
        if (!bat.dismissedBy) continue;
        const matched = matchBowler(bat.dismissedBy);
        if (matched) {
            bat.dismissedBy = matched.clean;
            if (!Array.isArray(matched.ref.dismissals)) matched.ref.dismissals = [];
            if (!matched.ref.dismissals.includes(bat.name)) matched.ref.dismissals.push(bat.name);
        }
    }
}

/**
 * Master merger & validator across 1 or more screenshots (Rule R1–R5).
 */
export function mergeAndValidateExtractions(frameResults = [], existingBatKeys = new Set(), existingBowlKeys = new Set(), options = {}) {
    const targetInnings = options.targetInnings === 2 ? 2 : 1;
    const format = options.format || 'T20';

    const batters = [];
    const batterIdxByKey = new Map();
    const rawBowlers = [];
    const bowlerIdxByKey = new Map();
    const fowByInnings = { 1: [], 2: [] };
    const fowStageLogs = [];
    const sessionRowsByInnings = { 1: [], 2: [] };
    const inningsHeaderMeta = { 1: {}, 2: {} };
    const powerplay = [];
    const ppKeySet = new Set();
    const didNotBatSet = new Set();
    const pageTypes = new Set();

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';
    let primaryProvider = 'crex-dark';
    const repairs = [];
    const warnings = [];
    const unsupportedMessages = [];

    for (const frame of frameResults) {
        if (!frame) continue;
        if (frame.provider) primaryProvider = frame.provider;
        if (frame.pageType) pageTypes.add(frame.pageType);
        if (frame.unsupported) {
            unsupportedMessages.push(frame.message || 'Unsupported page');
            warnings.push(frame.message || 'Unsupported page');
            continue;
        }

        if (frame.fowStageLog) fowStageLogs.push(frame.fowStageLog);
        if (frame.matchResultText && !matchResultText) matchResultText = frame.matchResultText;
        if (frame.matchResult) {
            matchResult = matchResult
                ? { ...matchResult, ...Object.fromEntries(Object.entries(frame.matchResult).filter(([, v]) => v !== null)) }
                : { ...frame.matchResult };
        }

        for (const innNo of [1, 2]) {
            const h = frame.inningsScoreHeader?.[innNo];
            if (h) {
                inningsHeaderMeta[innNo] = {
                    team: h.team || h.code || inningsHeaderMeta[innNo].team || null,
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
        if (frame.totalMeta && inningsHeaderMeta[frameInnNo].totalRuns == null) {
            inningsHeaderMeta[frameInnNo] = {
                team: frame.totalMeta.team || inningsHeaderMeta[frameInnNo].team || null,
                totalRuns: frame.totalMeta.runs ?? null,
                wickets: frame.totalMeta.wkts ?? null,
                overs: frame.totalMeta.oversStr || (frame.totalMeta.overs != null ? String(frame.totalMeta.overs) : null)
            };
        }

        (frame.didNotBat || []).forEach(n => didNotBatSet.add(n));

        // Rule R1: Validate & filter batters (drop invalid rows cleanly!)
        for (const rawBat of (frame.batters || [])) {
            const vRes = validateAndRepairBatter(rawBat);
            if (!vRes.valid) {
                warnings.push(vRes.dropReason);
                continue;
            }
            const bat = vRes.batter;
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
            } else {
                batterIdxByKey.set(key, batters.length);
                batters.push(bat);
            }
        }

        // Collect bowlers preserving exact vertical order before running unit-level R3 constraint solver
        for (const rawBowl of (frame.bowlers || [])) {
            if (isNonPlayerLine(rawBowl.name)) {
                warnings.push(`Blocked non-player bowler text: "${rawBowl.name}"`);
                continue;
            }
            const key = normalizePlayerKey(rawBowl.name);
            if (!key) continue;
            if (!bowlerIdxByKey.has(key)) {
                bowlerIdxByKey.set(key, rawBowlers.length);
                rawBowlers.push(rawBowl);
            }
        }

        for (const f of (frame.fow || [])) {
            fowByInnings[frameInnNo].push(f);
        }
        for (const pp of (frame.powerplay || [])) {
            const pk = `${pp.type.toLowerCase()}-${pp.oversRange}`;
            if (!ppKeySet.has(pk)) { ppKeySet.add(pk); powerplay.push(pp); }
        }
    }

    // Rule R2: Header is authoritative source of truth for active innings total, wickets, overs
    const activeHdr = inningsHeaderMeta[targetInnings] || {};
    const effTotalRuns = activeHdr.totalRuns ?? totalMeta?.runs ?? null;
    const effTotalWkts = activeHdr.wickets ?? totalMeta?.wkts ?? null;
    const effTotalOversStr = activeHdr.overs ?? totalMeta?.oversStr ?? (totalMeta?.overs != null ? String(totalMeta.overs) : null);
    const effTotalOvers = effTotalOversStr !== null ? parseFloat(effTotalOversStr) : null;

    // Determine scheduled overs for R3 bowler hard cap (T20=20->cap 4, T10=10->cap 2, ODI=50->cap 10)
    const scheduledOvers = matchResult?.reducedOvers || (format === 'ODI' ? 50 : (format === 'T10' ? 10 : 20));

    // Rule R3: Run unit-level bowler over constraint solver!
    const bowlSolved = repairBowlingUnitWithConstraints(rawBowlers, {
        scheduledOvers,
        inningsOversStr: effTotalOversStr,
        provider: primaryProvider
    });
    const bowlers = bowlSolved.bowlers;
    repairs.push(...bowlSolved.repairs);
    warnings.push(...bowlSolved.warnings);

    linkDismissalsToBowlers(batters, bowlers);

    // Run independent FOW (R5) & Session (R4) engines for BOTH innings!
    const inningsStructured = [];
    const inningsEngines = {};

    for (const innNo of [1, 2]) {
        const meta = inningsHeaderMeta[innNo] || {};
        const fowCalc = classifyWicketsByPhase(fowByInnings[innNo], meta.overs, meta.wickets);
        const sessCalc = calculateInningsSessionPhases(
            sessionRowsByInnings[innNo],
            {
                totalRuns: meta.totalRuns,
                wickets: meta.wickets,
                overs: meta.overs,
                allottedOvers: scheduledOvers
            },
            fowCalc.hasEvents ? fowCalc.phaseWickets : null
        );

        warnings.push(...fowCalc.warnings, ...sessCalc.warnings);
        if (sessCalc.errors.length) warnings.push(...sessCalc.errors);

        inningsEngines[innNo] = { meta, fowCalc, sessCalc };

        const hasAnyInnData = meta.totalRuns != null || fowCalc.hasEvents || sessCalc.rawSessionRows.length > 0 || innNo === targetInnings;
        if (hasAnyInnData) {
            inningsStructured.push({
                inningsNumber: innNo,
                team: meta.team || null,
                totalRuns: meta.totalRuns ?? null,
                wickets: meta.wickets ?? null,
                overs: meta.overs ?? null,
                sessions: sessCalc.brackets.map(b => ({
                    phase: b.phase,
                    runs: b.runs,
                    wickets: b.wickets,
                    source: b.source,
                    split_available: b.split_available,
                    overs_played: b.overs_played
                })),
                wickets_by_phase: fowCalc.wickets_by_phase,
                fowPartial: fowCalc.isPartial,
                fowMissingWickets: fowCalc.missingWickets,
                rawSessionTable: sessCalc.rawSessionRows,
                fallOfWickets: fowCalc.fallOfWickets,
                cumulativeWicketsAtMilestones: fowCalc.cumulativeAtMilestones
            });
        }
    }

    const activeEngine = inningsEngines[targetInnings];
    const activeFow = activeEngine.fowCalc;
    const activeSess = activeEngine.sessCalc;

    // Rule R2 cross-validation checks (validate rows against header without overwriting header!)
    const checks = [];
    const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
    const extrasRuns = extras ? (Number(extras.total) || 0) : 0;
    const computedTotalRuns = batRunsSum + extrasRuns;

    if (effTotalRuns !== null && batters.length > 0) {
        const diff = effTotalRuns - computedTotalRuns;
        checks.push({
            ok: diff === 0,
            label: diff === 0
                ? `Header runs verified: ${batRunsSum} + ${extrasRuns} extras = ${effTotalRuns}`
                : `Validation delta ${diff > 0 ? '+' : ''}${diff}: Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} vs Header(${effTotalRuns})`
        });
    }

    if (effTotalOversStr !== null && bowlers.length > 0) {
        const validBowlers = bowlers.filter(bw => bw.o !== null);
        const sumBalls = validBowlers.reduce((s, bw) => s + oversToBalls(bw.o), 0);
        const targetBalls = oversToBalls(effTotalOversStr);
        const sumOversDisp = ballsToOversString(sumBalls);
        checks.push({
            ok: sumBalls === targetBalls && validBowlers.length === bowlers.length,
            label: sumBalls === targetBalls
                ? `Overs verified: ${sumOversDisp} ov (header ${effTotalOversStr})`
                : `Overs sum ${sumOversDisp} vs Header ${effTotalOversStr}`
        });

        const sumBowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
        const wktOk = effTotalWkts === null || sumBowlWkts <= effTotalWkts;
        checks.push({
            ok: wktOk,
            label: `Bowler wickets: ${sumBowlWkts}w (Header: ${effTotalWkts ?? '-'}w)`
        });
    }

    if (activeFow.hasEvents) {
        const pw = activeFow.phaseWickets;
        checks.push({
            ok: !activeFow.isPartial,
            label: `Inn ${targetInnings} FOW (${activeFow.totalEvents}w${activeFow.isPartial ? ` • missing #${activeFow.missingWickets.join(',')}` : ''}): 1-6:${pw['1-6'] ?? '-'} | 7-10:${pw['7-10'] ?? '-'} | 11-15:${pw['11-15'] ?? '-'} | 16-20:${pw['16-20'] ?? '-'}`
        });
    }

    for (const innNo of [1, 2]) {
        const sc = inningsEngines[innNo].sessCalc;
        if (sc.brackets.length > 0) {
            const summaryStr = sc.brackets.map(b => `${b.phase}:${b.runs ?? '-'}${b.source === 'derived_from_total' ? '*' : ''}`).join(' | ');
            checks.push({ ok: sc.errors.length === 0, label: `Inn ${innNo} Phases: ${summaryStr}` });
        }
    }

    const structuredMatchOutput = {
        matchResult: {
            winner: matchResult?.winner ?? null,
            winnerCode: matchResult?.winnerCode ?? null,
            margin: matchResult?.margin ?? null,
            margin_type: matchResult?.margin_type ?? null,
            method: matchResult?.method ?? null,
            target: matchResult?.target ?? null,
            revisedTarget: matchResult?.revisedTarget ?? null,
            reducedOvers: matchResult?.reducedOvers ?? null,
            trophyVerified: matchResult?.trophyVerified ?? null
        },
        innings: inningsStructured
    };

    const newBatters = batters.filter(b => !existingBatKeys.has(normalizePlayerKey(b.name)));
    const newBowlers = bowlers.filter(bw => !existingBowlKeys.has(normalizePlayerKey(bw.name)));
    const skippedDuplicates = (batters.length - newBatters.length) + (bowlers.length - newBowlers.length);

    const allUnsupported = frameResults.length > 0 && frameResults.every(f => f?.unsupported);

    return {
        unsupported: allUnsupported,
        unsupportedMessage: allUnsupported ? (unsupportedMessages[0] || 'Unsupported page') : null,
        pageTypes: [...pageTypes],
        batters: newBatters,
        bowlers: newBowlers,
        allBatters: batters,
        allBowlers: bowlers,
        fow: activeFow.fallOfWickets,
        fowByInnings: { 1: inningsEngines[1].fowCalc, 2: inningsEngines[2].fowCalc },
        fowStageLogs,
        sessionsByInnings: { 1: inningsEngines[1].sessCalc, 2: inningsEngines[2].sessCalc },
        inningsHeaderMeta,
        powerplay,
        didNotBat: [...didNotBatSet],
        extras,
        // Rule R2: header totalMeta is ALWAYS preserved as source of truth!
        totalMeta: effTotalRuns !== null
            ? { runs: effTotalRuns, wkts: effTotalWkts, overs: effTotalOvers, oversStr: effTotalOversStr, team: activeHdr.team || null }
            : totalMeta,
        matchResult,
        matchResultText,
        phaseWkts: activeFow.hasEvents ? activeFow.pitchStatsPhaseWkts : null,
        phaseRuns: activeSess.brackets.length > 0 ? activeSess.pitchStatsPhaseRuns : null,
        structuredMatchOutput,
        checks,
        repairs,
        warnings,
        skippedDuplicates
    };
}
