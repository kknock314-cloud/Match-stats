/**
 * PitchStats Pro V98 — Strict Mode-Isolated Cricket Validator, Alias Resolver & Per-Type Dedupe Engine
 */

import { normalizePlayerKey, cleanPlayerName, isNonPlayerLine, SCAN_MODE_LABELS, teamsReferToSameSquad } from './ocr-layout.js?v=127';
import { calculateInningsSessionPhases } from './ocr-session-engine.js?v=127';
import { classifyWicketsByPhase, crossCheckFowWithBatters, parseCricketOverBall } from './ocr-fow-engine.js?v=127';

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

/**
 * Builds canonical dedupe keys for a player record within an innings:
 * Priority: (innings + playerId) -> fallback (innings + canonicalAliasKey, e.g. "N McSweeney" == "Nathan McSweeney") -> normalized name.
 */
export function buildPlayerDedupeKeys(playerObj, inningsNo, kind = 'bat', resolvePlayerId = null) {
    const rawPid = playerObj?.playerId ?? (typeof resolvePlayerId === 'function' ? resolvePlayerId(playerObj?.name) : null);
    const pid = (rawPid !== null && rawPid !== undefined && /^\d+$/.test(String(rawPid))) ? Number(rawPid) : null;
    const aliasK = canonicalAliasKey(playerObj?.name || '');
    const normK = normalizePlayerKey(playerObj?.name || '');

    const pidKey = pid ? `inn${inningsNo}::${kind}:pid:${pid}` : null;
    const aliasKey = aliasK ? `inn${inningsNo}::${kind}:alias:${aliasK}` : null;
    const normKey = normK ? `inn${inningsNo}::${kind}:norm:${normK}` : null;
    const primaryKey = pidKey || aliasKey || normKey || null;

    const lookupKeys = [pidKey, aliasKey, normKey].filter(Boolean);
    const uiMatchTokens = [
        pid ? `pid:${pid}` : null,
        aliasK ? `alias:${aliasK}` : null,
        aliasK || null,
        normK || null
    ].filter(Boolean);

    return { pid, primaryKey, pidKey, aliasKey, normKey, lookupKeys, uiMatchTokens };
}

function getBatterStatDiffs(a, b) {
    const diffs = [];
    for (const [fld, lbl] of [['r', 'R'], ['b', 'B'], ['fours', '4s'], ['sixes', '6s']]) {
        if (a?.[fld] != null && b?.[fld] != null && Number(a[fld]) !== Number(b[fld])) {
            diffs.push(`${lbl}:${a[fld]} vs ${b[fld]}`);
        }
    }
    return diffs;
}

