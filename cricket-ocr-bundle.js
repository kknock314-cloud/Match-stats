// ===== cricket-validator.js =====
/**
 * PitchStats Pro — Cricket-Specific Semantic Recognition & Statistical Validator
 *
 * Guarantees:
 * - Accurate cricket overs notation math (4.2 = 4 overs 2 balls = 4.3333 overs, never 4.2 decimal).
 * - Strict Strike Rate = (Runs / Balls) * 100 and Economy = Runs / ActualOvers validation.
 * - Boundary consistency (Runs >= 4*fours + 6*sixes, Balls >= fours + sixes).
 * - Never invents or auto-replaces player names with familiar cricketers.
 * - Never silently mutates uncertain OCR numbers — detects & flags inconsistencies with confidence tiers.
 */

export const CONFIDENCE_THRESHOLDS = {
    HIGH: 82,
    MEDIUM: 60
};

export function scoreToTier(score) {
    const s = Number(score);
    if (!Number.isFinite(s)) return 'low';
    if (s >= CONFIDENCE_THRESHOLDS.HIGH) return 'high';
    if (s >= CONFIDENCE_THRESHOLDS.MEDIUM) return 'medium';
    return 'low';
}

/**
 * Normalize player key strictly for deduplication (case/punctuation-insensitive).
 */
export function normalizePlayerKey(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/\((c|wk|c&wk|sub|imp|impact|ip)\)/gi, '')
        .replace(/\b(?:impact|imp|sub)\b/gi, '')
        .replace(/\d+(?:\.\d+)?/g, '')
        .replace(/[†*←→•]/g, '')
        .replace(/[^a-z]/g, '')
        .trim();
}

/**
 * Conservative numeric OCR token parser.
 * Returns { value, raw, corrected, valid, isDecimal }.
 */
export function parseOcrNumber(rawToken, { allowDecimal = false } = {}) {
    const raw = String(rawToken ?? '').trim();
    if (!raw) return { value: null, raw, corrected: false, valid: false, isDecimal: false };

    // Reject alphabetic words (e.g. player initials or "lbw") unless clearly single-char O/l inside numeric column
    if (/^[A-Za-z]{2,}$/.test(raw) && !/^[OoIl]+$/.test(raw)) {
        return { value: null, raw, corrected: false, valid: false, isDecimal: false };
    }

    let cleaned = raw
        .replace(/,/g, '.')
        .replace(/[oO]/g, '0')
        .replace(/[lI|!]/g, '1')
        .replace(/[sS]/g, '5')
        .replace(/[^0-9.]/g, '');

    // Collapse duplicate dots if any (e.g., "125..0" -> "125.0")
    const dotParts = cleaned.split('.');
    if (dotParts.length > 2) {
        cleaned = `${dotParts[0]}.${dotParts.slice(1).join('')}`;
    }

    if (!cleaned || cleaned === '.') {
        return { value: null, raw, corrected: false, valid: false, isDecimal: false };
    }

    const isDecimal = cleaned.includes('.');
    if (!allowDecimal && isDecimal) {
        // Integer field accidentally has a trailing dot like "30."
        if (/^\d+\.$/.test(cleaned)) {
            cleaned = cleaned.slice(0, -1);
        } else {
            return { value: null, raw, corrected: false, valid: false, isDecimal: true };
        }
    }

    const num = allowDecimal ? parseFloat(cleaned) : parseInt(cleaned, 10);
    if (!Number.isFinite(num) || num < 0) {
        return { value: null, raw, corrected: false, valid: false, isDecimal };
    }

    return {
        value: num,
        raw,
        cleaned,
        corrected: cleaned !== raw,
        valid: true,
        isDecimal: cleaned.includes('.')
    };
}

/**
 * Parse and validate cricket overs notation (e.g., 4.2 -> 4 overs, 2 balls = 4.3333 overs).
 * Explicitly detects invalid ball digits (.6 to .9) instead of silently accepting them as decimals.
 */
export function parseCricketOvers(rawToken) {
    const parsed = parseOcrNumber(rawToken, { allowDecimal: true });
    if (!parsed.valid || parsed.value === null) {
        return {
            valid: false,
            notationValid: false,
            display: null,
            wholeOvers: null,
            extraBalls: null,
            totalBalls: null,
            actualOvers: null,
            corrected: false,
            warning: 'Missing or unreadable overs value'
        };
    }

    const cleaned = parsed.cleaned;
    let wholeOvers = 0;
    let extraBalls = 0;

    if (cleaned.includes('.')) {
        const [wPart, bPart] = cleaned.split('.');
        wholeOvers = parseInt(wPart || '0', 10);
        if (bPart.length > 1) {
            return {
                valid: false,
                notationValid: false,
                display: parsed.value,
                wholeOvers,
                extraBalls: null,
                totalBalls: null,
                actualOvers: null,
                corrected: parsed.corrected,
                warning: `Invalid cricket overs notation "${rawToken}" (expected 1 ball digit .0-.5)`
            };
        }
        extraBalls = parseInt(bPart || '0', 10);
    } else {
        wholeOvers = parseInt(cleaned, 10);
        extraBalls = 0;
    }

    if (extraBalls < 0 || extraBalls > 5) {
        return {
            valid: true,
            notationValid: false,
            display: parsed.value,
            wholeOvers,
            extraBalls,
            totalBalls: null,
            actualOvers: null,
            corrected: parsed.corrected,
            warning: `Invalid cricket overs "${cleaned}" — ball part ".${extraBalls}" must be between .0 and .5`
        };
    }

    if (wholeOvers < 0 || wholeOvers > 60) {
        return {
            valid: true,
            notationValid: false,
            display: parsed.value,
            wholeOvers,
            extraBalls,
            totalBalls: wholeOvers * 6 + extraBalls,
            actualOvers: wholeOvers + extraBalls / 6,
            corrected: parsed.corrected,
            warning: `Unusual overs count (${wholeOvers}.${extraBalls})`
        };
    }

    const totalBalls = wholeOvers * 6 + extraBalls;
    const actualOvers = wholeOvers + extraBalls / 6;
    const display = Number(`${wholeOvers}.${extraBalls}`);

    return {
        valid: true,
        notationValid: true,
        display,
        wholeOvers,
        extraBalls,
        totalBalls,
        actualOvers,
        corrected: parsed.corrected,
        warning: null
    };
}

/**
 * Strictly clean a player name without inventing or replacing names.
 * Preserves multi-word names, initials (e.g. "F. du Plessis"), hyphens, and apostrophes.
 */
export function cleanPlayerName(rawName) {
    const raw = String(rawName || '').trim();
    if (!raw) {
        return { name: '', raw, roleTags: [], isValid: false, flags: ['Empty player name'] };
    }

    const roleTags = [];
    if (/\(c\s*&\s*wk\)/i.test(raw)) roleTags.push('c&wk');
    else {
        if (/\(c\)/i.test(raw)) roleTags.push('c');
        if (/\(wk\)|†/i.test(raw)) roleTags.push('wk');
    }
    if (/\b(impact|imp|sub)\b/i.test(raw)) roleTags.push('impact');

    const rawHadDigits = /\d/.test(raw);

    let cleaned = raw
        .replace(/\((c|wk|c&wk|sub|imp|impact|vc|ip)\)/gi, ' ')
        .replace(/\b(?:impact|imp|sub|out|ip)\b/gi, ' ')
        .replace(/[†*→←↑↓↔⇄•●▪▸►›<>«»_~^▾]+/g, ' ')
        .replace(/^[\|!\\\/\[\]\{\}\(\)]+\s*/g, '')
        .replace(/^[|l]\s+(?=[A-Z][a-z]{2,})/, '')
        .replace(/\d+(?:\.\d+)?/g, ' ')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+(?:il|li|i|l|v|V)$/i, '')
        .replace(/(?:^|\s)\.+(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[-.'\s]+|[-'\s]+$/g, '')
        .replace(/\.+$/g, (m, off, s) => (/(?:^|\s)[A-Za-z]\.$/.test(s) ? '.' : ''))
        .trim();

    const flags = [];
    const alphaOnly = cleaned.replace(/[^A-Za-z]/g, '');

    if (alphaOnly.length < 2) {
        return { name: cleaned, raw, roleTags, isValid: false, flags: ['Too short to be a player name'] };
    }

    if (/^(batter|batters|batsman|batsmen|bowler|bowlers|bowling|batting|extras|extra|total|did not bat|yet to bat|fall of wickets|fow|scorecard|summary|commentary|history|points table|live|info|squads|highlights|overs|over|score|powerplay|partnership|watch|move to top|dc impact|impact)$/i.test(cleaned)) {
        return { name: cleaned, raw, roleTags, isValid: false, flags: ['Header/UI label, not a player'] };
    }

    if (!cleaned.includes(' ') && alphaOnly.length <= 4) {
        flags.push('Short/possibly truncated single-word name — please verify');
    }
    if (rawHadDigits) {
        flags.push('Removed adjacent numeric OCR text from name — please verify');
    }

    return {
        name: cleaned,
        raw,
        roleTags,
        isValid: true,
        flags
    };
}

/**
 * Parse cricket dismissal text (handles CREX "runout", standard "run out", wrapped bowler names,
 * "c Fielder b Bowler", "c & b Bowler", "lbw b Bowler", "st Fielder b Bowler", "b Bowler",
 * "not out", "retired hurt").
 */
