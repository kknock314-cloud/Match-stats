/**
 * PitchStats Pro V98 — Strict Mode-Isolated Cricket Validator, Alias Resolver & Per-Type Dedupe Engine
 */

import { normalizePlayerKey, cleanPlayerName, isNonPlayerLine, SCAN_MODE_LABELS } from './ocr-layout.js';
import { calculateInningsSessionPhases } from './ocr-session-engine.js';
import { classifyWicketsByPhase, crossCheckFowWithBatters, parseCricketOverBall } from './ocr-fow-engine.js';

export function oversToBalls(oVal) {
    const parsed = parseCricketOverBall(oVal, { allowBallSix: false });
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

/**
 * Alias-aware canonical key for bowlers/batters:
 *   "Sean Anthony Abbott" == "S A Abbott" == "Sean Abbott" -> "s_abbott"
 *   "H Kerr" == "Hayden Kerr" -> "h_kerr"
 */
export function canonicalAliasKey(name) {
    const clean = cleanPlayerName(name).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const parts = clean.split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0];
    const firstInitial = parts[0][0];
    const surname = parts[parts.length - 1];
    return `${firstInitial}_${surname}`;
}

function isPlausibleDigitConfusion(a, b) {
    const sa = String(Math.round(a)), sb = String(Math.round(b));
    if (sa === sb) return true;
    if (Math.abs(sa.length - sb.length) > 1) return false;
    if (sa.length === sb.length) {
        let diffs = 0;
        for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) diffs++;
        return diffs <= 1;
    }
    return false;
}