function getBowlerStatDiffs(a, b) {
    const diffs = [];
    for (const [fld, lbl] of [['o', 'O'], ['m', 'M'], ['r', 'R'], ['w', 'W']]) {
        if (a?.[fld] != null && b?.[fld] != null && Number(a[fld]) !== Number(b[fld])) {
            diffs.push(`${lbl}:${a[fld]} vs ${b[fld]}`);
        }
    }
    return diffs;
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
            // Do NOT set save-blocking needs_review purely on OCR SR noise (e.g. Cricbuzz "112 v" chevron) when R/B/4s/6s are valid!
            warnings.push(`${out.name}: OCR SR note (calc ${calcSr.toFixed(2)} vs OCR ${sr})`);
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


function isGenericDismissalText(txt) {
    const s = String(txt || '').trim();
    return !s || /^out$/i.test(s);
}

function dismissalRichnessScore(bat) {
    const txt = String(bat?.dismissalText || '').trim();
    const mode = bat?.dismissalMode || '';
    if (mode === 'not_out' || /\bnot\s*out\b/i.test(txt)) return 3;
    if (mode === 'retired_hurt' || /\bretired\s*hurt\b/i.test(txt)) return 3;
    if (mode === 'retired_out' || /\bretired\s*out\b/i.test(txt)) return 3;
    if (/\b(?:c\s+.+\s+b\s+|c\s*&\s*b|lbw\s+b\s+|st\s+.+\s+b\s+|run\s*out)/i.test(txt)) return 5;
    if (/\bb\s+[A-Za-z]{2,}/i.test(txt)) return 4;
    if (!isGenericDismissalText(txt)) return 2;
    if (bat?.dismissedBy) return 1;
    return 0;
}

export function dedupeInningsPlayers(list = [], kind = 'bat', resolvePlayerId = null, inningsNo = 1) {
    const out = [];
    const idxByKey = new Map();
    const dedupeLog = [];
    let removedCount = 0;

    for (const raw of (Array.isArray(list) ? list : [])) {
        if (!raw) continue;
        const item = { ...raw };
        const keyInfo = buildPlayerDedupeKeys(item, inningsNo, kind, resolvePlayerId);
        if (!keyInfo.primaryKey) continue;
        if (keyInfo.pid && !item.playerId) item.playerId = keyInfo.pid;

        let existingIdx = null;
        for (const lk of keyInfo.lookupKeys) {
            if (idxByKey.has(lk)) { existingIdx = idxByKey.get(lk); break; }
        }

        if (existingIdx !== null) {
            removedCount++;
            const existing = out[existingIdx];
            const diffs = kind === 'bat' ? getBatterStatDiffs(existing, item) : getBowlerStatDiffs(existing, item);
            if (diffs.length > 0) {
                existing.needs_review = true;
                existing.conflictDetails = `Duplicate ${kind === 'bat' ? 'batter' : 'bowler'} conflict (${item.name}): ${diffs.join(', ')}`;
            }
            if (!existing.playerId && item.playerId) existing.playerId = item.playerId;

            if (kind === 'bat') {
                if (!existing.dismissedBy && item.dismissedBy) existing.dismissedBy = item.dismissedBy;
                if (dismissalRichnessScore(item) > dismissalRichnessScore(existing)) {
                    existing.dismissalText = item.dismissalText;
                    existing.dismissalMode = item.dismissalMode || existing.dismissalMode;
                    existing.status = item.status || existing.status;
                    if (item.runOut) existing.runOut = true;
                    if (item.retiredHurt) existing.retiredHurt = true;
                    if (item.retiredOut) existing.retiredOut = true;
                    if (item.dismissedBy) existing.dismissedBy = item.dismissedBy;
                }
                if (item.isCaptain) existing.isCaptain = true;
                if (item.isKeeper) existing.isKeeper = true;
                for (const fld of ['r', 'b', 'fours', 'sixes']) {
                    if (existing[fld] == null && item[fld] != null) existing[fld] = item[fld];
                }
            } else {
                if (diffs.length === 0 && (item.confidence || 0) > (existing.confidence || 0)) {
                    out[existingIdx] = { ...existing, ...item, playerId: existing.playerId || item.playerId };
                } else {
                    for (const fld of ['o', 'm', 'r', 'w']) {
                        if (existing[fld] == null && item[fld] != null) existing[fld] = item[fld];
                    }
                }
                if (Array.isArray(item.dismissals) && item.dismissals.length) {
                    const prevD = Array.isArray(out[existingIdx].dismissals) ? out[existingIdx].dismissals : [];
                    out[existingIdx].dismissals = [...new Set([...prevD, ...item.dismissals])];
                }
            }

            for (const lk of keyInfo.lookupKeys) idxByKey.set(lk, existingIdx);
            dedupeLog.push({
                recordType: kind === 'bat' ? 'batter' : 'bowler',
                key: keyInfo.primaryKey,
                rule: keyInfo.pidKey ? `${kind}_key=(innings,playerId)` : `${kind}_key=(innings,alias_name)`,
                action: diffs.length > 0 ? 'conflict_flagged' : 'merged_duplicate',
                item: item.name,
                ...(diffs.length > 0 ? { diffs } : {})
            });
        } else {
            const idx = out.length;
            for (const lk of keyInfo.lookupKeys) idxByKey.set(lk, idx);
            out.push(item);
        }
    }

    return { list: out, removedCount, dedupeLog };
}

export function validateSquadMembership(batters = [], options = {}) {
    const {
        battingTeam = '',
        opposingTeam = '',
        opposingBatters = [],
        sameInningsBowlers = [],
        resolvePlayerProfile = null,
        resolvePlayerId = null
    } = options;

    const makeIdTokens = (arr) => {
        const pids = new Set();
        const aliases = new Set();
        const norms = new Set();
        for (const p of (arr || [])) {
            const rawPid = p?.playerId ?? (typeof resolvePlayerId === 'function' ? resolvePlayerId(p?.name) : null);
            if (rawPid && /^\d+$/.test(String(rawPid))) pids.add(Number(rawPid));
            const ak = canonicalAliasKey(p?.name || '');
            if (ak) aliases.add(ak);
            const nk = normalizePlayerKey(p?.name || '');
            if (nk) norms.add(nk);
        }
        return { pids, aliases, norms };
    };

    const oppBatSet = makeIdTokens(opposingBatters);
    const sameBowlSet = makeIdTokens(sameInningsBowlers);
    const allBatInThisInn = makeIdTokens(batters);

    const matchesSet = (entry, setObj) => {
        const rawPid = entry?.playerId ?? (typeof resolvePlayerId === 'function' ? resolvePlayerId(entry?.name) : null);
        if (rawPid && /^\d+$/.test(String(rawPid)) && setObj.pids.has(Number(rawPid))) return true;
        const ak = canonicalAliasKey(entry?.name || '');
        if (ak && setObj.aliases.has(ak)) return true;
        const nk = normalizePlayerKey(entry?.name || '');
        if (nk && setObj.norms.has(nk)) return true;
        return false;
    };

    const extractDismissalBowler = (bat) => {
        if (bat?.dismissedBy) return cleanPlayerName(bat.dismissedBy);
        const txt = String(bat?.dismissalText || '');
        const m = txt.match(/\bb\s+([A-Za-z .'-]{2,35})$/i);
        return m ? cleanPlayerName(m[1]) : '';
    };

    const validBatters = [];
    const rejectedPlayers = [];

    for (const bat of (batters || [])) {
        let rejectReason = null;

        if (matchesSet(bat, sameBowlSet)) {
            rejectReason = `bowled in the same innings (${opposingTeam || 'opposing squad'})`;
        }

        if (!rejectReason) {
            const dismBowler = extractDismissalBowler(bat);
            if (dismBowler) {
                const dbAlias = canonicalAliasKey(dismBowler);
                const dbNorm = normalizePlayerKey(dismBowler);
                const batAlias = canonicalAliasKey(bat.name);
                if (dbAlias && dbAlias !== batAlias && (allBatInThisInn.aliases.has(dbAlias) || allBatInThisInn.norms.has(dbNorm))) {
                    if (!oppBatSet.aliases.has(dbAlias)) {
                        rejectReason = `dismissed by ${dismBowler} who bats for ${battingTeam || 'this innings'}`;
                    }
                }
            }
        }

        if (!rejectReason && matchesSet(bat, oppBatSet)) {
            rejectReason = `already in ${opposingTeam || 'other innings'} batting card`;
        }

        if (!rejectReason && battingTeam && opposingTeam && typeof resolvePlayerProfile === 'function') {
            const prof = resolvePlayerProfile(bat);
            if (prof?.team) {
                const belongsOpp = teamsReferToSameSquad(prof.team, opposingTeam);
                const belongsBat = teamsReferToSameSquad(prof.team, battingTeam);
                if (belongsOpp && !belongsBat) {
                    rejectReason = `registered to opposing squad (${prof.team})`;
                }
            }
        }

        if (rejectReason) {
            rejectedPlayers.push({ ...bat, rejectReason });
        } else {
            validBatters.push(bat);
        }
    }

    return { validBatters, rejectedPlayers };
}

export function validateInningsIntegrity(innObj, options = {}) {
    const {
        inningsLabel = 'Innings',
        battingTeam = '',
        opposingTeam = '',
        opposingBatters = [],
        resolvePlayerId = null,
        resolvePlayerProfile = null
    } = options;

    const blockingErrors = [];
    const warnings = [];
    if (!innObj) return { ok: true, errors: [], blockingErrors, warnings };

    const batters = Array.isArray(innObj.batters) ? innObj.batters : [];
    const bowlers = Array.isArray(innObj.bowlers) ? innObj.bowlers : [];
    const fow = Array.isArray(innObj.fallOfWickets) ? innObj.fallOfWickets : [];

    // HARD BLOCKERS: structural data corruption (duplicates, wrong-squad batters, real stat conflicts)
    const batDedup = dedupeInningsPlayers(batters, 'bat', resolvePlayerId);
    if (batDedup.removedCount > 0) {
        blockingErrors.push(`${inningsLabel}: ${batDedup.removedCount} duplicate batter row(s) detected`);
    }
    const bowlDedup = dedupeInningsPlayers(bowlers, 'bowl', resolvePlayerId);
    if (bowlDedup.removedCount > 0) {
        blockingErrors.push(`${inningsLabel}: ${bowlDedup.removedCount} duplicate bowler row(s) detected`);
    }
    for (const p of [...batters, ...bowlers]) {
        if (p?.needs_review) {
            blockingErrors.push(`${inningsLabel}: manual check needed for ${p.name}${p.conflictDetails ? ` (${p.conflictDetails})` : ''}`);
        }
    }

    if (batters.length > 0) {
        const sq = validateSquadMembership(batters, {
            battingTeam,
            opposingTeam,
            opposingBatters,
            sameInningsBowlers: bowlers,
            resolvePlayerProfile,
            resolvePlayerId
        });
        if (sq.rejectedPlayers.length > 0) {
            const names = sq.rejectedPlayers.map(p => `${p.name} (${p.rejectReason})`).join(', ');
            blockingErrors.push(`${inningsLabel}: wrong-squad batter(s) detected — ${names}`);
        }
    }

    const totalRuns = (innObj.runs !== null && innObj.runs !== undefined && innObj.runs !== '' && !Number.isNaN(Number(innObj.runs))) ? Number(innObj.runs) : null;
    const totalWkts = (innObj.wkts !== null && innObj.wkts !== undefined && innObj.wkts !== '' && !Number.isNaN(Number(innObj.wkts))) ? Number(innObj.wkts) : null;
    const hasExtras = innObj.extras !== null && innObj.extras !== undefined && innObj.extras !== '' && !Number.isNaN(Number(innObj.extras));
    const extrasRuns = hasExtras ? Number(innObj.extras) : 0;

    // OVERRIDABLE WARNINGS: score/extras/phase reconciliation checks (user sees clear warning & can edit OR click "Save Anyway")
    if (batters.length > 0) {
        const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
        const battersOut = batters.filter(b => b.status !== 'not_out' && b.status !== 'retired_hurt').length;

        if (totalRuns === null || totalRuns <= 0) {
            warnings.push(`${inningsLabel}: Total runs missing — read from Total row or innings header`);
        } else if (hasExtras) {
            if (batRunsSum + extrasRuns !== totalRuns) {
                warnings.push(`${inningsLabel}: Batter runs (${batRunsSum}) + Extras (${extrasRuns}) = ${batRunsSum + extrasRuns} ≠ Total (${totalRuns})`);
            }
        } else {
            if (totalRuns > batRunsSum) {
                warnings.push(`${inningsLabel}: Batter runs (${batRunsSum}) ≠ Total (${totalRuns}) — Extras (${totalRuns - batRunsSum}) missing`);
            } else {
                warnings.push(`${inningsLabel}: Extras field is empty — enter exact Extras (or 0 if genuinely zero extras)`);
            }
        }

        if (totalWkts === null) {
            warnings.push(`${inningsLabel}: Total wickets missing`);
        } else if (battersOut !== totalWkts) {
            warnings.push(`${inningsLabel}: Batters out (${battersOut}) ≠ Total wickets (${totalWkts})`);
        }
    }

    if (bowlers.length > 0) {
        const bowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
        if (totalWkts !== null && bowlWkts > totalWkts) {
            warnings.push(`${inningsLabel}: Bowler wickets (${bowlWkts}) exceed Total wickets (${totalWkts})`);
        }
        const bowlRuns = bowlers.reduce((s, bw) => s + (Number(bw.r) || 0), 0);
        if (totalRuns !== null && totalRuns > 0 && bowlRuns > totalRuns) {
            warnings.push(`${inningsLabel}: Bowler runs (${bowlRuns}) exceed Total (${totalRuns}) — check Extras/Total`);
        }
        if (batters.length > 0) {
            const batRunsSumForBowl = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
            if (bowlRuns > batRunsSumForBowl + extrasRuns) {
                warnings.push(`${inningsLabel}: Bowler runs (${bowlRuns}) > Batters+Extras (${batRunsSumForBowl + extrasRuns}) — at least ${bowlRuns - batRunsSumForBowl} Extras (wides/nb) missing`);
            }
        }
    }

    if (fow.length > 0 && totalWkts !== null && fow.length !== totalWkts) {
        warnings.push(`${inningsLabel}: Fall of Wickets count (${fow.length}) ≠ Total wickets (${totalWkts})`);
    }

    const toNumOrNull = (v) => (v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v))) ? Number(v) : null;
    const pRuns = [toNumOrNull(innObj.ov6), toNumOrNull(innObj.ov10), toNumOrNull(innObj.ov15), toNumOrNull(innObj.ov20)];
    if (pRuns.every(v => v !== null) && totalRuns !== null && totalRuns > 0) {
        const prSum = pRuns.reduce((a, b) => a + b, 0);
        if (prSum !== totalRuns) {
            warnings.push(`${inningsLabel}: Phase runs (${pRuns.join('+')}=${prSum}) ≠ Total (${totalRuns})`);
        }
    }

    const pWkts = [toNumOrNull(innObj.ov6Wkt), toNumOrNull(innObj.ov10Wkt), toNumOrNull(innObj.ov15Wkt), toNumOrNull(innObj.ov20Wkt)];
    if (pWkts.every(v => v !== null) && totalWkts !== null) {
        const pwSum = pWkts.reduce((a, b) => a + b, 0);
        if (pwSum !== totalWkts) {
            warnings.push(`${inningsLabel}: Phase wickets (${pWkts.join('+')}=${pwSum}) ≠ Total wickets (${totalWkts})`);
        }
    }

    const errors = [...blockingErrors, ...warnings];
    return { ok: errors.length === 0, errors, blockingErrors, warnings };
}

export function mergeAndValidateExtractions(frameResults = [], existingBatKeys = new Set(), existingBowlKeys = new Set(), options = {}) {
    const scanMode = options.scanMode || 'auto';
    const allowBat = scanMode === 'auto' || scanMode === 'bat';
    const allowBowl = scanMode === 'auto' || scanMode === 'bowl';
    const allowSession = scanMode === 'auto' || scanMode === 'session';
    const allowFow = scanMode === 'auto' || scanMode === 'fow';
    const allowHeaderWrite = scanMode === 'auto' || scanMode === 'bat';

    const requestedTargetInnings = options.targetInnings === 2 ? 2 : 1;
    const format = options.format || 'T20';
    const resolvePlayerId = typeof options.resolvePlayerId === 'function' ? options.resolvePlayerId : null;
    const resolvePlayerProfile = typeof options.resolvePlayerProfile === 'function' ? options.resolvePlayerProfile : null;
    const existingBatRows = Array.isArray(options.existingBatRows) ? options.existingBatRows : [];
    const existingBowlRows = Array.isArray(options.existingBowlRows) ? options.existingBowlRows : [];
    const existingBatKeysByInn = options.existingBatKeysByInn || { [requestedTargetInnings]: existingBatKeys };
    const existingBowlKeysByInn = options.existingBowlKeysByInn || { [requestedTargetInnings]: existingBowlKeys };
    const existingBatRowsByInn = options.existingBatRowsByInn || { [requestedTargetInnings]: existingBatRows };
    const existingBowlRowsByInn = options.existingBowlRowsByInn || { [requestedTargetInnings]: existingBowlRows };
    const existingSquadMeta = options.existingSquadMeta || {};

    const existingMatchMeta = options.existingMatchMeta || {};
    const matchTeams = options.matchTeams || {
        1: existingMatchMeta[1]?.team || null,
        2: existingMatchMeta[2]?.team || null
    };

    const inningsHeaderMeta = {
        1: {
            team: existingMatchMeta[1]?.team || matchTeams[1] || null,
            totalRuns: existingMatchMeta[1]?.runs > 0 ? Number(existingMatchMeta[1].runs) : null,
            wickets: existingMatchMeta[1]?.wkts != null && existingMatchMeta[1]?.runs > 0 ? Number(existingMatchMeta[1].wkts) : null,
            overs: existingMatchMeta[1]?.overs > 0 ? String(existingMatchMeta[1].overs) : null,
            source: 'existing_match'
        },
        2: {
            team: existingMatchMeta[2]?.team || matchTeams[2] || null,
            totalRuns: existingMatchMeta[2]?.runs > 0 ? Number(existingMatchMeta[2].runs) : null,
            wickets: existingMatchMeta[2]?.wkts != null && existingMatchMeta[2]?.runs > 0 ? Number(existingMatchMeta[2].wkts) : null,
            overs: existingMatchMeta[2]?.overs > 0 ? String(existingMatchMeta[2].overs) : null,
            source: 'existing_match'
        }
    };

    const rawBattersByInn = { 1: [], 2: [] };
    const rawBowlersByInn = { 1: [], 2: [] };
    const extrasByInn = { 1: null, 2: null };
    const totalMetaByInn = { 1: null, 2: null };
    const fowByInnings = { 1: [], 2: [] };
    const sessionRowsByInnings = { 1: [], 2: [] };
    const touchedInnings = new Set();

    const fowStageLogs = [];
    const powerplay = [];
    const ppKeySet = new Set();
    const didNotBatSet = new Set();
    const pageTypes = new Set();
    const dedupeLog = [];

    let matchResult = null;
    let matchResultText = '';
    let appBarMeta = null;
    let primaryProvider = 'crex-dark';
    const repairs = [];
    const warnings = [];
    const unsupportedMessages = [];

    const SOURCE_PRIORITY = { existing_match: 0, innings_header: 1, total_row: 2 };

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

        for (const innNo of [1, 2]) {
            const h = frame.inningsScoreHeader?.[innNo];
            if (h) {
                const curPrio = SOURCE_PRIORITY[inningsHeaderMeta[innNo].source] ?? 0;
                if (curPrio <= SOURCE_PRIORITY.innings_header) {
                    inningsHeaderMeta[innNo] = {
                        team: h.team || h.code || inningsHeaderMeta[innNo].team || null,
                        totalRuns: h.totalRuns ?? inningsHeaderMeta[innNo].totalRuns ?? null,
                        wickets: h.wickets ?? inningsHeaderMeta[innNo].wickets ?? null,
                        overs: h.overs ?? inningsHeaderMeta[innNo].overs ?? null,
                        source: 'innings_header'
                    };
                }
            }
            if (frame.sessionTeamLabels?.[innNo] && !inningsHeaderMeta[innNo].team) {
                inningsHeaderMeta[innNo].team = frame.sessionTeamLabels[innNo];
            }
            if (allowSession && Array.isArray(frame.sessionTablesByInnings?.[innNo]) && frame.sessionTablesByInnings[innNo].length > 0) {
                sessionRowsByInnings[innNo].push(...frame.sessionTablesByInnings[innNo]);
                touchedInnings.add(innNo);
            }
        }

        const frameInnNo = (frame.detectedInnings === 1 || frame.detectedInnings === 2)
            ? frame.detectedInnings
            : ((frame.activeInnings === 1 || frame.activeInnings === 2) ? frame.activeInnings : requestedTargetInnings);

        const hasFrameBody = (allowBat && (frame.batters?.length > 0 || frame.extras)) ||
            (allowBowl && frame.bowlers?.length > 0) ||
            (allowFow && frame.fow?.length > 0) ||
            (frame.totalMeta?.runs != null);
        if (hasFrameBody) touchedInnings.add(frameInnNo);

        if (allowBat && frame.extras && (!extrasByInn[frameInnNo] || frame.extras.total >= extrasByInn[frameInnNo].total)) {
            extrasByInn[frameInnNo] = frame.extras;
        }
        if (frame.totalMeta && frame.totalMeta.runs != null) {
            const incSrc = frame.totalMeta.source || 'innings_header';
            const incPrio = SOURCE_PRIORITY[incSrc] ?? 1;
            const curTot = totalMetaByInn[frameInnNo];
            const curTotPrio = curTot ? (SOURCE_PRIORITY[curTot.source || 'innings_header'] ?? 1) : -1;
            if (!curTot || incPrio >= curTotPrio) {
                totalMetaByInn[frameInnNo] = { ...(curTot || {}), ...frame.totalMeta, source: incSrc };
            }
            const curHdrPrio = SOURCE_PRIORITY[inningsHeaderMeta[frameInnNo].source] ?? 0;
            if (incPrio >= curHdrPrio) {
                inningsHeaderMeta[frameInnNo] = {
                    team: frame.totalMeta.team || inningsHeaderMeta[frameInnNo].team || null,
                    totalRuns: frame.totalMeta.runs,
                    wickets: frame.totalMeta.wkts != null ? frame.totalMeta.wkts : inningsHeaderMeta[frameInnNo].wickets,
                    overs: frame.totalMeta.oversStr || (frame.totalMeta.overs != null ? String(frame.totalMeta.overs) : inningsHeaderMeta[frameInnNo].overs),
                    source: incSrc
                };
            }
        }

        (frame.didNotBat || []).forEach(n => didNotBatSet.add(n));

        if (allowBat) {
            for (const rawBat of (frame.batters || [])) {
                const vRes = validateAndRepairBatter(rawBat);
                if (!vRes.valid) { warnings.push(vRes.dropReason); continue; }
                repairs.push(...vRes.batter.repairs);
                warnings.push(...vRes.batter.warnings);
                rawBattersByInn[frameInnNo].push(vRes.batter);
            }
        }

        if (allowBowl) {
            for (const rawBowl of (frame.bowlers || [])) {
                if (isNonPlayerLine(rawBowl.name)) {
                    warnings.push(`Blocked non-player bowler text: "${rawBowl.name}"`);
                    continue;
                }
                rawBowlersByInn[frameInnNo].push(rawBowl);
            }
        }

        if (allowFow) {
            for (const f of (frame.fow || [])) fowByInnings[frameInnNo].push(f);
        }

        for (const pp of (frame.powerplay || [])) {
            const pk = `${pp.type.toLowerCase()}-${pp.oversRange}`;
            if (!ppKeySet.has(pk)) { ppKeySet.add(pk); powerplay.push(pp); }
        }
    }

    const scheduledOvers = matchResult?.reducedOvers || (format === 'ODI' ? 50 : (format === 'T10' ? 10 : 20));
    const byInnings = {};
    const inningsStructured = [];
    const inningsEngines = {};
    const checks = [];
    const allRejectedSquadPlayers = [];

    const dedupedBatByInn = { 1: [], 2: [] };
    const dedupedBowlByInn = { 1: [], 2: [] };

    for (const innNo of [1, 2]) {
        const bRes = dedupeInningsPlayers(rawBattersByInn[innNo], 'bat', resolvePlayerId, innNo);
        dedupedBatByInn[innNo] = bRes.list;
        dedupeLog.push(...bRes.dedupeLog);
        for (const b of bRes.list) {
            if (b.needs_review && b.conflictDetails) warnings.push(`Manual check required — ${b.conflictDetails}`);
        }

        const bwRes = dedupeInningsPlayers(rawBowlersByInn[innNo], 'bowl', resolvePlayerId, innNo);
        const effOversStr = inningsHeaderMeta[innNo]?.overs ?? totalMetaByInn[innNo]?.oversStr ?? null;
        if (allowBowl && bwRes.list.length > 0) {
            const bowlSolved = repairBowlingUnitWithConstraints(bwRes.list, {
                scheduledOvers,
                inningsOversStr: effOversStr,
                provider: primaryProvider
            });
            dedupedBowlByInn[innNo] = bowlSolved.bowlers;
            repairs.push(...bowlSolved.repairs);
            warnings.push(...bowlSolved.warnings);
        } else {
            dedupedBowlByInn[innNo] = bwRes.list;
        }
        dedupeLog.push(...bwRes.dedupeLog);
    }

    for (const innNo of [1, 2]) {
        const otherInn = innNo === 1 ? 2 : 1;
        const meta = inningsHeaderMeta[innNo] || {};
        const battingTeam = matchTeams[innNo] || meta.team || '';
        const opposingTeam = matchTeams[otherInn] || inningsHeaderMeta[otherInn]?.team || '';

        const opposingBattersPool = [
            ...(existingSquadMeta[otherInn]?.batters || []),
            ...dedupedBatByInn[otherInn]
        ];
        const sameInnBowlersPool = [
            ...(existingSquadMeta[innNo]?.bowlers || []),
            ...dedupedBowlByInn[innNo]
        ];

        let batters = dedupedBatByInn[innNo];
        let rejectedSquadPlayers = [];
        if (allowBat && batters.length > 0) {
            const sqRes = validateSquadMembership(batters, {
                battingTeam,
                opposingTeam,
                opposingBatters: opposingBattersPool,
                sameInningsBowlers: sameInnBowlersPool,
                resolvePlayerProfile,
                resolvePlayerId
            });
            batters = sqRes.validBatters;
            rejectedSquadPlayers = sqRes.rejectedPlayers;
            if (rejectedSquadPlayers.length > 0) {
                allRejectedSquadPlayers.push(...rejectedSquadPlayers.map(p => ({ ...p, inningsNumber: innNo })));
                const names = rejectedSquadPlayers.map(p => `${p.name} (${p.rejectReason})`).join(', ');
                warnings.push(`Inn ${innNo}: Rejected wrong-squad batter(s) — ${names}`);
                checks.push({ ok: false, label: `Inn ${innNo} squad guard rejected: ${names}` });
            }
        }

        const bowlers = dedupedBowlByInn[innNo];
        if (allowBat && allowBowl && batters.length > 0 && bowlers.length > 0) {
            linkDismissalsToBowlers(batters, bowlers);
        }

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

        const effTotalRuns = totalMetaByInn[innNo]?.runs ?? meta.totalRuns ?? null;
        const effTotalWkts = totalMetaByInn[innNo]?.wkts ?? meta.wickets ?? null;
        const effTotalOversStr = totalMetaByInn[innNo]?.oversStr ?? meta.overs ?? null;
        const effTotalOvers = effTotalOversStr !== null ? parseFloat(effTotalOversStr) : null;
        const extras = extrasByInn[innNo];

        const battersOutCount = batters.filter(b => b.status !== 'not_out' && b.status !== 'retired_hurt').length;

        if (allowBat && batters.length > 0) {
            const batRunsSum = batters.reduce((s, b) => s + (Number(b.r) || 0), 0);
            const extrasRuns = extras ? (Number(extras.total) || 0) : 0;
            const computedTotalRuns = batRunsSum + extrasRuns;
            if (effTotalRuns !== null) {
                const diff = effTotalRuns - computedTotalRuns;
                if (diff !== 0) {
                    warnings.push(`Inn ${innNo} Total mismatch: Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} != Total(${effTotalRuns})`);
                }
                checks.push({
                    ok: diff === 0,
                    label: diff === 0
                        ? `Inn ${innNo} Total verified: ${batters.length} batters (${batRunsSum}) + ${extrasRuns} extras = ${effTotalRuns}`
                        : `Inn ${innNo} Total mismatch (${diff > 0 ? '+' : ''}${diff}): Batters(${batRunsSum}) + Extras(${extrasRuns}) = ${computedTotalRuns} vs Total(${effTotalRuns})`
                });
            } else {
                checks.push({ ok: false, label: `Inn ${innNo} Total missing: ${batters.length} batters (${batRunsSum} runs) — Total/Header required` });
            }

            if (effTotalWkts !== null) {
                const wktMatch = battersOutCount === effTotalWkts;
                if (!wktMatch) {
                    warnings.push(`Inn ${innNo} Wicket cross-check mismatch: ${battersOutCount} batters out vs Total wickets ${effTotalWkts}`);
                }
                checks.push({
                    ok: wktMatch,
                    label: wktMatch
                        ? `Inn ${innNo} Wickets verified: ${battersOutCount} batters out = Total ${effTotalWkts}w`
                        : `Inn ${innNo} Wicket mismatch: ${battersOutCount} batters out vs Total ${effTotalWkts}w`
                });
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
                        ? `Inn ${innNo} Bowling overs verified: ${sumOversDisp} ov (Total ${effTotalOversStr})`
                        : `Inn ${innNo} Bowling overs ${sumOversDisp} vs Total ${effTotalOversStr}`
                });
            }
            const sumBowlWkts = bowlers.reduce((s, bw) => s + (Number(bw.w) || 0), 0);
            const bowlWktOk = effTotalWkts === null || sumBowlWkts <= effTotalWkts;
            if (!bowlWktOk) {
                warnings.push(`Inn ${innNo} Bowling wickets (${sumBowlWkts}) exceed Total wickets (${effTotalWkts})`);
            }
            const runOutNote = (effTotalWkts !== null && sumBowlWkts < effTotalWkts)
                ? ` (${effTotalWkts - sumBowlWkts} non-bowler wkt${effTotalWkts - sumBowlWkts === 1 ? '' : 's'})`
                : '';
            checks.push({
                ok: bowlWktOk,
                label: `Inn ${innNo} Bowling wickets: ${sumBowlWkts}w (Total: ${effTotalWkts ?? '-'}w)${runOutNote}`
            });
        }

        if (allowFow && fowCalc.hasEvents) {
            const pw = fowCalc.phaseWickets;
            const fowXCheck = (allowBat && batters.length > 0) ? crossCheckFowWithBatters(fowCalc.fallOfWickets, batters) : null;
            const fowPhaseSum = ['1-6', '7-10', '11-15', '16-20'].reduce((s, k) => s + (pw[k] != null ? Number(pw[k]) : 0), 0);
            const matchesHeaderWkts = effTotalWkts === null || fowCalc.totalEvents === effTotalWkts;
            const matchesBatOut = !(allowBat && batters.length > 0) || fowCalc.totalEvents === battersOutCount;
            const fowOk = !fowCalc.isPartial && matchesHeaderWkts && matchesBatOut && fowPhaseSum === fowCalc.totalEvents;
            if (!matchesHeaderWkts) warnings.push(`Inn ${innNo} FOW count (${fowCalc.totalEvents}) != Total wickets (${effTotalWkts})`);
            if (!matchesBatOut) warnings.push(`Inn ${innNo} FOW count (${fowCalc.totalEvents}) != Batters out (${battersOutCount})`);
            checks.push({
                ok: fowOk,
                label: `Inn ${innNo} FOW (${fowCalc.totalEvents}w = ${fowPhaseSum} phase wkts${fowCalc.isPartial ? ` • missing #${fowCalc.missingWickets.join(',')}` : ''}): 1-6:${pw['1-6'] ?? '-'} | 7-10:${pw['7-10'] ?? '-'} | 11-15:${pw['11-15'] ?? '-'} | 16-20:${pw['16-20'] ?? '-'}${fowXCheck ? ` • Bat match ${fowXCheck.matched}/${fowCalc.totalEvents}` : ''}`
            });
        }

        if (allowSession && sessCalc.brackets.length > 0) {
            const sumPhaseRuns = sessCalc.brackets.reduce((s, b) => s + (b.runs ?? 0), 0);
            const runsOk = sessCalc.errors.length === 0 && (effTotalRuns == null || sumPhaseRuns === effTotalRuns);
            if (effTotalRuns != null && sumPhaseRuns !== effTotalRuns) {
                warnings.push(`Inn ${innNo} phase runs sum (${sumPhaseRuns}) != Total (${effTotalRuns})`);
            }
            const summaryStr = sessCalc.brackets.map(b => `${b.phase}:${b.runs ?? '-'}${b.source === 'derived_from_total' ? '*' : ''}`).join(' | ');
            checks.push({ ok: runsOk, label: `Inn ${innNo} Sessions (${sumPhaseRuns}/${effTotalRuns ?? '-'}): ${summaryStr}` });
        }

        const innBatKeys = existingBatKeysByInn[innNo] || new Set();
        const innBowlKeys = existingBowlKeysByInn[innNo] || new Set();
        const innBatRows = existingBatRowsByInn[innNo] || [];
        const innBowlRows = existingBowlRowsByInn[innNo] || [];

        const findExistingUiMatch = (rows, keyInfo) => {
            for (const er of rows) {
                if (keyInfo.pid && er.playerId && Number(er.playerId) === keyInfo.pid) return er;
                const eAlias = canonicalAliasKey(er.name || '');
                const eNorm = normalizePlayerKey(er.name || '');
                if (keyInfo.uiMatchTokens.includes(`alias:${eAlias}`) || (eNorm && keyInfo.uiMatchTokens.includes(eNorm))) return er;
            }
            return null;
        };

        const newBatters = [];
        const updatedBatters = [];
        for (const b of batters) {
            const keyInfo = buildPlayerDedupeKeys(b, innNo, 'bat', resolvePlayerId);
            const uiHit = keyInfo.uiMatchTokens.some(tok => innBatKeys.has(tok));
            if (uiHit) {
                const existingUiRow = findExistingUiMatch(innBatRows, keyInfo);
                if (existingUiRow) {
                    const diffs = getBatterStatDiffs(existingUiRow, b);
                    if (diffs.length > 0) {
                        b.needs_review = true;
                        b.conflictDetails = `Re-upload conflict with existing row (${b.name}): ${diffs.join(', ')}`;
                        warnings.push(`Manual check required — ${b.conflictDetails}`);
                    }
                }
                updatedBatters.push(b);
                dedupeLog.push({
                    recordType: 'batter',
                    key: keyInfo.primaryKey,
                    rule: keyInfo.pidKey ? 'ui_merge=(innings,playerId)' : 'ui_merge=(innings,alias_name)',
                    action: b.needs_review ? 'ui_conflict_flagged' : 'merged_into_existing_ui_row',
                    item: b.name
                });
            } else {
                newBatters.push(b);
            }
        }

        const newBowlers = [];
        const updatedBowlers = [];
        for (const bw of bowlers) {
            const keyInfo = buildPlayerDedupeKeys(bw, innNo, 'bowl', resolvePlayerId);
            const uiHit = keyInfo.uiMatchTokens.some(tok => innBowlKeys.has(tok));
            if (uiHit) {
                const existingUiRow = findExistingUiMatch(innBowlRows, keyInfo);
                if (existingUiRow) {
                    const diffs = getBowlerStatDiffs(existingUiRow, bw);
                    if (diffs.length > 0) {
                        bw.needs_review = true;
                        bw.conflictDetails = `Re-upload conflict with existing bowler (${bw.name}): ${diffs.join(', ')}`;
                        warnings.push(`Manual check required — ${bw.conflictDetails}`);
                    }
                }
                updatedBowlers.push(bw);
                dedupeLog.push({
                    recordType: 'bowler',
                    key: keyInfo.primaryKey,
                    rule: keyInfo.pidKey ? 'ui_merge=(innings,playerId)' : 'ui_merge=(innings,alias_name)',
                    action: bw.needs_review ? 'ui_conflict_flagged' : 'merged_into_existing_ui_row',
                    item: bw.name
                });
            } else {
                newBowlers.push(bw);
            }
        }

        const conflictRows = [...batters, ...bowlers].filter(x => x.needs_review && x.conflictDetails);
        if (conflictRows.length > 0) {
            checks.push({
                ok: false,
                label: `Inn ${innNo} manual check needed: ${conflictRows.map(c => c.conflictDetails).join(' | ')}`
            });
        }

        const totalMetaResolved = effTotalRuns !== null
            ? { runs: effTotalRuns, wkts: effTotalWkts, overs: effTotalOvers, oversStr: effTotalOversStr, team: battingTeam || null, source: totalMetaByInn[innNo]?.source || meta.source }
            : totalMetaByInn[innNo];

        byInnings[innNo] = {
            inningsNumber: innNo,
            team: battingTeam || null,
            batters: newBatters,
            updatedBatters,
            allBatters: batters,
            bowlers: newBowlers,
            updatedBowlers,
            allBowlers: bowlers,
            rejectedSquadPlayers,
            extras,
            totalMeta: totalMetaResolved,
            fow: fowCalc.fallOfWickets,
            fowCalc,
            sessCalc,
            phaseWkts: fowCalc.hasEvents ? fowCalc.pitchStatsPhaseWkts : null,
            phaseRuns: sessCalc.brackets.length > 0 ? sessCalc.pitchStatsPhaseRuns : null
        };

        const hasAnyInnData = effTotalRuns != null || fowCalc.hasEvents || sessCalc.rawSessionRows.length > 0 || batters.length > 0 || bowlers.length > 0;
        if (hasAnyInnData) {
            inningsStructured.push({
                inningsNumber: innNo,
                team: battingTeam || null,
                totalRuns: effTotalRuns,
                wickets: effTotalWkts,
                overs: effTotalOversStr,
                batters,
                bowlers,
                extras: extras?.total ?? null,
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

    const touchedArr = [...touchedInnings];
    const primaryInnings = touchedArr.length === 1
        ? touchedArr[0]
        : (touchedInnings.has(requestedTargetInnings) ? requestedTargetInnings : (touchedArr[0] || requestedTargetInnings));
    const primarySlot = byInnings[primaryInnings];

    const totalBatFound = byInnings[1].allBatters.length + byInnings[2].allBatters.length;
    const totalBowlFound = byInnings[1].allBowlers.length + byInnings[2].allBowlers.length;
    const totalSessFound = inningsEngines[1].sessCalc.rawSessionRows.length + inningsEngines[2].sessCalc.rawSessionRows.length;
    const totalFowFound = (inningsEngines[1].fowCalc.hasEvents ? 1 : 0) + (inningsEngines[2].fowCalc.hasEvents ? 1 : 0);

    const allUnsupported = frameResults.length > 0 && frameResults.every(f => f?.unsupported);
    let sectionNotFound = false;
    let sectionNotFoundMessage = null;
    if (!allUnsupported) {
        if (scanMode === 'bat' && totalBatFound === 0 && allRejectedSquadPlayers.length === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No batting section found in this screenshot';
        } else if (scanMode === 'bowl' && totalBowlFound === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No bowling section found in this screenshot';
        } else if (scanMode === 'session' && totalSessFound === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No session table found in this screenshot';
        } else if (scanMode === 'fow' && totalFowFound === 0) {
            sectionNotFound = true;
            sectionNotFoundMessage = 'No FOW found in this screenshot';
        }
    }

    const structuredMatchOutput = {
        scanMode,
        scanModeLabel: SCAN_MODE_LABELS[scanMode] || scanMode,
        detectedInnings: primaryInnings,
        touchedInnings: touchedArr,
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
        rejectedSquadPlayers: allRejectedSquadPlayers,
        dedupeLog
    };

    return {
        scanMode,
        scanModeLabel: SCAN_MODE_LABELS[scanMode] || scanMode,
        detectedInnings: primaryInnings,
        touchedInnings: touchedArr,
        inningsAutoRouted: touchedArr.length === 1 && primaryInnings !== requestedTargetInnings,
        allowHeaderWrite,
        unsupported: allUnsupported,
        unsupportedMessage: allUnsupported ? (unsupportedMessages[0] || 'Unsupported page') : null,
        sectionNotFound,
        sectionNotFoundMessage,
        pageTypes: [...pageTypes],
        byInnings,
        batters: primarySlot.batters,
        updatedBatters: primarySlot.updatedBatters,
        bowlers: primarySlot.bowlers,
        updatedBowlers: primarySlot.updatedBowlers,
        allBatters: primarySlot.allBatters,
        allBowlers: primarySlot.allBowlers,
        rejectedSquadPlayers: allRejectedSquadPlayers,
        fow: primarySlot.fow,
        fowByInnings: { 1: inningsEngines[1].fowCalc, 2: inningsEngines[2].fowCalc },
        fowStageLogs,
        sessionsByInnings: { 1: inningsEngines[1].sessCalc, 2: inningsEngines[2].sessCalc },
        inningsHeaderMeta,
        appBarMeta,
        powerplay,
        didNotBat: [...didNotBatSet],
        extras: primarySlot.extras,
        totalMeta: primarySlot.totalMeta,
        matchResult,
        matchResultText,
        phaseWkts: primarySlot.phaseWkts,
        phaseRuns: primarySlot.phaseRuns,
        structuredMatchOutput,
        dedupeLog,
        checks,
        repairs,
        warnings,
        mergedExistingCount: primarySlot.updatedBatters.length + primarySlot.updatedBowlers.length
    };
}