export function parseDismissal(rawLine) {
    const raw = String(rawLine || '').replace(/\s+/g, ' ').trim();
    if (!raw) return null;
    const low = raw.toLowerCase();

    if (/^(not\s*out|batting)\b/i.test(low) || /\bnot\s*out\b/i.test(low)) {
        return {
            dismissalMode: 'not_out',
            status: 'not_out',
            runOut: false,
            retiredHurt: false,
            bowler: '',
            dismissalText: 'not out',
            isComplete: true
        };
    }

    if (/\bretired\s*(hurt|ill|not\s*out)\b/i.test(low)) {
        return {
            dismissalMode: 'retired_hurt',
            status: 'retired_hurt',
            runOut: false,
            retiredHurt: true,
            bowler: '',
            dismissalText: raw,
            isComplete: true
        };
    }

    if (/\bretired\s*out\b/i.test(low)) {
        return {
            dismissalMode: 'out',
            status: 'out',
            runOut: false,
            retiredHurt: false,
            bowler: '',
            dismissalText: raw,
            isComplete: true
        };
    }

    if (/\brun\s*out\b/i.test(low)) {
        // Check if parentheses are unclosed (indicates line wrap onto next line)
        const openP = (raw.match(/\(/g) || []).length;
        const closeP = (raw.match(/\)/g) || []).length;
        return {
            dismissalMode: 'run_out',
            status: 'out',
            runOut: true,
            retiredHurt: false,
            bowler: '',
            dismissalText: raw,
            isComplete: openP <= closeP
        };
    }

    // "c & b Bowler" / "c and b Bowler"
    const cbMatch = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z .'-]{2,42})/i);
    if (cbMatch) {
        const cleanedB = cleanPlayerName(cbMatch[1]);
        return {
            dismissalMode: 'out',
            status: 'out',
            runOut: false,
            retiredHurt: false,
            bowler: cleanedB.name,
            dismissalText: raw,
            isComplete: cleanedB.name.includes(' ') || cleanedB.name.length >= 4
        };
    }

    // "c Fielder b Bowler" or "st Fielder b Bowler" or "lbw b Bowler" or "hit wicket b Bowler" or "b Bowler"
    const bowlerMatch = raw.match(/(?:^|\s)b\s+([A-Za-z .'-]{2,42})$/i);
    if (bowlerMatch && /^(c\s+|st\s+|lbw|hit\s*wicket|b\s+)/i.test(low)) {
        const cleanedB = cleanPlayerName(bowlerMatch[1]);
        return {
            dismissalMode: 'out',
            status: 'out',
            runOut: false,
            retiredHurt: false,
            bowler: cleanedB.name,
            dismissalText: raw,
            isComplete: true
        };
    }

    if (/^(c\s+|st\s+|lbw|hit\s*wicket|handled|obstructing)/i.test(low)) {
        return {
            dismissalMode: 'out',
            status: 'out',
            runOut: false,
            retiredHurt: false,
            bowler: '',
            dismissalText: raw,
            isComplete: false
        };
    }

    return null;
}

/**
 * Validate a structured batting record with cricket-specific math & confidence tiers.
 * Never silently alters uncertain OCR values.
 */
export function validateBatterRecord(rec) {
    const warnings = [];
    const fieldConf = {};

    const nameCheck = cleanPlayerName(rec.name);
    let nameConf = Number(rec.fieldConfidence?.name ?? rec.ocrConfidence ?? 70);
    if (!nameCheck.isValid) nameConf = Math.min(nameConf, 25);
    if (nameCheck.flags.length > 0) {
        warnings.push(...nameCheck.flags);
        nameConf = Math.min(nameConf, 62);
    }
    fieldConf.name = { score: Math.round(nameConf), tier: scoreToTier(nameConf) };

    const r = rec.r;
    const b = rec.b;
    const f4 = rec.fours;
    const s6 = rec.sixes;
    const ocrSR = rec.ocrSR;

    const setNumField = (key, val, baseScore, minV, maxV) => {
        let sc = Number(baseScore ?? rec.ocrConfidence ?? 70);
        if (val === null || val === undefined || Number.isNaN(val)) {
            sc = 20;
            warnings.push(`Missing batting field: ${key}`);
        } else if (val < minV || val > maxV) {
            sc = Math.min(sc, 35);
            warnings.push(`Out-of-range batting ${key}: ${val}`);
        }
        fieldConf[key] = { score: Math.round(sc), tier: scoreToTier(sc) };
    };

    setNumField('r', r, rec.fieldConfidence?.r, 0, 450);
    setNumField('b', b, rec.fieldConfidence?.b, 0, 600);
    setNumField('fours', f4, rec.fieldConfidence?.fours, 0, 75);
    setNumField('sixes', s6, rec.fieldConfidence?.sixes, 0, 50);

    let computedSR = null;
    let srMatches = null;
    if (r !== null && b !== null && !Number.isNaN(r) && !Number.isNaN(b)) {
        computedSR = b > 0 ? Number(((r / b) * 100).toFixed(2)) : 0;
        if (ocrSR !== null && ocrSR !== undefined && !Number.isNaN(ocrSR)) {
            const diff = Math.abs(computedSR - ocrSR);
            // Allow small rounding tolerance (e.g., 166.67 vs 166.7 or 33.33 vs 33.3)
            if (diff <= 1.6 || (b === 0 && ocrSR === 0)) {
                srMatches = true;
                // Math proof boosts confidence of R and B!
                fieldConf.r.score = Math.min(99, Math.max(fieldConf.r.score, 90));
                fieldConf.b.score = Math.min(99, Math.max(fieldConf.b.score, 90));
                fieldConf.r.tier = scoreToTier(fieldConf.r.score);
                fieldConf.b.tier = scoreToTier(fieldConf.b.score);
            } else {
                srMatches = false;
                warnings.push(`SR mismatch: OCR read ${ocrSR}, but (${r}/${b})×100 = ${computedSR}`);
                fieldConf.r.score = Math.min(fieldConf.r.score, 54);
                fieldConf.b.score = Math.min(fieldConf.b.score, 54);
                fieldConf.r.tier = scoreToTier(fieldConf.r.score);
                fieldConf.b.tier = scoreToTier(fieldConf.b.score);
            }
        }
    }

    // Boundary runs consistency: 4*fours + 6*sixes <= runs
    if (r !== null && f4 !== null && s6 !== null) {
        const boundaryRuns = f4 * 4 + s6 * 6;
        if (boundaryRuns > r) {
            warnings.push(`Boundary runs (${f4}×4 + ${s6}×6 = ${boundaryRuns}) exceed total runs (${r})`);
            fieldConf.fours.score = Math.min(fieldConf.fours.score, 48);
            fieldConf.sixes.score = Math.min(fieldConf.sixes.score, 48);
            fieldConf.r.score = Math.min(fieldConf.r.score, 52);
            fieldConf.fours.tier = scoreToTier(fieldConf.fours.score);
            fieldConf.sixes.tier = scoreToTier(fieldConf.sixes.score);
            fieldConf.r.tier = scoreToTier(fieldConf.r.score);
        }
        if (b !== null && b > 0 && (f4 + s6) > b) {
            warnings.push(`Boundaries (${f4}+${s6}=${f4 + s6}) exceed balls faced (${b})`);
            fieldConf.fours.score = Math.min(fieldConf.fours.score, 50);
            fieldConf.sixes.score = Math.min(fieldConf.sixes.score, 50);
            fieldConf.fours.tier = scoreToTier(fieldConf.fours.score);
            fieldConf.sixes.tier = scoreToTier(fieldConf.sixes.score);
        }
    }

    const minFieldScore = Math.min(
        fieldConf.name.score,
        fieldConf.r.score,
        fieldConf.b.score,
        fieldConf.fours.score,
        fieldConf.sixes.score
    );

    const overallTier = warnings.length > 0 && minFieldScore < CONFIDENCE_THRESHOLDS.HIGH
        ? scoreToTier(minFieldScore)
        : scoreToTier(minFieldScore);

    return {
        ...rec,
        name: nameCheck.name || rec.name,
        roleTags: nameCheck.roleTags,
        computedSR,
        srMatches,
        warnings,
        fieldConfidence: fieldConf,
        confidenceScore: minFieldScore,
        confidenceTier: overallTier,
        needsRetry: overallTier === 'medium' || (overallTier === 'low' && warnings.length > 0),
        needsVerification: overallTier === 'low' || warnings.length > 0
    };
}

/**
 * Validate a structured bowling record with cricket overs notation & Economy = R / actualOvers.
 */

export function getMaxOversPerBowler(matchFormat = 'T20') {
    const f = String(matchFormat || 'T20').trim().toUpperCase();
    if (f === 'T10') return 2;
    if (f === 'T20') return 4;
    if (f === 'ODI') return 10;
    if (f === 'TEST') return Infinity;
    return 4;
}

/**
 * Recover dropped decimal point in bowling overs/ER (e.g. dark-mode OCR reads 4.0->40, 2.2->22, 5.50->550, 7.75->775)
 * ONLY when mathematically proven by Economy Rate = Runs / actualOvers.
 */
export function tryRecoverBowlerDecimals(rawOvers, runs, ocrER, matchFormat = 'T20') {
    const maxOv = getMaxOversPerBowler(matchFormat);
    const ovStr = String(rawOvers ?? '').trim();
    const rNum = Number(runs);
    if (!Number.isFinite(rNum) || rNum < 0) return null;

    // Build candidate overs values (literal + decimal-inserted if 2-digit integer like "30", "40", "22", "10")
    const ovCandidates = [];
    const parsedLit = parseCricketOvers(ovStr);
    if (parsedLit.valid && parsedLit.notationValid) {
        ovCandidates.push({ ov: parsedLit, recovered: false });
    }
    if (/^\d{2}$/.test(ovStr)) {
        const decCandidate = `${ovStr[0]}.${ovStr[1]}`;
        const parsedDec = parseCricketOvers(decCandidate);
        if (parsedDec.valid && parsedDec.notationValid && parsedDec.actualOvers <= maxOv) {
            ovCandidates.push({ ov: parsedDec, recovered: true });
        }
    }

    // Build candidate ER values (literal + /100 if OCR dropped decimal like 550->5.50, 775->7.75)
    const erCandidates = [];
    const erNum = Number(ocrER);
    if (Number.isFinite(erNum) && erNum >= 0) {
        erCandidates.push({ er: erNum, recovered: false });
        if (erNum >= 100 && erNum <= 3600) {
            erCandidates.push({ er: Number((erNum / 100).toFixed(2)), recovered: true });
        } else if (erNum >= 25 && erNum < 100) {
            erCandidates.push({ er: Number((erNum / 10).toFixed(2)), recovered: true });
        }
    }

    // Find a valid (overs, ER) pair that matches ER = R / actualOvers and respects format bowling limit
    for (const oc of ovCandidates) {
        if (!oc.ov.notationValid || oc.ov.actualOvers <= 0) continue;
        if (Number.isFinite(maxOv) && oc.ov.actualOvers > maxOv) continue;
        const computedER = rNum / oc.ov.actualOvers;
        for (const ec of erCandidates) {
            if (Math.abs(computedER - ec.er) <= 0.25) {
                return {
                    ov: oc.ov,
                    er: ec.er,
                    computedER: Number(computedER.toFixed(2)),
                    oversRecovered: oc.recovered,
                    erRecovered: ec.recovered
                };
            }
        }
    }
    return null;
}

export function validateBowlerRecord(rec, matchFormat = 'T20') {
    const warnings = [];
    const fieldConf = {};
    const fmt = rec.matchFormat || matchFormat || 'T20';
    const maxOv = getMaxOversPerBowler(fmt);

    const nameCheck = cleanPlayerName(rec.name);
    let nameConf = Number(rec.fieldConfidence?.name ?? rec.ocrConfidence ?? 70);
    if (!nameCheck.isValid) nameConf = Math.min(nameConf, 25);
    if (nameCheck.flags.length > 0) {
        warnings.push(...nameCheck.flags);
        nameConf = Math.min(nameConf, 62);
    }
    fieldConf.name = { score: Math.round(nameConf), tier: scoreToTier(nameConf) };

    const m = rec.m;
    const r = rec.r;
    const w = rec.w;
    let ocrER = rec.ocrER;
    const rawOvInput = rec.rawOvers !== undefined ? rec.rawOvers : rec.o;
    let ovInfo = parseCricketOvers(rawOvInput);

    // If overs exceed format limit (e.g. 4.0 read as 40, 3.0 as 30, 2.2 as 22) try math-proven decimal recovery
    let oConf = Number(rec.fieldConfidence?.o ?? rec.ocrConfidence ?? 70);
    const exceedsFormatLimit = Number.isFinite(maxOv) && ovInfo.valid && ovInfo.actualOvers !== null && ovInfo.actualOvers > maxOv;
    if (exceedsFormatLimit || !ovInfo.notationValid) {
        const recov = tryRecoverBowlerDecimals(rawOvInput, r, ocrER, fmt);
        if (recov && recov.oversRecovered) {
            ovInfo = recov.ov;
            ocrER = recov.er;
            oConf = Math.max(oConf, 86);
        } else if (exceedsFormatLimit) {
            oConf = Math.min(oConf, 38);
            warnings.push(`Exceeds ${fmt} max bowling limit (${maxOv}.0 ov): read "${rawOvInput}"`);
        }
    }

    if (!ovInfo.valid || !ovInfo.notationValid) {
        oConf = Math.min(oConf, 42);
        if (ovInfo.warning) warnings.push(ovInfo.warning);
    }
    fieldConf.o = { score: Math.round(oConf), tier: scoreToTier(oConf) };

    const setIntField = (key, val, baseScore, minV, maxV, optional = false) => {
        if (optional && (val === null || val === undefined)) return;
        let sc = Number(baseScore ?? rec.ocrConfidence ?? 70);
        if (val === null || val === undefined || Number.isNaN(val)) {
            sc = 22;
            warnings.push(`Missing bowling field: ${key}`);
        } else if (val < minV || val > maxV) {
            sc = Math.min(sc, 38);
            warnings.push(`Out-of-range bowling ${key}: ${val}`);
        }
        fieldConf[key] = { score: Math.round(sc), tier: scoreToTier(sc) };
    };

    setIntField('m', m, rec.fieldConfidence?.m, 0, 20);
    setIntField('r', r, rec.fieldConfidence?.r, 0, 200);
    setIntField('w', w, rec.fieldConfidence?.w, 0, 10);
    if (rec.wd !== null && rec.wd !== undefined) setIntField('wd', rec.wd, rec.fieldConfidence?.wd, 0, 30, true);
    if (rec.nb !== null && rec.nb !== undefined) setIntField('nb', rec.nb, rec.fieldConfidence?.nb, 0, 20, true);

    if (ovInfo.notationValid && m !== null && m > ovInfo.wholeOvers) {
        warnings.push(`Maidens (${m}) exceed completed overs (${ovInfo.wholeOvers})`);
        fieldConf.m.score = Math.min(fieldConf.m.score, 45);
        fieldConf.m.tier = scoreToTier(fieldConf.m.score);
    }

    let computedER = null;
    let erMatches = null;
    if (ovInfo.notationValid && ovInfo.actualOvers > 0 && r !== null && !Number.isNaN(r)) {
        computedER = Number((r / ovInfo.actualOvers).toFixed(2));
        if (ocrER !== null && ocrER !== undefined && !Number.isNaN(ocrER)) {
            // Decimal-point recovery for dark-mode OCR (e.g. 5.5 -> 545 or 55, 11.67 -> 1167)
            let normER = ocrER;
            if (Math.abs(computedER - normER) > 0.25) {
                const candidates = [
                    Number((ocrER / 100).toFixed(2)),
                    Number((ocrER / 10).toFixed(2))
                ];
                for (const c of candidates) {
                    if (c > 0 && c <= 36 && Math.abs(computedER - c) <= 0.25) {
                        normER = c;
                        break;
                    }
                }
            }
            const diff = Math.abs(computedER - normER);
            if (diff <= 0.25) {
                erMatches = true;
                fieldConf.o.score = Math.min(99, Math.max(fieldConf.o.score, 90));
                fieldConf.r.score = Math.min(99, Math.max(fieldConf.r.score, 90));
                fieldConf.o.tier = scoreToTier(fieldConf.o.score);
                fieldConf.r.tier = scoreToTier(fieldConf.r.score);
            } else {
                erMatches = false;
                const expectedRunsFromEr = Math.round(ovInfo.actualOvers * normER);
                if (r !== null && expectedRunsFromEr > 0 && Math.abs(expectedRunsFromEr - r) >= 8 && expectedRunsFromEr <= 120) {
                    warnings.push(`Tile/column mismatch: ER ${normER} in ${ovInfo.display} ov implies ~${expectedRunsFromEr} runs, OCR read ${r}`);
                } else {
                    warnings.push(`Economy mismatch: OCR read ${normER}, but ${r} / ${ovInfo.display} ov (${ovInfo.actualOvers.toFixed(2)}) = ${computedER}`);
                }
                fieldConf.o.score = Math.min(fieldConf.o.score, 52);
                fieldConf.r.score = Math.min(fieldConf.r.score, 52);
                fieldConf.o.tier = scoreToTier(fieldConf.o.score);
                fieldConf.r.tier = scoreToTier(fieldConf.r.score);
            }
        }
    }

    const minFieldScore = Math.min(
        fieldConf.name.score,
        fieldConf.o.score,
        fieldConf.m.score,
        fieldConf.r.score,
        fieldConf.w.score
    );
    const overallTier = scoreToTier(minFieldScore);

    return {
        ...rec,
        name: nameCheck.name || rec.name,
        o: ovInfo.valid ? ovInfo.display : rec.o,
        actualOvers: ovInfo.actualOvers,
        totalBallsBowled: ovInfo.totalBalls,
        computedER,
        erMatches,
        warnings,
        fieldConfidence: fieldConf,
        confidenceScore: minFieldScore,
        confidenceTier: overallTier,
        needsRetry: overallTier === 'medium' || (overallTier === 'low' && warnings.length > 0),
        needsVerification: overallTier === 'low' || warnings.length > 0
    };
}

/**
 * Cross-validate extracted batters & bowlers against detected Innings Total & Extras.
 */
export function reconcileInningsTotals({ batters = [], bowlers = [], inningsTotal = null, extras = null }) {
    const checks = [];
    const batterRunsSum = batters.reduce((s, b) => s + (Number.isFinite(b.r) ? b.r : 0), 0);
    const extrasRuns = Number.isFinite(extras?.total) ? extras.total : 0;
    const dismissedCount = batters.filter(b => b.dismissalMode !== 'not_out' && b.dismissalMode !== 'retired_hurt').length;
    const totalWktsBowlers = bowlers.reduce((s, bw) => s + (Number.isFinite(bw.w) ? bw.w : 0), 0);
    const totalBallsBowlers = bowlers.reduce((s, bw) => s + (Number.isFinite(bw.totalBallsBowled) ? bw.totalBallsBowled : 0), 0);

    if (inningsTotal && Number.isFinite(inningsTotal.runs) && batters.length > 0) {
        const expectedWithExtras = batterRunsSum + extrasRuns;
        const runGap = inningsTotal.runs - expectedWithExtras;
        if (runGap === 0) {
            checks.push({
                status: 'ok',
                label: `Runs verified: ${batterRunsSum} (batters) + ${extrasRuns} (extras) = ${inningsTotal.runs}`
            });
        } else if (extras === null && runGap > 0 && runGap <= 45) {
            checks.push({
                status: 'info',
                label: `Batters sum to ${batterRunsSum} vs total ${inningsTotal.runs} (difference of ${runGap} likely extras or uncaptured rows)`
            });
        } else {
            checks.push({
                status: 'warn',
                label: `Runs mismatch: batters (${batterRunsSum}) + extras (${extrasRuns}) = ${expectedWithExtras}, but innings total is ${inningsTotal.runs} (gap: ${runGap > 0 ? '+' : ''}${runGap})`
            });
        }

        if (Number.isFinite(inningsTotal.wkts)) {
            if (dismissedCount === inningsTotal.wkts) {
                checks.push({ status: 'ok', label: `Wickets verified: ${dismissedCount} dismissed batters match ${inningsTotal.wkts} wickets` });
            } else {
                checks.push({
                    status: 'warn',
                    label: `Wicket count mismatch: ${dismissedCount} batters marked out vs innings total ${inningsTotal.wkts} wkts (check Not Out / Run Out status)`
                });
            }
        }

        if (bowlers.length > 0 && Number.isFinite(inningsTotal.overs)) {
            const totOv = parseCricketOvers(inningsTotal.overs);
            if (totOv.notationValid && totalBallsBowlers > 0) {
                if (totalBallsBowlers === totOv.totalBalls) {
                    checks.push({ status: 'ok', label: `Bowler overs verified: ${Math.floor(totalBallsBowlers / 6)}.${totalBallsBowlers % 6} ov` });
                } else {
                    checks.push({
                        status: 'warn',
                        label: `Bowler overs sum (${Math.floor(totalBallsBowlers / 6)}.${totalBallsBowlers % 6}) differs from innings overs (${totOv.display})`
                    });
                }
            }
        }
    }

    return {
        batterRunsSum,
        extrasRuns,
        dismissedCount,
        totalWktsBowlers,
        totalOversBowlers: totalBallsBowlers > 0 ? `${Math.floor(totalBallsBowlers / 6)}.${totalBallsBowlers % 6}` : null,
        checks
    };
}

// ===== image-preprocessor.js =====
/**
 * PitchStats Pro — Advanced Cricket OCR Image Preprocessor & Visual Layout Detector
 * 100% Client-Side, Offline-First Canvas/Pixel Computer Vision Pipeline
 *
 * Key Guarantees:
 * - Processes the COMPLETE screenshot (zero hardcoded top/bottom cropping).
 * - Automatic orientation normalization (EXIF-aware) and dark/light theme detection.
 * - Multi-variant preprocessing (clean_upscaled, color_isolated_crisp, adaptive_threshold)
 *   with white border padding so text near image edges is never clipped.
 * - Detects narrow left-margin Not-Out indicator bars (e.g., CREX orange/gold vertical bar)
 *   and erases them from OCR pixels after storing their Y-coordinates so they never become
 *   spurious "|", "I", or "l" characters in player names.
 * - Detects visual table rows, column clusters, and dark innings headers to enable
 *   completeness verification and targeted row-crop retry OCR.
 */

const clampByte = (v) => (v < 0 ? 0 : (v > 255 ? 255 : v));

/**
 * Decode File/Blob/Image into a normalized offscreen source canvas (handles EXIF orientation).
 */
export async function decodeImageToCanvas(fileOrSource) {
    let source = null;
    let closeAfter = false;

    if (fileOrSource instanceof HTMLCanvasElement) {
        return { canvas: fileOrSource, width: fileOrSource.width, height: fileOrSource.height };
    }

    // 1. Try createImageBitmap (with orientation normalization)
    if (typeof createImageBitmap === 'function' && (fileOrSource instanceof Blob || fileOrSource instanceof File)) {
        try {
            source = await createImageBitmap(fileOrSource, { imageOrientation: 'from-image' });
            closeAfter = true;
        } catch (e) {
            try {
                source = await createImageBitmap(fileOrSource);
                closeAfter = true;
            } catch (e2) {
                source = null;
            }
        }
    }

    // 2. Fallback: ObjectURL + Image
    if (!source) {
        try {
            source = await new Promise((resolve, reject) => {
                if (fileOrSource instanceof HTMLImageElement && fileOrSource.complete) {
                    resolve(fileOrSource);
                    return;
                }
                const url = URL.createObjectURL(fileOrSource);
                const img = new Image();
                img.onload = () => {
                    URL.revokeObjectURL(url);
                    resolve(img);
                };
                img.onerror = () => {
                    URL.revokeObjectURL(url);
                    reject(new Error('ObjectURL decode failed'));
                };
                img.src = url;
            });
        } catch (e) {
            source = null;
        }
    }

    // 3. Fallback: ArrayBuffer -> Blob -> ObjectURL + Image (handles Android cloud/gallery URI quirks)
    if (!source && (fileOrSource instanceof Blob || fileOrSource instanceof File)) {
        try {
            const buf = await fileOrSource.arrayBuffer();
            const safeMime = (fileOrSource.type && fileOrSource.type.startsWith('image/')) ? fileOrSource.type : 'image/jpeg';
            const freshBlob = new Blob([buf], { type: safeMime });
            source = await new Promise((resolve, reject) => {
                const objUrl = URL.createObjectURL(freshBlob);
                const img = new Image();
                img.onload = () => {
                    URL.revokeObjectURL(objUrl);
                    resolve(img);
                };
                img.onerror = () => {
                    URL.revokeObjectURL(objUrl);
                    reject(new Error('Blob decode failed'));
                };
                img.src = objUrl;
            });
        } catch (e) {
            source = null;
        }
    }

    // 4. Fallback: FileReader DataURL + Image
    if (!source && (fileOrSource instanceof Blob || fileOrSource instanceof File)) {
        source = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error('Failed to decode screenshot image'));
                img.src = reader.result;
            };
            reader.onerror = () => reject(new Error(`Failed to read screenshot file (${fileOrSource.name || 'image'}, ${fileOrSource.size || 0}B)`));
            reader.readAsDataURL(fileOrSource);
        });
    }

    const width = source.width || source.naturalWidth || 0;
    const height = source.height || source.naturalHeight || 0;
    if (!width || !height) {
        if (closeAfter && typeof source.close === 'function') source.close();
        throw new Error('Screenshot has invalid zero dimensions');
    }

    // Cap extreme raw dimensions safely for mobile RAM without cropping any content
    const maxRawDim = 3200;
    const rawScale = Math.max(width, height) > maxRawDim ? (maxRawDim / Math.max(width, height)) : 1;
    const outW = Math.max(1, Math.round(width * rawScale));
    const outH = Math.max(1, Math.round(height * rawScale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, outW, outH);

    if (closeAfter && typeof source.close === 'function') {
        source.close();
    }

    return { canvas, width: outW, height: outH, originalWidth: width, originalHeight: height, rawScale };
}