export function validateAndRepairBatter(batter) {
    const repairs = [], warnings = [];
    const out = { ...batter };

    if (!out.name || isNonPlayerLine(out.name)) {
        return { valid: false, dropReason: `Blocked non-player batter text: "${out.name}"` };
    }

    let r = Math.max(0, Number(out.r) || 0);
    let b = Math.max(0, Number(out.b) || 0);
    let fours = Math.max(0, Number(out.fours) || 0);
    let sixes = Math.max(0, Number(out.sixes) || 0);
    const sr = (out.ocrSr !== null && out.ocrSr !== undefined && Number.isFinite(Number(out.ocrSr))) ? Number(out.ocrSr) : null;

    if (sr !== null && b > 0 && sr >= 0 && sr <= 600) {
        const expectedSr = (r / b) * 100;
        if (Math.abs(expectedSr - sr) > 0.6) {
            const impliedR = Math.round((sr * b) / 100);
            const minBound = fours * 4 + sixes * 6;
            if (Math.abs(((impliedR / b) * 100) - sr) <= 0.6 && impliedR >= minBound && impliedR <= 350 && isPlausibleDigitConfusion(r, impliedR)) {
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

    const boundaryRuns = fours * 4 + sixes * 6;
    if (boundaryRuns > r) {
        return { valid: false, dropReason: `Dropped invalid batter "${out.name}": 4s*4 + 6s*6 (${boundaryRuns}) > R (${r})` };
    }
    if (b > 0 && (fours + sixes) > b) {
        return { valid: false, dropReason: `Dropped invalid batter "${out.name}": boundaries (${fours + sixes}) > balls (${b})` };
    }
    if (sr !== null && b > 0) {
        const calcSr = (r / b) * 100;
        if (Math.abs(calcSr - sr) > 1.0) {
            if (!out.hasDismissalText && !out.inConfirmedBatSection) {
                return { valid: false, dropReason: `Dropped unverified batter "${out.name}": SR mismatch (calc ${calcSr.toFixed(2)} vs OCR ${sr})` };
            }
            out.needs_review = true;
            warnings.push(`${out.name}: SR mismatch (calc ${calcSr.toFixed(2)} vs OCR ${sr})`);
        }
    }
    if (!out.hasDismissalText && !out.inConfirmedBatSection) {
        return { valid: false, dropReason: `Dropped "${out.name}": no dismissal/status text and outside confirmed batting table` };
    }

    out.r = r; out.b = b; out.fours = fours; out.sixes = sixes;
    out.repairs = repairs; out.warnings = warnings;
    return { valid: true, batter: out };
}

function isBowlerOversValid(oVal, rawO, maxOversCap, provider = '') {
    if (oVal === null || oVal === undefined || !Number.isFinite(Number(oVal))) return false;
    const o = Number(oVal);
    if (o <= 0 || o > maxOversCap) return false;
    const whole = Math.floor(o);
    const ballDigit = Math.round((o - whole) * 10);
    if (ballDigit < 0 || ballDigit > 5) return false;
    if (whole === maxOversCap && ballDigit > 0) return false;
    if ((provider === 'crex-dark' || provider === 'crex-light') && rawO && /^\d{2,}$/.test(String(rawO))) return false;
    return true;
}

export function repairBowlingUnitWithConstraints(bowlers = [], options = {}) {
    const scheduledOvers = options.scheduledOvers || 20;
    const inningsOversStr = options.inningsOversStr || null;
    const provider = options.provider || '';
    const maxCap = getMaxOversPerBowler(scheduledOvers);
    const maxCapBalls = maxCap * 6;
    const inningsParsed = inningsOversStr ? parseCricketOverBall(inningsOversStr, { allowBallSix: false }) : null;
    const inningsBalls = inningsParsed ? inningsParsed.totalBalls : null;

    const repairs = [], warnings = [];

    const list = bowlers.map(raw => {
        const bw = { ...raw, repairs: [], warnings: [], needs_review: false };
        bw.m = Math.max(0, Math.round(Number(bw.m) || 0));
        bw.r = Math.max(0, Math.round(Number(bw.r) || 0));
        bw.w = Math.min(10, Math.max(0, Math.round(Number(bw.w) || 0)));

        let o = Number(bw.o);
        let er = (bw.ocrEr !== null && bw.ocrEr !== undefined && Number.isFinite(Number(bw.ocrEr))) ? Number(bw.ocrEr) : null;

        if (isBowlerOversValid(o, bw.rawO, maxCap, provider) && er !== null && er > 40) {
            const calcEr = bw.r / Math.max(0.166, oversToDecimal(o));
            if (Math.abs(er / 10 - calcEr) <= 0.35) { bw.repairs.push(`Bowler ${bw.name}: Eco ${er} -> ${er / 10}`); er = er / 10; }
            else if (Math.abs(er / 100 - calcEr) <= 0.35) { bw.repairs.push(`Bowler ${bw.name}: Eco ${er} -> ${er / 100}`); er = er / 100; }
        }

        bw.o = Number.isFinite(o) ? o : null;
        bw.ocrEr = er;
        bw._oValid = isBowlerOversValid(bw.o, bw.rawO, maxCap, provider);
        return bw;
    });

    const invalidIndices = list.map((bw, idx) => (!bw._oValid ? idx : -1)).filter(idx => idx !== -1);

    if (invalidIndices.length === 1 && inningsBalls !== null && inningsBalls > 0) {
        const badIdx = invalidIndices[0];
        const badBw = list[badIdx];
        const otherBalls = list.reduce((s, bw, idx) => (idx === badIdx ? s : s + oversToBalls(bw.o)), 0);
        const remBalls = inningsBalls - otherBalls;
        if (remBalls > 0 && remBalls <= maxCapBalls) {
            const repairedO = ballsToOversNotation(remBalls);
            const recomputedEcon = Number((badBw.r / (remBalls / 6)).toFixed(2));
            const msg = `Bowler ${badBw.name}: O ${badBw.rawO || badBw.o} -> ${repairedO.toFixed(1)} via innings constraint (${inningsBalls}-${otherBalls}=${remBalls}b), Eco=${recomputedEcon.toFixed(2)}`;
            badBw.repairs.push(msg);
            repairs.push(msg);
            badBw.o = repairedO;
            badBw.ocrEr = recomputedEcon;
            badBw._oValid = true;
        }
    }

    for (const bw of list) {
        if (!bw._oValid) {
            const rawStr = String(bw.rawO || bw.o || '').replace(/[^0-9]/g, '');
            let repaired = false;

            if (rawStr.length === 2) {
                const cw = parseInt(rawStr[0], 10), cb = parseInt(rawStr[1], 10);
                if (cw > 0 && cw <= maxCap && cb <= 5 && !(cw === maxCap && cb > 0)) {
                    const candO = Number(`${cw}.${cb}`);
                    const calcEr = bw.r / (cw + cb / 6);
                    if (bw.ocrEr !== null && Math.abs(calcEr - bw.ocrEr) <= 0.35) {
                        const msg = `Bowler ${bw.name}: restored decimal O ${rawStr} -> ${candO.toFixed(1)}`;
                        bw.repairs.push(msg); repairs.push(msg);
                        bw.o = candO; bw._oValid = true; repaired = true;
                    }
                }
            }
            if (!repaired && bw.ocrEr !== null && bw.ocrEr > 2.5 && bw.r > 0) {
                const impBalls = Math.round((bw.r / bw.ocrEr) * 6);
                if (impBalls > 0 && impBalls <= maxCapBalls) {
                    const impO = ballsToOversNotation(impBalls);
                    if (Math.abs((bw.r / (impBalls / 6)) - bw.ocrEr) <= 0.3) {
                        const msg = `Bowler ${bw.name}: O ${bw.o} -> ${impO.toFixed(1)} (R=${bw.r}, Eco=${bw.ocrEr})`;
                        bw.repairs.push(msg); repairs.push(msg);
                        bw.o = impO; bw._oValid = true; repaired = true;
                    }
                }
            }
            if (!repaired) {
                const wMsg = `Bowler ${bw.name}: invalid overs "${bw.rawO || bw.o}" exceeds cap (${maxCap} ov) — flagged needs_review`;
                bw.warnings.push(wMsg); warnings.push(wMsg);
                bw.o = null; bw.needs_review = true;
            }
        }
        if (bw.o !== null && bw.m > Math.floor(bw.o)) {
            const mMsg = `Bowler ${bw.name}: M ${bw.m} -> 0 (exceeds O=${bw.o})`;
            bw.repairs.push(mMsg); repairs.push(mMsg);
            bw.m = 0;
        }
        delete bw._oValid;
    }

    return { bowlers: list, repairs, warnings };
}

/**
 * Maps abbreviated bowler names in batting dismissals ("H Kerr", "Dwarshuis", "Chohan", "D Sams")
 * to full bowling card names by exact match, surname + first initial, or unique surname!
 */
export function linkDismissalsToBowlers(batters, bowlers) {
    const bowlerList = bowlers.map(bw => {
        const clean = cleanPlayerName(bw.name);
        const low = clean.toLowerCase();
        const parts = low.split(/\s+/).filter(Boolean);
        return {
            ref: bw,
            clean,
            low,
            key: normalizePlayerKey(clean),
            aliasKey: canonicalAliasKey(clean),
            firstInit: parts[0]?.[0] || '',
            last: parts[parts.length - 1] || ''
        };
    });

    const matchBowler = (rawName) => {
        const c = cleanPlayerName(rawName);
        if (!c) return null;
        const cKey = normalizePlayerKey(c);
        const exact = bowlerList.find(b => b.key === cKey);
        if (exact) return exact;

        const cAlias = canonicalAliasKey(c);
        if (cAlias.includes('_')) {
            const byAlias = bowlerList.find(b => b.aliasKey === cAlias);
            if (byAlias) return byAlias;
        }

        const cParts = c.toLowerCase().split(/\s+/).filter(Boolean);
        const cLast = cParts[cParts.length - 1] || '';
        if (cLast.length >= 4) {
            const surnameMatches = bowlerList.filter(b => b.last === cLast);
            if (surnameMatches.length === 1) return surnameMatches[0];
            if (surnameMatches.length > 1 && cParts.length >= 2) {
                const init = cParts[0][0];
                const byInit = surnameMatches.find(b => b.firstInit === init);
                if (byInit) return byInit;
            }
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
 * Mode-isolated merger & validator (Addendum v3 Section 1):
 * - Deduplicates STRICTLY per record type with logged reasons (`dedupeLog`).
 * - Single-section modes (`bat`, `bowl`, `session`, `fow`) return ONLY their own record type and ONLY their own checks!
 * - Re-uploading the same image re-scans and merges by key instead of rejecting the image.
 */
export function mergeAndValidateExtractions(frameResults = [], existingBatKeys = new Set(), existingBowlKeys = new Set(), options = {}) {
    const scanMode = options.scanMode || 'auto';
    const allowBat = scanMode === 'auto' || scanMode === 'bat';
    const allowBowl = scanMode === 'auto' || scanMode === 'bowl';
    const allowSession = scanMode === 'auto' || scanMode === 'session';
    const allowFow = scanMode === 'auto' || scanMode === 'fow';
    const allowHeaderWrite = scanMode === 'auto';

    const targetInnings = options.targetInnings === 2 ? 2 : 1;
    const format = options.format || 'T20';

    const batters = [];
    const batterIdxByKey = new Map();
    const rawBowlers = [];
    const bowlerIdxByKey = new Map();
    const fowByInnings = { 1: [], 2: [] };
    const fowStageLogs = [];
    const sessionRowsByInnings = { 1: [], 2: [] };
    const existingMatchMeta = options.existingMatchMeta || {};
    const inningsHeaderMeta = {
        1: {
            team: existingMatchMeta[1]?.team || null,
            totalRuns: existingMatchMeta[1]?.runs > 0 ? Number(existingMatchMeta[1].runs) : null,
            wickets: existingMatchMeta[1]?.wkts != null && existingMatchMeta[1]?.runs > 0 ? Number(existingMatchMeta[1].wkts) : null,
            overs: existingMatchMeta[1]?.overs > 0 ? String(existingMatchMeta[1].overs) : null
        },
        2: {
            team: existingMatchMeta[2]?.team || null,
            totalRuns: existingMatchMeta[2]?.runs > 0 ? Number(existingMatchMeta[2].runs) : null,
            wickets: existingMatchMeta[2]?.wkts != null && existingMatchMeta[2]?.runs > 0 ? Number(existingMatchMeta[2].wkts) : null,
            overs: existingMatchMeta[2]?.overs > 0 ? String(existingMatchMeta[2].overs) : null
        }
    };
    const powerplay = [];
    const ppKeySet = new Set();
    const didNotBatSet = new Set();
    const pageTypes = new Set();
    const dedupeLog = [];

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';
    let appBarMeta = null;
    let primaryProvider = 'crex-dark';
    const repairs = [];
    const warnings = [];
    const unsupportedMessages = [];

    for (const frame of frameResults) {
        if (!frame) continue;
        if (frame.provider) primaryProvider = frame.provider;
        if (frame.pageType) pageTypes.add(frame.pageType);
        if (frame.appBarMeta?.matchNumber && !appBarMeta) appBarMeta = frame.appBarMeta;
        if (Array.isArray(frame.warnings)) warnings.push(...frame.warnings);

        if (frame.unsupported) {
            unsupportedMessages.push(frame.message || 'Unsupported page');
            continue;
        }

        if (frame.fowStageLog) fowStageLogs.push(frame.fowStageLog);
        if (frame.matchResultText && !matchResultText) matchResultText = frame.matchResultText;
        if (frame.matchResult) {
            matchResult = matchResult
                ? { ...matchResult, ...Object.fromEntries(Object.entries(frame.matchResult).filter(([, v]) => v !== null)) }
                : { ...frame.matchResult };
        }

        // Read header scores in ALL modes (for validation & innings routing!)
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
            if (allowSession && Array.isArray(frame.sessionTablesByInnings?.[innNo])) {
                sessionRowsByInnings[innNo].push(...frame.sessionTablesByInnings[innNo]);
            }
        }

        const frameInnNo = frame.activeInnings || targetInnings;

        if (allowBat && frame.extras && (!extras || frame.extras.total >= extras.total)) extras = frame.extras;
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

        // 1. Batters: dedupe key = (innings, normalized name)
        if (allowBat) {
            for (const rawBat of (frame.batters || [])) {
                const vRes = validateAndRepairBatter(rawBat);
                if (!vRes.valid) { warnings.push(vRes.dropReason); continue; }
                const bat = vRes.batter;
                repairs.push(...bat.repairs);
                warnings.push(...bat.warnings);
                const normName = normalizePlayerKey(bat.name);
                if (!normName) continue;
                const dedupeKey = `inn${frameInnNo}::bat:${normName}`;

                if (batterIdxByKey.has(dedupeKey)) {
                    const existing = batters[batterIdxByKey.get(dedupeKey)];
                    let merged = false;
                    if (!existing.dismissedBy && bat.dismissedBy) { existing.dismissedBy = bat.dismissedBy; merged = true; }
                    if ((!existing.dismissalText || existing.dismissalText === '') && bat.dismissalText) {
                        existing.dismissalText = bat.dismissalText;
                        existing.dismissalMode = bat.dismissalMode;
                        existing.status = bat.status;
                        if (bat.runOut) existing.runOut = true;
                        if (bat.retiredHurt) existing.retiredHurt = true;
                        merged = true;
                    }
                    if (bat.isCaptain) existing.isCaptain = true;
                    if (bat.isKeeper) existing.isKeeper = true;
                    dedupeLog.push({ recordType: 'batter', key: dedupeKey, rule: 'batter_key=(innings,normalized_name)', action: merged ? 'merged_upgraded' : 'skipped_duplicate', item: bat.name });
                } else {
                    batterIdxByKey.set(dedupeKey, batters.length);
                    batters.push(bat);
                }
            }
        }

        // 2. Bowlers: dedupe key = (innings, canonical alias key — merges Sean Anthony Abbott / S A Abbott / Sean Abbott)
        if (allowBowl) {
            for (const rawBowl of (frame.bowlers || [])) {
                if (isNonPlayerLine(rawBowl.name)) {
                    warnings.push(`Blocked non-player bowler text: "${rawBowl.name}"`);
                    continue;
                }
                const aliasK = canonicalAliasKey(rawBowl.name) || normalizePlayerKey(rawBowl.name);
                if (!aliasK) continue;
                const dedupeKey = `inn${frameInnNo}::bowl:${aliasK}`;
                if (bowlerIdxByKey.has(dedupeKey)) {
                    const existing = rawBowlers[bowlerIdxByKey.get(dedupeKey)];
                    const upgrade = (rawBowl.confidence || 0) > (existing.confidence || 0);
                    dedupeLog.push({ recordType: 'bowler', key: dedupeKey, rule: 'bowler_key=(innings,alias_name)', action: upgrade ? 'merged_upgraded' : 'skipped_duplicate', item: rawBowl.name });
                    if (upgrade) rawBowlers[bowlerIdxByKey.get(dedupeKey)] = { ...existing, ...rawBowl };
                } else {
                    bowlerIdxByKey.set(dedupeKey, rawBowlers.length);
                    rawBowlers.push(rawBowl);
                }
            }
        }

        // 3. FOW: strictly gated by allowFow
        if (allowFow) {
            for (const f of (frame.fow || [])) fowByInnings[frameInnNo].push(f);
        }

        for (const pp of (frame.powerplay || [])) {
            const pk = `${pp.type.toLowerCase()}-${pp.oversRange}`;
            if (!ppKeySet.has(pk)) { ppKeySet.add(pk); powerplay.push(pp); }
        }
    }

    const activeHdr = inningsHeaderMeta[targetInnings] || {};
    const effTotalRuns = activeHdr.totalRuns ?? totalMeta?.runs ?? null;
    const effTotalWkts = activeHdr.wickets ?? totalMeta?.wkts ?? null;
    const effTotalOversStr = activeHdr.overs ?? totalMeta?.oversStr ?? (totalMeta?.overs != null ? String(totalMeta.overs) : null);
    const effTotalOvers = effTotalOversStr !== null ? parseFloat(effTotalOversStr) : null;
    const scheduledOvers = matchResult?.reducedOvers || (format === 'ODI' ? 50 : (format === 'T10' ? 10 : 20));

    // Rule R3 constraint solver (ONLY runs when bowling is enabled!)
    let bowlers = [];
    if (allowBowl && rawBowlers.length > 0) {
        const bowlSolved = repairBowlingUnitWithConstraints(rawBowlers, {
            scheduledOvers,
            inningsOversStr: effTotalOversStr,
            provider: primaryProvider
        });
        bowlers = bowlSolved.bowlers;
        repairs.push(...bowlSolved.repairs);
        warnings.push(...bowlSolved.warnings);
    }

    if (allowBat && allowBowl && batters.length > 0 && bowlers.length > 0) {
        linkDismissalsToBowlers(batters, bowlers);
    }

    // Run independent FOW & Session engines ONLY when enabled by scanMode!
    const inningsStructured = [];
    const inningsEngines = {};

    for (const innNo of [1, 2]) {
        const meta = inningsHeaderMeta[innNo] || {};
        const fowCalc = allowFow
            ? classifyWicketsByPhase(fowByInnings[innNo], meta.overs, meta.wickets, innNo)
            : { hasEvents: false, wickets_by_phase: 'not_requested', isPartial: false, missingWickets: [], phaseWickets: null, pitchStatsPhaseWkts: null, cumulativeAtMilestones: null, totalEvents: 0, fallOfWickets: [], dedupeLog: [], warnings: [] };

        const sessCalc = allowSession
            ? calculateInningsSessionPhases(
                sessionRowsByInnings[innNo],
                { totalRuns: meta.totalRuns, wickets: meta.wickets, overs: meta.overs, allottedOvers: scheduledOvers },
                fowCalc.hasEvents ? fowCalc.phaseWickets : null,
                innNo
            )
            : { brackets: [], sessions: [], partialSessions: [], finalPartialPhase: null, pitchStatsPhaseRuns: null, rawSessionRows: [], dedupeLog: [], errors: [], warnings: [] };

        dedupeLog.push(...(fowCalc.dedupeLog || []), ...(sessCalc.dedupeLog || []));
        warnings.push(...(fowCalc.warnings || []), ...(sessCalc.warnings || []));
        if (sessCalc.errors?.length) warnings.push(...sessCalc.errors);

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
                    phase: b.phase, runs: b.runs, wickets: b.wickets,
                    ...(b.wicketsSplit ? { wicketsSplit: b.wicketsSplit } : {}),
                    source: b.source, split_available: b.split_available, overs_played: b.overs_played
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

    // Mode-scoped checks ONLY (Section 1: report card shows mode used and ONLY that mode's checks!)
    const checks = [];

    if (allowBat && batters.length > 0) {
        const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
        if (!extras && effTotalRuns !== null && effTotalRuns > batRunsSum) {
            const gap = effTotalRuns - batRunsSum;
            const outCount = batters.filter(b => b.status !== 'not_out' && b.status !== 'retired_hurt').length;
            const likelyFullCard = (effTotalWkts !== null && outCount >= effTotalWkts) || batters.length >= 6;
            if (likelyFullCard && gap > 0 && gap <= 45) {
                extras = { total: gap, b: 0, lb: 0, w: 0, nb: 0, p: 0, detail: 'Derived (Total - Batters)', source: 'derived_from_total', partsValid: true, partsSum: gap };
                repairs.push(`Extras derived from Total (${effTotalRuns}) - Batters (${batRunsSum}) = ${gap}`);
            }
        }
        const extrasRuns = extras ? (Number(extras.total) || 0) : 0;
        const computedTotalRuns = batRunsSum + extrasRuns;
        if (effTotalRuns !== null) {
            const diff = effTotalRuns - computedTotalRuns;
            checks.push({
                ok: diff === 0,
                label: diff === 0
                    ? `Batting verified: ${batters.length} batters (${batRunsSum}) + ${extrasRuns} extras = ${effTotalRuns}`
                    : `Batting delta ${diff > 0 ? '+' : ''}${diff}: Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} vs Header(${effTotalRuns})`
            });
        } else {
            checks.push({ ok: true, label: `Batting extracted: ${batters.length} batters (${batRunsSum} runs)` });
        }
    }

    if (allowBowl && bowlers.length > 0) {
        const validBowlers = bowlers.filter(bw => bw.o !== null);
        const sumBalls = validBowlers.reduce((s, bw) => s + oversToBalls(bw.o), 0);
        const sumOversDisp = ballsToOversString(sumBalls);
        if (effTotalOversStr !== null) {
            const targetBalls = oversToBalls(effTotalOversStr);
            checks.push({
                ok: sumBalls === targetBalls && validBowlers.length === bowlers.length,
                label: sumBalls === targetBalls
                    ? `Bowling overs verified: ${sumOversDisp} ov (Header ${effTotalOversStr})`
                    : `Bowling overs ${sumOversDisp} vs Header ${effTotalOversStr}`
            });
        }
        const sumBowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
        checks.push({
            ok: effTotalWkts === null || sumBowlWkts <= effTotalWkts,
            label: `Bowling wickets: ${sumBowlWkts}w (Header: ${effTotalWkts ?? '-'}w)`
        });
    }

    if (allowFow && activeFow.hasEvents) {
        const pw = activeFow.phaseWickets;
        const fowXCheck = (allowBat && batters.length > 0) ? crossCheckFowWithBatters(activeFow.fallOfWickets, batters) : null;
        checks.push({
            ok: !activeFow.isPartial,
            label: `Inn ${targetInnings} FOW (${activeFow.totalEvents}w${activeFow.isPartial ? ` • missing #${activeFow.missingWickets.join(',')}` : ''}): 1-6:${pw['1-6'] ?? '-'} | 7-10:${pw['7-10'] ?? '-'} | 11-15:${pw['11-15'] ?? '-'} | 16-20:${pw['16-20'] ?? '-'}${fowXCheck ? ` • Bat match ${fowXCheck.matched}/${activeFow.totalEvents}` : ''}`
        });
    }

    if (allowSession) {
        for (const innNo of [1, 2]) {
            const sc = inningsEngines[innNo].sessCalc;
            if (sc.brackets.length > 0) {
                const summaryStr = sc.brackets.map(b => `${b.phase}:${b.runs ?? '-'}${b.source === 'derived_from_total' ? '*' : ''}`).join(' | ');
                checks.push({ ok: sc.errors.length === 0, label: `Inn ${innNo} Sessions: ${summaryStr}` });
            }
        }
    }

    // Separate newly added vs merged-with-existing-UI rows (NEVER reject re-upload — merge cleanly!)
    const newBatters = [];
    const updatedBatters = [];
    for (const b of batters) {
        const k = normalizePlayerKey(b.name);
        if (existingBatKeys.has(k)) {
            updatedBatters.push(b);
            dedupeLog.push({ recordType: 'batter', key: `inn${targetInnings}::bat:${k}`, rule: 'ui_merge=(innings,normalized_name)', action: 'merged_into_existing_ui_row', item: b.name });
        } else {
            newBatters.push(b);
        }
    }

    const newBowlers = [];
    const updatedBowlers = [];
    for (const bw of bowlers) {
        const k = normalizePlayerKey(bw.name);
        const ak = canonicalAliasKey(bw.name);
        if (existingBowlKeys.has(k) || existingBowlKeys.has(ak)) {
            updatedBowlers.push(bw);
            dedupeLog.push({ recordType: 'bowler', key: `inn${targetInnings}::bowl:${ak}`, rule: 'ui_merge=(innings,alias_name)', action: 'merged_into_existing_ui_row', item: bw.name });
        } else {
            newBowlers.push(bw);
        }
    }

    // Check single-section not found across ALL uploaded frames
    const allUnsupported = frameResults.length > 0 && frameResults.every(f => f?.unsupported);
    let sectionNotFound = false;
    let sectionNotFoundMessage = null;
    if (!allUnsupported) {
        if (scanMode === 'bat' && batters.length === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No batting section found in this screenshot';
        } else if (scanMode === 'bowl' && bowlers.length === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No bowling section found in this screenshot';
        } else if (scanMode === 'session' && inningsEngines[1].sessCalc.rawSessionRows.length === 0 && inningsEngines[2].sessCalc.rawSessionRows.length === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No session table found in this screenshot';
        } else if (scanMode === 'fow' && !inningsEngines[1].fowCalc.hasEvents && !inningsEngines[2].fowCalc.hasEvents) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No FOW found in this screenshot';
        }
    }

    const structuredMatchOutput = {
        scanMode,
        scanModeLabel: SCAN_MODE_LABELS[scanMode] || scanMode,
        appBarMeta,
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
        innings: inningsStructured,
        dedupeLog
    };

    return {
        scanMode,
        scanModeLabel: SCAN_MODE_LABELS[scanMode] || scanMode,
        allowHeaderWrite,
        unsupported: allUnsupported,
        unsupportedMessage: allUnsupported ? (unsupportedMessages[0] || 'Unsupported page') : null,
        sectionNotFound,
        sectionNotFoundMessage,
        pageTypes: [...pageTypes],
        batters: newBatters,
        updatedBatters,
        bowlers: newBowlers,
        updatedBowlers,
        allBatters: batters,
        allBowlers: bowlers,
        fow: activeFow.fallOfWickets,
        fowByInnings: { 1: inningsEngines[1].fowCalc, 2: inningsEngines[2].fowCalc },
        fowStageLogs,
        sessionsByInnings: { 1: inningsEngines[1].sessCalc, 2: inningsEngines[2].sessCalc },
        inningsHeaderMeta,
        appBarMeta,
        powerplay,
        didNotBat: [...didNotBatSet],
        extras,
        totalMeta: effTotalRuns !== null
            ? { runs: effTotalRuns, wkts: effTotalWkts, overs: effTotalOvers, oversStr: effTotalOversStr, team: activeHdr.team || null }
            : totalMeta,
        matchResult,
        matchResultText,
        phaseWkts: activeFow.hasEvents ? activeFow.pitchStatsPhaseWkts : null,
        phaseRuns: activeSess.brackets.length > 0 ? activeSess.pitchStatsPhaseRuns : null,
        structuredMatchOutput,
        dedupeLog,
        checks,
        repairs,
        warnings,
        mergedExistingCount: updatedBatters.length + updatedBowlers.length
    };
}
