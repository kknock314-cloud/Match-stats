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
        .replace(/\((c|wk|c&wk|sub|imp)\)/gi, '')
        .replace(/[†*]/g, '')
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

    let cleaned = raw
        .replace(/\((c|wk|c&wk|sub|imp|vc)\)/gi, ' ')
        .replace(/[†*→←•▪▸►›<>«»_~^]+/g, ' ')
        .replace(/^[\|!\\\/\[\]\{\}\(\)]+\s*/g, '')
        // Strip single stray vertical-bar OCR artifact ("| Matiullah Khan" or "l Wahidullah") ONLY when lowercase 'l' or '|' stands alone
        .replace(/^[|l]\s+(?=[A-Z][a-z]{2,})/, '')
        // Strip trailing single UI chevron/artifact tokens like "il", "li", ">"
        .replace(/\s+(?:il|li|i|l|\|)$/i, '')
        .replace(/[^A-Za-z0-9 .'-]/g, ' ')
        // Remove stray standalone digits inside name (e.g. badge numbers)
        .replace(/(?:^|\s)\d+(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[-.'\s]+|[-'\s]+$/g, '')
        .trim();

    const flags = [];
    const alphaOnly = cleaned.replace(/[^A-Za-z]/g, '');

    if (alphaOnly.length < 2) {
        return { name: cleaned, raw, roleTags, isValid: false, flags: ['Too short to be a player name'] };
    }

    if (/^(batter|batters|batsman|batsmen|bowler|bowlers|bowling|batting|extras|extra|total|did not bat|yet to bat|fall of wickets|fow|scorecard|summary|commentary|history|points table|live|info|squads|highlights|overs|powerplay|partnership|watch)$/i.test(cleaned)) {
        return { name: cleaned, raw, roleTags, isValid: false, flags: ['Header/UI label, not a player'] };
    }

    // Flag potentially truncated single-word name if unusually short (never auto-replace!)
    if (!cleaned.includes(' ') && alphaOnly.length <= 4) {
        flags.push('Short/possibly truncated single-word name — please verify');
    }
    if (/[0-9]/.test(cleaned)) {
        flags.push('Contains unexpected digits — please verify');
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
export function validateBowlerRecord(rec) {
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

    const ovInfo = parseCricketOvers(rec.rawOvers !== undefined ? rec.rawOvers : rec.o);
    let oConf = Number(rec.fieldConfidence?.o ?? rec.ocrConfidence ?? 70);
    if (!ovInfo.valid || !ovInfo.notationValid) {
        oConf = Math.min(oConf, 42);
        if (ovInfo.warning) warnings.push(ovInfo.warning);
    }
    fieldConf.o = { score: Math.round(oConf), tier: scoreToTier(oConf) };

    const m = rec.m;
    const r = rec.r;
    const w = rec.w;
    const ocrER = rec.ocrER;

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
            const diff = Math.abs(computedER - ocrER);
            if (diff <= 0.25) {
                erMatches = true;
                fieldConf.o.score = Math.min(99, Math.max(fieldConf.o.score, 90));
                fieldConf.r.score = Math.min(99, Math.max(fieldConf.r.score, 90));
                fieldConf.o.tier = scoreToTier(fieldConf.o.score);
                fieldConf.r.tier = scoreToTier(fieldConf.r.score);
            } else {
                erMatches = false;
                warnings.push(`Economy mismatch: OCR read ${ocrER}, but ${r} / ${ovInfo.display} ov (${ovInfo.actualOvers.toFixed(2)}) = ${computedER}`);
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