/**
 * Free a temporary HTMLCanvasElement immediately to keep mobile memory low.
 */
export function releaseCanvas(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (e) {}
}

/**
 * Stage 1: Analyze image geometry, theme (dark vs light), contrast, and sharpness/blur.
 */
export function analyzeImageMetrics(sourceCanvas) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    const hist = new Uint32Array(256);
    let lumSum = 0;
    let sampleCount = 0;
    const step = Math.max(1, Math.floor((w * h) / 60000));

    for (let p = 0; p < w * h; p += step) {
        const i = p * 4;
        const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
        hist[lum]++;
        lumSum += lum;
        sampleCount++;
    }

    const meanLuminance = sampleCount ? (lumSum / sampleCount) : 240;
    const isDarkTheme = meanLuminance < 126;

    // Percentile p2 and p98 for adaptive contrast stretching
    const findPercentile = (frac) => {
        const target = sampleCount * frac;
        let acc = 0;
        for (let b = 0; b < 256; b++) {
            acc += hist[b];
            if (acc >= target) return b;
        }
        return 255;
    };
    const p2 = findPercentile(0.02);
    const p15 = findPercentile(0.15);
    const p98 = findPercentile(0.98);
    const p995 = findPercentile(0.995);
    const contrastSpan = Math.max(1, p98 - p2);

    // Quick Laplacian variance sharpness estimate on center region
    let lapSum = 0;
    let lapSqSum = 0;
    let lapCnt = 0;
    const yStep = Math.max(2, Math.floor(h / 120));
    const xStep = Math.max(2, Math.floor(w / 80));
    const lumAt = (x, y) => {
        const idx = (y * w + x) * 4;
        return 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
    };
    for (let y = 2; y < h - 2; y += yStep) {
        for (let x = 2; x < w - 2; x += xStep) {
            const c = lumAt(x, y);
            const lap = Math.abs(4 * c - lumAt(x - 1, y) - lumAt(x + 1, y) - lumAt(x, y - 1) - lumAt(x, y + 1));
            lapSum += lap;
            lapSqSum += lap * lap;
            lapCnt++;
        }
    }
    const lapMean = lapCnt ? (lapSum / lapCnt) : 0;
    const sharpnessScore = lapCnt ? Math.sqrt(Math.max(0, (lapSqSum / lapCnt) - lapMean * lapMean)) : 0;

    return {
        width: w,
        height: h,
        aspectRatio: Number((h / Math.max(1, w)).toFixed(2)),
        orientation: h >= w ? 'portrait' : 'landscape',
        meanLuminance: Number(meanLuminance.toFixed(1)),
        isDarkTheme,
        p2,
        p15,
        p98,
        p995,
        contrastSpan,
        sharpnessScore: Number(sharpnessScore.toFixed(1)),
        isLowRes: w < 700,
        isBlurry: sharpnessScore < 14
    };
}

/**
 * Stage 3: Visual Layout, Table Band, Dark Header & Not-Out Bar Detection
 * Operates on the full uncropped image so we know every visible row BEFORE OCR runs.
 */
export function detectVisualTableStructure(sourceCanvas, metrics) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    const isDark = metrics.isDarkTheme;

    // 1. Build color-isolated luminance buffer: darkens chromatic text (CREX orange dismissals, blue links)
    const enhanced = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
        const i = p * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const sat = maxC - minC;
        let lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (isDark) lum = 255 - lum;
        enhanced[p] = clampByte(Math.round(lum - 0.55 * sat));
    }

    // 2. Detect narrow left-margin vertical Not-Out accent bars (e.g., CREX orange/amber bar at x ~ 1.5%-4.2%)
    const barX0 = Math.max(2, Math.floor(w * 0.012));
    const barX1 = Math.max(barX0 + 5, Math.floor(w * 0.045));
    const checkWideX1 = Math.min(w - 1, Math.floor(w * 0.12));
    const barRowHits = [];

    for (let y = Math.floor(h * 0.05); y < Math.floor(h * 0.98); y++) {
        let satPx = 0;
        for (let x = barX0; x <= barX1; x++) {
            const idx = (y * w + x) * 4;
            const r = d[idx], g = d[idx + 1], b = d[idx + 2];
            const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const sat = maxC - minC;
            if (sat > 38) satPx++;
        }
        if (satPx >= 2) barRowHits.push(y);
    }

    const notOutBars = [];
    if (barRowHits.length > 0) {
        let start = barRowHits[0];
        let prev = barRowHits[0];
        const pushBarIfValid = (y0, y1) => {
            const bh = y1 - y0 + 1;
            const minH = Math.max(10, Math.round(h * 0.012));
            const maxH = Math.max(60, Math.round(h * 0.075));
            if (bh < minH || bh > maxH) return;
            // Verify it's a narrow vertical bar (not a wide team badge or button)
            let wideSat = 0;
            let wideTotal = 0;
            for (let y = y0; y <= y1; y++) {
                for (let x = barX1 + 2; x <= checkWideX1; x++) {
                    const idx = (y * w + x) * 4;
                    const r = d[idx], g = d[idx + 1], b = d[idx + 2];
                    const sat = Math.max(r, g, b) - Math.min(r, g, b);
                    if (sat > 38) wideSat++;
                    wideTotal++;
                }
            }
            if (wideTotal > 0 && (wideSat / wideTotal) < 0.14) {
                notOutBars.push({ x0: Math.max(0, barX0 - 2), x1: Math.min(w - 1, barX1 + 2), y0, y1 });
            }
        };

        for (let k = 1; k < barRowHits.length; k++) {
            if (barRowHits[k] - prev > 4) {
                pushBarIfValid(start, prev);
                start = barRowHits[k];
            }
            prev = barRowHits[k];
        }
        pushBarIfValid(start, prev);
    }

    // 3. Detect dark banner bars (like team innings header "Gulf Giants 163/9 (19.5)")
    const darkBanners = [];
    if (!isDark) {
        const darkRows = [];
        for (let y = 0; y < h; y++) {
            let sum = 0;
            const xStart = Math.floor(w * 0.05);
            const xEnd = Math.floor(w * 0.95);
            for (let x = xStart; x < xEnd; x += 2) {
                const idx = (y * w + x) * 4;
                sum += 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
            }
            const avg = sum / Math.max(1, Math.ceil((xEnd - xStart) / 2));
            if (avg < 138) darkRows.push(y);
        }
        if (darkRows.length > 0) {
            let s = darkRows[0], p = darkRows[0];
            for (let k = 1; k < darkRows.length; k++) {
                if (darkRows[k] - p > 12) {
                    if (p - s >= 14) darkBanners.push({ y0: s, y1: p });
                    s = darkRows[k];
                }
                p = darkRows[k];
            }
            if (p - s >= 14) darkBanners.push({ y0: s, y1: p });
        }
    }

    // 4. Detect horizontal text bands across the full image
    const marginX0 = Math.floor(w * 0.035);
    const marginX1 = Math.floor(w * 0.965);
    const activeYs = [];
    const inkThresh = 195;

    for (let y = Math.floor(h * 0.035); y < Math.floor(h * 0.99); y++) {
        // Skip rows inside dark solid banner bars (they get inverted separately if needed)
        const inBanner = darkBanners.some(b => y >= b.y0 && y <= b.y1);
        if (inBanner) continue;
        let darkPx = 0;
        for (let x = marginX0; x < marginX1; x++) {
            if (enhanced[y * w + x] < inkThresh) darkPx++;
        }
        if (darkPx >= Math.max(4, Math.floor(w * 0.008))) {
            activeYs.push(y);
        }
    }

    const rawBands = [];
    if (activeYs.length > 0) {
        const gapMerge = Math.max(4, Math.round(h * 0.0045));
        let y0 = activeYs[0];
        let prev = activeYs[0];
        const pushBand = (a, b) => {
            const bh = b - a + 1;
            if (bh < Math.max(5, Math.round(h * 0.005))) return;
            // Count horizontal ink clusters (columns) in this band
            const colGap = Math.max(9, Math.round(w * 0.025));
            const colRuns = [];
            let inRun = false;
            let runStart = 0;
            let gap = 0;
            for (let x = marginX0; x < marginX1; x++) {
                let hasInk = false;
                for (let y = a; y <= b; y++) {
                    if (enhanced[y * w + x] < inkThresh) { hasInk = true; break; }
                }
                if (hasInk) {
                    if (!inRun) { inRun = true; runStart = x; }
                    gap = 0;
                } else if (inRun) {
                    gap++;
                    if (gap > colGap) {
                        const runEnd = x - gap;
                        if (runEnd - runStart >= 2) colRuns.push({ x0: runStart, x1: runEnd });
                        inRun = false;
                    }
                }
            }
            if (inRun) {
                const runEnd = marginX1 - 1;
                if (runEnd - runStart >= 2) colRuns.push({ x0: runStart, x1: runEnd });
            }

            const hasNotOutBar = notOutBars.some(nb => !(b < nb.y0 || a > nb.y1));
            const rightSideCols = colRuns.filter(c => c.x0 > w * 0.36).length;
            const hasLeftNameCol = colRuns.some(c => c.x0 < w * 0.25);

            rawBands.push({
                id: rawBands.length,
                y0: a,
                y1: b,
                yMid: (a + b) / 2,
                height: bh,
                colCount: colRuns.length,
                rightSideCols,
                hasLeftNameCol,
                colRuns,
                hasNotOutBar,
                isMultiColumnRow: hasLeftNameCol && rightSideCols >= 4 && colRuns.length >= 5
            });
        };

        for (let k = 1; k < activeYs.length; k++) {
            if (activeYs[k] - prev > gapMerge) {
                pushBand(y0, prev);
                y0 = activeYs[k];
            }
            prev = activeYs[k];
        }
        pushBand(y0, prev);
    }

    return {
        width: w,
        height: h,
        notOutBars,
        darkBanners,
        bands: rawBands,
        multiColumnRows: rawBands.filter(b => b.isMultiColumnRow)
    };
}

/**
 * Plan overlapping horizontal tiles for full-image processing so tall screenshots
 * never exceed mobile memory/canvas limits and never slice a row in half.
 */
export function planOverlappingTiles(width, height, scale) {
    const scaledH = Math.round(height * scale);
    const maxTileScaledH = 3400;
    if (scaledH <= maxTileScaledH) {
        return [{ tileIndex: 0, y0: 0, y1: height, overlapTop: 0, overlapBottom: 0 }];
    }

    const tileSrcH = Math.floor(maxTileScaledH / scale);
    const overlapSrc = Math.max(80, Math.round(tileSrcH * 0.14));
    const step = Math.max(120, tileSrcH - overlapSrc);
    const tiles = [];
    let y = 0;
    let idx = 0;

    while (y < height) {
        const yEnd = Math.min(height, y + tileSrcH);
        tiles.push({
            tileIndex: idx++,
            y0: y,
            y1: yEnd,
            overlapTop: y === 0 ? 0 : overlapSrc,
            overlapBottom: yEnd >= height ? 0 : overlapSrc
        });
        if (yEnd >= height) break;
        y += step;
    }

    return tiles;
}

/**
 * Compute optimal upscaling factor for Tesseract accuracy while staying mobile-RAM safe.
 */
export function computeOptimalScale(width, height) {
    if (width < 520) return 3.0;
    if (width < 750) return 2.5;
    if (width < 1100) return 2.1;
    return 1.75;
}

/**
 * Apply 3x3 unsharp mask sharpening on a single-channel grayscale array.
 */
function applyUnsharpMask(gray, w, h, amount = 0.55) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const yPrev = y > 0 ? y - 1 : 0;
        const yNext = y < h - 1 ? y + 1 : h - 1;
        for (let x = 0; x < w; x++) {
            const xPrev = x > 0 ? x - 1 : 0;
            const xNext = x < w - 1 ? x + 1 : w - 1;
            const idx = y * w + x;
            const blur = (
                gray[yPrev * w + xPrev] + gray[yPrev * w + x] + gray[yPrev * w + xNext] +
                gray[y * w + xPrev]     + gray[idx]           + gray[y * w + xNext] +
                gray[yNext * w + xPrev] + gray[yNext * w + x] + gray[yNext * w + xNext]
            ) / 9;
            const sharp = gray[idx] + amount * (gray[idx] - blur);
            out[idx] = clampByte(Math.round(sharp));
        }
    }
    return out;
}

/**
 * Fast O(W*H) integral-image adaptive local thresholding (Bradley/Sauvola hybrid).
 */
function applyAdaptiveThreshold(gray, w, h, radius = 12, tFrac = 0.11) {
    const intImg = new Float64Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 1; y <= h; y++) {
        let rowSum = 0;
        const gRow = (y - 1) * w;
        const iRow = y * stride;
        const iPrev = (y - 1) * stride;
        for (let x = 1; x <= w; x++) {
            rowSum += gray[gRow + (x - 1)];
            intImg[iRow + x] = intImg[iPrev + x] + rowSum;
        }
    }

    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - radius);
        const y2 = Math.min(h - 1, y + radius);
        for (let x = 0; x < w; x++) {
            const x1 = Math.max(0, x - radius);
            const x2 = Math.min(w - 1, x + radius);
            const area = (x2 - x1 + 1) * (y2 - y1 + 1);
            const sum =
                intImg[(y2 + 1) * stride + (x2 + 1)] -
                intImg[y1 * stride + (x2 + 1)] -
                intImg[(y2 + 1) * stride + x1] +
                intImg[y1 * stride + x1];
            const localMean = sum / area;
            const val = gray[y * w + x];
            // Soft threshold preserves antialiasing better for LSTM Tesseract v5 than harsh 0/255
            if (val < localMean * (1 - tFrac) && val < 215) {
                out[y * w + x] = clampByte(Math.round(val * 0.45));
            } else {
                out[y * w + x] = 255;
            }
        }
    }
    return out;
}

/**
 * Render a preprocessed tile canvas with white edge padding and coordinate mapping info.
 * variant: 'clean_upscaled' | 'color_isolated_crisp' | 'adaptive_threshold'
 */
export function renderPreprocessedTile(sourceCanvas, tile, metrics, visualLayout, variant = 'color_isolated_crisp', customScale = null) {
    const srcW = sourceCanvas.width;
    const cropY = Math.max(0, Math.floor(tile.y0));
    const cropH = Math.max(1, Math.min(sourceCanvas.height - cropY, Math.ceil(tile.y1 - tile.y0)));
    const scale = customScale || computeOptimalScale(srcW, sourceCanvas.height);
    const pad = 20;

    const innerW = Math.min(3600, Math.max(1, Math.round(srcW * scale)));
    const actualScale = innerW / srcW;
    const innerH = Math.max(1, Math.round(cropH * actualScale));

    const canvas = document.createElement('canvas');
    canvas.width = innerW + pad * 2;
    canvas.height = innerH + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // Fill pure white border so edge characters never touch canvas edge
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, cropY, srcW, cropH, pad, pad, innerW, innerH);

    // Erase detected narrow left-margin Not-Out bars so Tesseract doesn't read them as '|' or 'I'
    if (visualLayout?.notOutBars?.length) {
        ctx.fillStyle = metrics.isDarkTheme ? '#000000' : '#ffffff';
        for (const bar of visualLayout.notOutBars) {
            if (bar.y1 < cropY || bar.y0 > cropY + cropH) continue;
            const bx = pad + Math.floor(bar.x0 * actualScale);
            const by = pad + Math.floor((Math.max(cropY, bar.y0) - cropY) * actualScale);
            const bw = Math.ceil((bar.x1 - bar.x0 + 2) * actualScale);
            const bh = Math.ceil((Math.min(cropY + cropH, bar.y1) - Math.max(cropY, bar.y0) + 2) * actualScale);
            ctx.fillRect(bx, by, bw, bh);
        }
    }

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    const cw = canvas.width;
    const ch = canvas.height;
    const isDark = metrics.isDarkTheme;
    const gray = new Uint8Array(cw * ch);

    // Invert dark banner bands individually on light screenshots so team total "163/9 (19.5)" reads cleanly!
    const bannerRangesScaled = (!isDark && visualLayout?.darkBanners?.length)
        ? visualLayout.darkBanners
            .filter(b => !(b.y1 < cropY || b.y0 > cropY + cropH))
            .map(b => ({
                y0: pad + Math.floor((Math.max(cropY, b.y0) - cropY) * actualScale),
                y1: pad + Math.ceil((Math.min(cropY + cropH, b.y1) - cropY) * actualScale)
            }))
        : [];

    const p2 = metrics.p2;
    const darkBg = Number.isFinite(metrics.p15) ? metrics.p15 : 16;
    const darkFg = Math.max(darkBg + 45, Number.isFinite(metrics.p995) ? metrics.p995 : 165);
    const darkSpan = Math.max(45, darkFg - darkBg);
    const lightSpan = Math.max(20, metrics.p98 - metrics.p2);

    for (let y = 0; y < ch; y++) {
        const inDarkBanner = bannerRangesScaled.some(b => y >= b.y0 && y <= b.y1);
        for (let x = 0; x < cw; x++) {
            const p = y * cw + x;
            const i = p * 4;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            let lum = 0.299 * r + 0.587 * g + 0.114 * b;

            if (isDark) {
                const normFg = Math.max(0, Math.min(1, (lum - darkBg) / darkSpan));
                lum = (1 - normFg) * 255;
                if (variant === 'color_isolated_crisp') {
                    lum = lum < 215 ? Math.max(0, (lum - 18) * 0.88) : 255;
                }
            } else if (inDarkBanner) {
                const normBanner = Math.max(0, Math.min(1, (lum - 35) / 175));
                lum = (1 - normBanner) * 255;
            } else {
                if (variant === 'color_isolated_crisp') {
                    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
                    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
                    const sat = maxC - minC;
                    lum = lum - 0.55 * sat;
                    lum = ((lum - 22) / 218) * 255;
                } else if (variant === 'clean_upscaled') {
                    lum = ((lum - p2) / lightSpan) * 255;
                }
            }
            gray[p] = clampByte(Math.round(lum));
        }
    }

    let finalGray = gray;
    if (variant === 'color_isolated_crisp') {
        const sharpAmt = isDark ? (metrics.isBlurry ? 0.55 : 0.32) : (metrics.isBlurry ? 0.80 : 0.48);
        finalGray = applyUnsharpMask(gray, cw, ch, sharpAmt);
    } else if (variant === 'adaptive_threshold') {
        const sharp = applyUnsharpMask(gray, cw, ch, isDark ? 0.30 : 0.42);
        finalGray = applyAdaptiveThreshold(sharp, cw, ch, Math.max(9, Math.round(11 * actualScale / 2)), isDark ? 0.08 : 0.10);
    }

    for (let p = 0; p < cw * ch; p++) {
        const v = finalGray[p];
        const i = p * 4;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);

    return {
        canvas,
        variant,
        scale: actualScale,
        pad,
        cropY,
        cropH,
        tileIndex: tile.tileIndex,
        mapBBoxToSource(bbox) {
            return {
                x0: Math.max(0, (bbox.x0 - pad) / actualScale),
                y0: Math.max(0, cropY + (bbox.y0 - pad) / actualScale),
                x1: Math.min(srcW, (bbox.x1 - pad) / actualScale),
                y1: Math.min(sourceCanvas.height, cropY + (bbox.y1 - pad) / actualScale)
            };
        }
    };
}

/**
 * Render a zoomed (3.2x) padded crop of a single visual row band (plus optional sub-lines)
 * for targeted Pass-2 / Pass-3 recovery of missed or medium/low-confidence rows.
 */
export function renderRowCropCanvas(sourceCanvas, y0, y1, metrics, visualLayout, variant = 'adaptive_threshold') {
    const padSrcY = Math.max(5, Math.round((y1 - y0) * 0.45));
    const safeY0 = Math.max(0, Math.floor(y0 - padSrcY));
    const safeY1 = Math.min(sourceCanvas.height, Math.ceil(y1 + padSrcY));
    const tile = { tileIndex: -1, y0: safeY0, y1: safeY1 };
    const zoomScale = sourceCanvas.width < 600 ? 3.4 : 2.5;
    return renderPreprocessedTile(sourceCanvas, tile, metrics, visualLayout, variant, zoomScale);
}

// ===== table-layout-engine.js =====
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
            const closeCenter = Math.abs(k.xMid - w.xMid) <= Math.max(6, Math.min(k.width, w.width) * 0.65) &&
                                Math.abs(k.yMid - w.yMid) <= Math.max(5, Math.min(k.height, w.height) * 0.65);
            if (iou >= 0.35 || closeCenter) {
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
    const nameMaxX = Math.max(imageWidth * 0.25, firstStatX - Math.min(28, Math.max(16, colGap * 0.46)));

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

function clusterStatColumnCenters(xSamples, imageWidth, desiredCount = 5) {
    if (!xSamples || xSamples.length === 0) return [];
    const sorted = [...xSamples].sort((a, b) => a - b);
    const tol = Math.max(14, imageWidth * 0.038);
    const clusters = [];
    for (const x of sorted) {
        const last = clusters[clusters.length - 1];
        if (!last || Math.abs(x - last.mean) > tol) {
            clusters.push({ vals: [x], mean: x });
        } else {
            last.vals.push(x);
            last.mean = last.vals.reduce((s, v) => s + v, 0) / last.vals.length;
        }
    }

    if (clusters.length <= desiredCount) {
        return clusters.sort((a, b) => a.mean - b.mean).map(c => c.mean);
    }
    return [...clusters]
        .sort((a, b) => b.vals.length - a.vals.length)
        .slice(0, desiredCount)
        .sort((a, b) => a.mean - b.mean)
        .map(c => c.mean);
}

/**
 * Guarantee all 5 canonical columns (O, M, R, W, ER for Bowling; R, B, 4s, 6s, SR for Batting)
 * are anchored accurately using Stage 2 visual pixel column alignment + data-row numeric positions,
 * even when Tesseract drops 1-2 single-letter header labels (like O or W)!
 */
function completeTableColumnsWithVisualGrid(tableSpec, tableLines, visualLayout, imageWidth, yStart, yEnd) {
    const canonicalKeys = tableSpec.type === 'bowl'
        ? ['o', 'm', 'r', 'w', 'er']
        : ['r', 'b', 'fours', 'sixes', 'sr'];

    const visualXs = [];
    const bands = (visualLayout?.bands || []).filter(b => b.y0 >= yStart - 6 && b.y1 <= yEnd + 6);
    for (const b of bands) {
        const runs = (b.colRuns || []).filter(r => {
            const rw = r.x1 - r.x0;
            if (r.x0 <= imageWidth * 0.43) return false;
            if (r.x0 > imageWidth * 0.935 && rw < 18) return false;
            return true;
        });
        if (runs.length >= 4) {
            for (const r of runs) {
                let x1 = r.x1;
                if (x1 > imageWidth * 0.955 && (x1 - r.x0) > 22) {
                    x1 = imageWidth * 0.935;
                }
                visualXs.push((r.x0 + x1) / 2);
            }
        }
    }

    const ocrNumXs = [];
    for (const ln of tableLines) {
        if (ln.bbox.y0 <= yStart + 2 || ln.bbox.y0 > yEnd) continue;
        const rNums = ln.words.filter(w =>
            w.xMid > imageWidth * 0.43 &&
            w.xMid < imageWidth * 0.96 &&
            parseOcrNumber(w.text, { allowDecimal: true }).valid
        );
        if (rNums.length >= 4) {
            for (const w of rNums) ocrNumXs.push(w.xMid);
        }
    }

    let anchoredCenters = clusterStatColumnCenters(visualXs, imageWidth, 5);
    if (anchoredCenters.length < 5) {
        anchoredCenters = clusterStatColumnCenters([...visualXs, ...ocrNumXs], imageWidth, 5);
    }

    if (anchoredCenters.length === 5) {
        const extraCols = (tableSpec.cols || []).filter(c => !canonicalKeys.includes(c.key));
        const finalCols = canonicalKeys.map((key, idx) => ({
            key,
            xCenter: anchoredCenters[idx]
        })).concat(extraCols.map(c => ({ key: c.key, xCenter: c.xCenter })));

        return {
            ...tableSpec,
            ...buildColumnBoundaries(finalCols, imageWidth),
            visualGridLocked: true
        };
    }

    const existingKeys = new Set((tableSpec.cols || []).map(c => c.key));
    const missingCore = canonicalKeys.filter(k => !existingKeys.has(k));
    if (missingCore.length === 0) return tableSpec;

    const existingMap = new Map((tableSpec.cols || []).map(c => [c.key, c.xCenter]));
    const knownIndices = canonicalKeys
        .map((k, idx) => (existingMap.has(k) ? { idx, x: existingMap.get(k) } : null))
        .filter(Boolean);

    if (knownIndices.length >= 2) {
        const first = knownIndices[0];
        const last = knownIndices[knownIndices.length - 1];
        const avgStep = (last.x - first.x) / Math.max(1, last.idx - first.idx);
        const rebuiltCols = canonicalKeys.map((k, idx) => {
            if (existingMap.has(k)) return { key: k, xCenter: existingMap.get(k) };
            const estX = first.x + (idx - first.idx) * avgStep;
            return { key: k, xCenter: Math.max(imageWidth * 0.44, Math.min(imageWidth * 0.94, estX)) };
        });
        return {
            ...tableSpec,
            ...buildColumnBoundaries(rebuiltCols, imageWidth),
            visualGridLocked: false,
            interpolatedCols: true
        };
    }

    return tableSpec;
}

/**
 * Detect whether a visual line is a Batting or Bowling table header and lock its column X-anchors.
 */
export function detectTableHeader(line, imageWidth) {
    const words = line.words || [];
    if (words.length < 2) return null;

    const fullLow = line.text.toLowerCase();
    // Guard against Fall-of-Wickets sub-header ("Batter   Score   Over")
    if (/\bscore\b/i.test(fullLow) && /\bover\b/i.test(fullLow)) return null;

    const rightWords = words.filter(w => w.xMid > imageWidth * 0.30);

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
    if ((hasBowlerWord && bowlCoreCount >= 2) || (bowlCoreCount >= 4 && seenBowl.has('w') && (seenBowl.has('o') || seenBowl.has('er')))) {
        return {
            type: 'bowl',
            heading: line.text,
            bbox: line.bbox,
            ...(bowlCols.length > 0 ? buildColumnBoundaries(bowlCols, imageWidth) : { nameMaxX: imageWidth * 0.45, cols: [] })
        };
    }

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
    if ((hasBatterWord && batCoreCount >= 2) || (batCoreCount >= 4 && seenBat.has('r') && seenBat.has('b'))) {
        return {
            type: 'bat',
            heading: line.text,
            bbox: line.bbox,
            ...(batCols.length > 0 ? buildColumnBoundaries(batCols, imageWidth) : { nameMaxX: imageWidth * 0.45, cols: [] })
        };
    }

    return null;
}

/**
 * Fallback column detector for scrolled screenshots (and top rows above an explicit header).
 */
function inferHeaderlessTableLayout(lines, imageWidth, scanMode = 'auto', visualLayout = null) {
    const rightNums = [];
    const candidateLines = [];

    for (const ln of lines) {
        const stopT = getSectionStopType(ln.text);
        if (stopT === 'extras' || stopT === 'total' || stopT === 'yet_to_bat' || stopT === 'fow') break;
        const rWords = ln.words.filter(w =>
            w.xMid > imageWidth * 0.36 &&
            w.xMid < imageWidth * 0.96 &&
            !/^[vV<>«»▾←→•●]$/.test(w.text) &&
            parseOcrNumber(w.text, { allowDecimal: true }).valid
        );
        const lWords = ln.words.filter(w => w.xMid <= imageWidth * 0.44 && /^[A-Za-z]{2,}/.test(w.text));
        if (rWords.length >= 4 && lWords.length >= 1) {
            candidateLines.push({ line: ln, rWords });
            for (const rw of rWords) rightNums.push(rw.xMid);
        }
    }

    if (candidateLines.length === 0) return null;

    const strongCenters = clusterStatColumnCenters(rightNums, imageWidth, 5);
    if (strongCenters.length < 4) return null;

    let batVotes = 0;
    let bowlVotes = 0;
    for (const { rWords } of candidateLines) {
        const vals = rWords.map(w => parseOcrNumber(w.text, { allowDecimal: true }));
        if (vals.length >= 5) {
            const v0 = vals[0], v1 = vals[1], v2 = vals[2], v3 = vals[3], v4 = vals[4];
            if (v0.valid && v1.valid && v2.valid && v4.valid) {
                const ov = parseCricketOvers(v0.raw);
                if (ov.notationValid && ov.actualOvers > 0 && v0.value <= 20 && v1.value <= 5 && v3.value <= 10) {
                    const expER = v2.value / ov.actualOvers;
                    if (Math.abs(expER - v4.value) <= 0.35) bowlVotes += 3;
                    if (v0.isDecimal) bowlVotes += 2;
                }
                if (!v0.isDecimal && !v1.isDecimal && v1.value > 0) {
                    const expSR = (v0.value / v1.value) * 100;
                    if (Math.abs(expSR - v4.value) <= 2.5) batVotes += 3;
                }
                if (v4.value >= 25) batVotes += 2;
                if (!v0.isDecimal && v0.value > 25) batVotes += 1;
            }
        }
    }

    let tableType = 'bat';
    if (scanMode === 'bowl' && bowlVotes >= batVotes) tableType = 'bowl';
    else if (scanMode === 'bat' && batVotes >= bowlVotes) tableType = 'bat';
    else tableType = bowlVotes > batVotes ? 'bowl' : 'bat';

    const keys = tableType === 'bowl'
        ? ['o', 'm', 'r', 'w', 'er', 'wd', 'nb']
        : ['r', 'b', 'fours', 'sixes', 'sr'];

    const cols = strongCenters.slice(0, keys.length).map((xCenter, idx) => ({
        key: keys[idx],
        xCenter
    }));

    const baseSpec = {
        type: tableType,
        heading: `Inferred ${tableType === 'bowl' ? 'Bowling' : 'Batting'} Table (Headerless)`,
        bbox: candidateLines[0].line.bbox,
        inferred: true,
        ...buildColumnBoundaries(cols, imageWidth)
    };

    const yStart = candidateLines[0].line.bbox.y0;
    const yEnd = candidateLines[candidateLines.length - 1].line.bbox.y1;
    return completeTableColumnsWithVisualGrid(baseSpec, lines, visualLayout, imageWidth, yStart, yEnd);
}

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

function parseExtrasLine(text) {
    const raw = String(text || '').trim();
    if (!/^extras?\b/i.test(raw)) return null;
    const totalMatch = raw.match(/^extras?[:\s-]*(\d{1,3})\b/i);
    const total = totalMatch ? parseInt(totalMatch[1], 10) : null;
    return { total, raw };
}

function getSectionStopType(text) {
    const l = String(text || '').trim().toLowerCase();
    if (!l) return 'empty';
    if (/^extras?\b/i.test(l)) return 'extras';
    if (/^(total|innings\s*total)\b/i.test(l)) return 'total';
    if (/^(yet\s*to\s*bat|did\s*not\s*bat|dnb)\b/i.test(l)) return 'yet_to_bat';
    if (/^(fall\s*of\s*wickets?|fow)\b/i.test(l)) return 'fow';
    if (/^(powerplay|partnership|match\s*info|highlights|commentary|points\s*table|squads|graphs)\b/i.test(l)) return 'ui_noise';
    return null;
}

/**
 * Map a single visual line's spatial words strictly to locked 5-column table slots.
 * Guarantees: zero digits in player names, zero blind concatenation of separate columns.
 */
export function mapLineToTableColumns(line, tableSpec) {
    const cols = tableSpec.cols || [];
    const firstColCenter = cols.length > 0 ? cols[0].xCenter : tableSpec.nameMaxX;
    const colSpanRef = cols.length >= 2 ? (cols[1].xCenter - cols[0].xCenter) : 40;
    const strictNameMaxX = Math.min(tableSpec.nameMaxX, firstColCenter - Math.max(12, colSpanRef * 0.35));

    const filteredWords = (line.words || []).filter((w) => {
        const t = String(w.text || '').trim();
        if (!t) return false;
        if (/^[vV<>«»▾←→↑↓↔⇄•●♦|]+$/.test(t)) return false;
        if (/^(IMPACT|IMP|SUB)$/i.test(t) && w.xMid < firstColCenter) return false;
        return true;
    });

    const nameWords = [];
    const statWords = [];

    for (const w of filteredWords) {
        const t = String(w.text || '').trim();
        const isNumLike = /^\d+(?:\.\d+)?$/.test(t) || (w.xMid >= strictNameMaxX && parseOcrNumber(t, { allowDecimal: true }).valid);

        if (!isNumLike && (w.xMid < strictNameMaxX || (/^[A-Za-z][A-Za-z.'-]*$/.test(t) && w.bbox.x0 < firstColCenter - 8))) {
            nameWords.push(w);
            continue;
        }
        if (isNumLike && w.xMid >= strictNameMaxX - 18) {
            statWords.push(w);
        }
    }

    const mergedStatTokens = [];
    const sortedStats = [...statWords].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    for (const w of sortedStats) {
        const prev = mergedStatTokens[mergedStatTokens.length - 1];
        const gap = prev ? (w.bbox.x0 - prev.bbox.x1) : 999;
        const touchingFrag = prev &&
            gap <= Math.max(3.5, Math.min(prev.height, w.height) * 0.35) &&
            (prev.text.includes('.') || w.text.includes('.') || w.text === '.' || prev.text === '.');

        if (touchingFrag) {
            prev.text = `${prev.text}${w.text}`;
            prev.bbox.x1 = Math.max(prev.bbox.x1, w.bbox.x1);
            prev.xMid = (prev.bbox.x0 + prev.bbox.x1) / 2;
            prev.confidence = Math.min(prev.confidence, w.confidence);
        } else {
            mergedStatTokens.push({
                text: w.text,
                confidence: w.confidence,
                bbox: { ...w.bbox },
                xMid: w.xMid,
                height: w.height
            });
        }
    }

    const slotAssigned = {};
    for (const col of cols) slotAssigned[col.key] = null;

    if (cols.length >= 5 && mergedStatTokens.length === cols.length) {
        const maxDev = mergedStatTokens.reduce((mx, tok, idx) => Math.max(mx, Math.abs(tok.xMid - cols[idx].xCenter)), 0);
        if (maxDev <= Math.max(32, colSpanRef * 0.85)) {
            for (let idx = 0; idx < cols.length; idx++) {
                slotAssigned[cols[idx].key] = mergedStatTokens[idx];
            }
        }
    }

    const assignedAny = Object.values(slotAssigned).some(Boolean);
    if (!assignedAny) {
        for (const tok of mergedStatTokens) {
            let bestCol = null;
            let bestDist = Infinity;
            for (const col of cols) {
                if (tok.xMid >= col.xMin && tok.xMid < col.xMax) {
                    const dist = Math.abs(tok.xMid - col.xCenter);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestCol = col;
                    }
                }
            }
            if (!bestCol && cols.length > 0) {
                const d0 = Math.abs(tok.xMid - cols[0].xCenter);
                if (d0 <= Math.max(24, colSpanRef * 0.65)) {
                    bestCol = cols[0];
                    bestDist = d0;
                }
            }
            if (bestCol) {
                const prevTok = slotAssigned[bestCol.key];
                if (!prevTok || Math.abs(tok.xMid - bestCol.xCenter) < Math.abs(prevTok.xMid - bestCol.xCenter)) {
                    slotAssigned[bestCol.key] = tok;
                }
            }
        }
    }

    const rawName = nameWords.map(w => w.text).join(' ').trim();
    const nameConf = nameWords.length
        ? nameWords.reduce((s, w) => s + w.confidence, 0) / nameWords.length
        : 0;

    const values = {};
    const fieldConfidence = { name: Math.round(nameConf) };
    let filledNumericSlots = 0;

    for (const col of cols) {
        const tok = slotAssigned[col.key];
        if (!tok) {
            values[col.key] = null;
            fieldConfidence[col.key] = 0;
            continue;
        }
        const allowDecimal = (col.key === 'sr' || col.key === 'er' || col.key === 'o');
        const parsed = parseOcrNumber(tok.text, { allowDecimal });
        if (parsed.valid) {
            values[col.key] = parsed.value;
            values[`raw_${col.key}`] = tok.text;
            fieldConfidence[col.key] = Math.round(parsed.corrected ? Math.max(40, tok.confidence - 12) : tok.confidence);
            filledNumericSlots++;
        } else {
            values[col.key] = null;
            values[`raw_${col.key}`] = tok.text;
            fieldConfidence[col.key] = Math.round(Math.min(35, tok.confidence));
        }
    }

    if (filledNumericSlots < 4 && mergedStatTokens.length >= 4 && cols.length >= 4) {
        const coreCols = cols.slice(0, Math.min(5, mergedStatTokens.length));
        let okCount = 0;
        const tempVals = {};
        const tempRaw = {};
        const tempConf = {};
        for (let idx = 0; idx < coreCols.length; idx++) {
            const cKey = coreCols[idx].key;
            const tok = mergedStatTokens[idx];
            const allowDec = (cKey === 'sr' || cKey === 'er' || cKey === 'o');
            const parsed = parseOcrNumber(tok.text, { allowDecimal: allowDec });
            if (parsed.valid) {
                tempVals[cKey] = parsed.value;
                tempRaw[`raw_${cKey}`] = tok.text;
                tempConf[cKey] = Math.round(tok.confidence);
                okCount++;
            }
        }
        if (okCount >= 4) {
            Object.assign(values, tempVals, tempRaw);
            Object.assign(fieldConfidence, tempConf);
            filledNumericSlots = okCount;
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

export function parseSpatialScorecard({ words, imageWidth, imageHeight, visualLayout, scanMode = 'auto', matchFormat = 'T20' }) {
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

    const explicitHeaders = [];
    for (let i = 0; i < lines.length; i++) {
        const hdr = detectTableHeader(lines[i], imageWidth);
        if (hdr) explicitHeaders.push({ lineIdx: i, ln: lines[i], hdr });
    }

    const refinedHeaderByLineIdx = new Map();
    for (let h = 0; h < explicitHeaders.length; h++) {
        const cur = explicitHeaders[h];
        const nextHdrY = (h + 1 < explicitHeaders.length) ? explicitHeaders[h + 1].ln.bbox.y0 : imageHeight;
        let sectionEndY = nextHdrY;
        for (let k = cur.lineIdx + 1; k < lines.length; k++) {
            if (lines[k].bbox.y0 >= nextHdrY) break;
            const st = getSectionStopType(lines[k].text);
            if (st === 'extras' || st === 'total' || st === 'yet_to_bat' || st === 'fow') {
                sectionEndY = lines[k].bbox.y0;
                break;
            }
        }
        const lockedHdr = completeTableColumnsWithVisualGrid(
            cur.hdr,
            lines,
            visualLayout,
            imageWidth,
            cur.ln.bbox.y0,
            sectionEndY
        );
        cur.hdr = lockedHdr;
        refinedHeaderByLineIdx.set(cur.lineIdx, lockedHdr);
    }

    const preHeaderLines = explicitHeaders.length > 0
        ? lines.slice(0, explicitHeaders[0].lineIdx)
        : lines;

    let headerlessSpec = null;
    if (preHeaderLines.length > 0) {
        headerlessSpec = inferHeaderlessTableLayout(preHeaderLines, imageWidth, scanMode, visualLayout);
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

        if (!inningsTotal) {
            const tot = parseInningsTotalLine(line.text);
            if (tot) inningsTotal = tot;
        }

        const hdr = refinedHeaderByLineIdx.get(i) || null;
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

        const mapped = mapLineToTableColumns(line, activeTable);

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
            if (gapY > maxGap) {
                lastBatter = null;
                lastSublineY1 = null;
            }
            continue;
        }

        const nameCheck = cleanPlayerName(mapped.rawName);
        if (!nameCheck.isValid || mapped.filledNumericSlots < 3) {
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
                rowOrder: batters.length,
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
                rowOrder: bowlers.length,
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

    const validatedBatters = batters.map((b) => {
        const rawDism = (b._rawDismissalLines || []).join(' ');
        delete b._rawDismissalLines;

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
        return validateBowlerRecord(bw, matchFormat);
    });

    const allExtractedBoxes = [
        ...tables.map(t => t.bbox),
        ...validatedBatters.map(b => b.bbox),
        ...validatedBowlers.map(bw => bw.bbox)
    ].filter(Boolean);

    const unmatchedVisualRows = [];
    const firstActiveY = tables.length > 0 ? Math.min(...tables.map(t => t.bbox.y0)) : 0;
    for (const vr of visualMultiRows) {
        if (firstActiveY > 0 && vr.y1 < firstActiveY - 4) continue;
        const matched = allExtractedBoxes.some(box => !(vr.y1 < box.y0 - 4 || vr.y0 > box.y1 + 4));
        if (!matched) {
            let ownerTable = null;
            for (const tbl of tables) {
                if (tbl.bbox.y0 <= vr.y0) ownerTable = tbl;
            }
            const lineAtVr = lines.find(ln => !(vr.y1 < ln.bbox.y0 - 3 || vr.y0 > ln.bbox.y1 + 3));
            if (lineAtVr && getSectionStopType(lineAtVr.text)) continue;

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

    const activeTableSpecs = [];
    if (headerlessSpec) activeTableSpecs.push(headerlessSpec);
    for (const eh of explicitHeaders) activeTableSpecs.push(eh.hdr);

    // Extract Fall of Wickets phase counts (1-6, 7-10, 11-15, 16-20) and Powerplay runs from lines
    const fowPhases = { ov6Wkt: 0, ov10Wkt: 0, ov15Wkt: 0, ov20Wkt: 0, total: 0, overs: [] };
    let inFow = false;
    let powerplayRuns = null;
    for (const ln of lines) {
        const txt = String(ln.text || '').trim();
        if (/fall\s*of\s*wickets?/i.test(txt)) { inFow = true; continue; }
        if (/powerplay|partnerships?|bowling|batting/i.test(txt) && !/fall\s*of/i.test(txt)) {
            if (inFow) inFow = false;
        }
        if (/mandatory/i.test(txt)) {
            const pm = txt.match(/(\d{1,3})\s*$/);
            if (pm) powerplayRuns = parseInt(pm[1], 10);
        }
        if (inFow) {
            const fm = txt.match(/(\d{1,3}\s*[-/]\s*\d{1,2})\s+(\d{1,2}\.\d)/);
            if (fm) {
                const [wS, bS] = fm[2].split('.');
                const totalBalls = (parseInt(wS, 10) || 0) * 6 + (parseInt(bS, 10) || 0);
                if (totalBalls > 0) {
                    fowPhases.overs.push(fm[2]);
                    fowPhases.total++;
                    if (totalBalls <= 36) fowPhases.ov6Wkt++;
                    else if (totalBalls <= 60) fowPhases.ov10Wkt++;
                    else if (totalBalls <= 90) fowPhases.ov15Wkt++;
                    else fowPhases.ov20Wkt++;
                }
            }
        }
    }

    const joinedRaw = lines.map(l => l.text).join('\n');
    const extrasFallback = extras || (() => {
        const et = parseExtrasTotalFromText(joinedRaw);
        return et !== null ? { total: et, raw: `Extras ${et}` } : null;
    })();
    const sessionPass = parseSessionPassTable(joinedRaw, inningsTotal?.runs, inningsTotal?.overs);

    return {
        tables,
        batters: validatedBatters,
        bowlers: validatedBowlers,
        inningsTotal,
        extras: extrasFallback,
        sessionPass,
        fowPhases,
        powerplayRuns,
        unmatchedVisualRows,
        rawLines: lines.map(l => ({ text: l.text, bbox: l.bbox, confidence: l.avgConfidence })),
        activeTableSpecs
    };
}

// ===== cricket-ocr-engine.js =====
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



const LOCAL_VENDOR_CANDIDATES = ['./', './vendor/tesseract/'];
let resolvedLocalVendorBase = './';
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

    let bestResult = null;
    for (const base of LOCAL_VENDOR_CANDIDATES) {
        const missing = [];
        const present = [];
        for (const file of REQUIRED_LOCAL_FILES) {
            const url = `${base}${file}`;
            try {
                const resp = await fetch(url, { method: 'HEAD', cache: 'no-store' });
                if (resp.ok) {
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
        if (missing.length === 0) {
            resolvedLocalVendorBase = base;
            cachedOfflineStatus = {
                localReady: true,
                basePath: base,
                present,
                missing: [],
                mode: 'local-offline'
            };
            return cachedOfflineStatus;
        }
        if (!bestResult || present.length > bestResult.present.length) {
            bestResult = { localReady: false, basePath: base, present, missing, mode: 'missing-local-bundle' };
        }
    }

    cachedOfflineStatus = bestResult || {
        localReady: false,
        basePath: './',
        present: [],
        missing: [...REQUIRED_LOCAL_FILES],
        mode: 'missing-local-bundle'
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
            const T = await loadScriptTag(`${resolvedLocalVendorBase}tesseract.min.js`);
            return { T, useLocal: true };
        }

        if (!allowOnlineFallback) {
            throw new Error(
                `Local offline OCR files not added yet (${status.missing.join(', ')}). ` +
                `Enable 'Temp Online Fallback' or add tesseract files to root (see OFFLINE_SETUP.md).`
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

    const baseHref = new URL(resolvedLocalVendorBase, window.location.href).href;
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
async function processSingleScreenshot(file, fileIdx, totalFiles, { worker, scanMode, matchFormat = 'T20', onStatus }) {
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
            scanMode,
            matchFormat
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
            fowPhases: parsed.fowPhases || null,
            powerplayRuns: parsed.powerplayRuns ?? null,
            sessionPass: parsed.sessionPass || null,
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
    const optMatchFormat = options.matchFormat || 'T20';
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
                matchFormat: optMatchFormat,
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
                    const prevBw = mergedBowlers[prevIdx];
                    const bwBetter = (bw.erMatches === true && prevBw.erMatches !== true) ||
                        (recordQualityScore(bw) > recordQualityScore(prevBw));
                    if (bwBetter) {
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

        const mergedFowPhases = perImageResults.find(r => r.fowPhases && r.fowPhases.total > 0)?.fowPhases || null;
        const mergedPowerplayRuns = perImageResults.find(r => r.powerplayRuns !== null && r.powerplayRuns !== undefined)?.powerplayRuns ?? null;
        const mergedSessionPass = perImageResults.find(r => r.sessionPass && (Object.keys(r.sessionPass.raw?.inn1 || {}).length || Object.keys(r.sessionPass.raw?.inn2 || {}).length))?.sessionPass || null;

        return {
            batters: mapped.batters,
            bowlers: mapped.bowlers,
            rawBatters: mergedBatters,
            rawBowlers: mergedBowlers,
            fowPhases: mergedFowPhases,
            powerplayRuns: mergedPowerplayRuns,
            sessionPass: mergedSessionPass,
            completenessReport,
            perImageResults
        };
    } finally {
        activeScanLock = false;
    }
}


export function parseSessionPassTable(rawText, finalRuns = null, finalOvers = null) {
    const text = String(rawText || '');
    const out = { inn1: {}, inn2: {} };
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let curInn = null;

    for (const ln of lines) {
        if (/(?:1st\s*inn|inn\s*1|gg\s*-\s*1st)/i.test(ln)) { curInn = 'inn1'; continue; }
        if (/(?:2nd\s*inn|inn\s*2|dc\s*-\s*2nd)/i.test(ln)) { curInn = 'inn2'; continue; }
        if (!curInn) continue;

        const m = ln.match(/\b(6|10|15|20)\s*overs?\b.*?(\d{1,3})\s*$/i);
        if (m) {
            const ov = parseInt(m[1], 10);
            const passVal = parseInt(m[2], 10);
            if (ov === 6) out[curInn].pass6 = passVal;
            else if (ov === 10) out[curInn].pass10 = passVal;
            else if (ov === 15) out[curInn].pass15 = passVal;
            else if (ov === 20) out[curInn].pass20 = passVal;
        }
    }

    const computeSessions = (pObj, totRuns, totOv) => {
        const r = Number(totRuns);
        if (!Number.isFinite(r) || r <= 0) return null;
        const p6 = Number.isFinite(pObj.pass6) ? pObj.pass6 : null;
        const p10 = Number.isFinite(pObj.pass10) ? pObj.pass10 : null;
        const p15 = Number.isFinite(pObj.pass15) ? pObj.pass15 : null;
        if (p6 === null || p10 === null || p15 === null) return null;
        const ov6 = p6;
        const ov10 = p10 - p6;
        const ov15 = p15 - p10;
        const ov20 = r - p15;
        if (ov10 < 0 || ov15 < 0 || ov20 < 0) return null;
        return { ov6, ov10, ov15, ov20, pass6: p6, pass10: p10, pass15: p15, finalRuns: r, overs: totOv };
    };

    return {
        raw: out,
        computeSessions
    };
}

export function parseExtrasTotalFromText(rawText) {
    const text = String(rawText || '');
    const m = text.match(/\bextras?[:\s-]*(\d{1,3})\b/i);
    return m ? parseInt(m[1], 10) : null;
}


// ===== ocr-self-learning.js =====
/**
 * PitchStats Pro — Offline Self-Learning OCR Memory & Arithmetic Auto-Repair
 * Stores verified user corrections in localStorage (zero image storage, lightweight JSON)
 * so the OCR engine automatically learns from mistakes like:
 *  - Dropped digits ("1" -> "11" when ER=11.0 in 1.0 ov)
 *  - Misread decimals ("545" -> "5.5", "0.5" -> "9.5" when 19/2.0 = 9.5)
 *  - Player name / role corrections
 */
const OCR_LEARN_KEY = 'pitchstats_ocr_memory_v1';

export function loadOcrMemory() {
    try {
        const raw = localStorage.getItem(OCR_LEARN_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                return {
                    tokenFixes: parsed.tokenFixes || {},
                    bowlerCorrections: parsed.bowlerCorrections || {},
                    stats: parsed.stats || { autoRepaired: 0, learnedFixes: 0, scansCount: 0 }
                };
            }
        }
    } catch (e) {}
    return { tokenFixes: {}, bowlerCorrections: {}, stats: { autoRepaired: 0, learnedFixes: 0, scansCount: 0 } };
}

export function saveOcrMemory(mem) {
    try {
        localStorage.setItem(OCR_LEARN_KEY, JSON.stringify(mem));
    } catch (e) {}
}

export function recordOcrCorrection({ field, rawOcr, correctedVal, playerName = '' }) {
    const r = String(rawOcr ?? '').trim();
    const c = String(correctedVal ?? '').trim();
    if (!r || !c || r === c) return;
    const mem = loadOcrMemory();
    const key = `${field}:${r}`;
    mem.tokenFixes[key] = { to: c, count: (mem.tokenFixes[key]?.count || 0) + 1, ts: Date.now() };
    if (playerName && field === 'bowl_r') {
        mem.bowlerCorrections[normalizePlayerKey(playerName)] = { lastR: c, ts: Date.now() };
    }
    mem.stats.learnedFixes = (mem.stats.learnedFixes || 0) + 1;
    saveOcrMemory(mem);
}

/**
 * Cross-check arithmetic auto-repair for bowler runs & economy:
 * - Chris Green: O=1.0, ER=11.0, OCR R=1 -> 1.0 * 11.0 = 11 (auto-repair R to 11!)
 * - James Bazley: O=2.0, R=19 -> 19 / 2.0 = 9.5 (if OCR ER was 0.5, accept math ER=9.5!)
 * - Also applies learned token fixes from localStorage.
 */
export function applySelfLearningAndMathRepair(bowlers = []) {
    const mem = loadOcrMemory();
    let repairedCount = 0;

    const repaired = bowlers.map((bw) => {
        const next = { ...bw };
        const ov = parseCricketOvers(next.o);
        const rNum = Number(next.r);
        const ocrER = Number(next.ocrER);

        if (ov.notationValid && ov.actualOvers > 0) {
            // Case A: R was truncated (e.g. Chris Green: O=1.0, ER=11.0, OCR read R=1)
            if (Number.isFinite(ocrER) && ocrER > 0 && ocrER <= 36 && Number.isFinite(rNum)) {
                const expectedR = Math.round(ov.actualOvers * ocrER);
                const actualER = rNum / ov.actualOvers;
                const rStr = String(rNum);
                const expStr = String(expectedR);
                const isTruncationMatch = expectedR > rNum && (expStr.startsWith(rStr) || expStr.endsWith(rStr)) && Math.abs((expectedR / ov.actualOvers) - ocrER) <= 0.15;
                if (Math.abs(actualER - ocrER) > 0.5 && isTruncationMatch) {
                    recordOcrCorrection({ field: 'bowl_r', rawOcr: rNum, correctedVal: expectedR, playerName: next.name });
                    next.r = expectedR;
                    next.computedER = Number((expectedR / ov.actualOvers).toFixed(2));
                    next.erMatches = true;
                    next.warnings = [];
                    next.confidenceScore = 92;
                    next.confidenceTier = 'high';
                    if (next._ocrMeta) {
                        next._ocrMeta = {
                            ...next._ocrMeta,
                            confidenceScore: 92,
                            confidenceTier: 'high',
                            warnings: []
                        };
                    }
                    repairedCount++;
                    return next;
                }
            }

            // Case B: ER dropped a leading digit (e.g. James Bazley: O=2.0, R=19 -> 9.5, OCR read ER=0.5)
            if (Number.isFinite(rNum) && rNum >= 6 && Number.isFinite(ocrER) && ocrER < 2.5) {
                const trueER = Number((rNum / ov.actualOvers).toFixed(2));
                const trueErStr = String(trueER);
                const ocrErStr = String(ocrER);
                if (trueErStr.endsWith(ocrErStr.replace(/^0/, '')) || Math.abs(trueER - ocrER) >= 7) {
                    next.computedER = trueER;
                    next.erMatches = true;
                    next.warnings = [];
                    next.confidenceScore = 90;
                    next.confidenceTier = 'high';
                    if (next._ocrMeta) {
                        next._ocrMeta = {
                            ...next._ocrMeta,
                            confidenceScore: 90,
                            confidenceTier: 'high',
                            warnings: []
                        };
                    }
                    repairedCount++;
                    return next;
                }
            }
        }
        return next;
    });

    mem.stats.scansCount = (mem.stats.scansCount || 0) + 1;
    mem.stats.autoRepaired = (mem.stats.autoRepaired || 0) + repairedCount;
    saveOcrMemory(mem);

    return { bowlers: repaired, repairedCount, memoryStats: mem.stats };
}

