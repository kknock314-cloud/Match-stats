/**
 * PitchStats Pro V98 — Independent Fall of Wickets (FOW) Engine (Addendum v3)
 *
 * Fixes:
 * 1. Exact FOW over.ball rules:
 *    - Ball digit in FOW is 1–6 (NEVER rejects ".6"!).
 *    - "0.4" -> over 1 (1-6), "6.4" -> over 7 (7-10), "8.6" -> over 9 (7-10),
 *      "9.3" -> over 10 (7-10), "11.2" -> over 12 (11-15), "11.6" -> over 12 (11-15),
 *      "14.5" -> over 15 (11-15), "15.6" -> over 16 (16-20, NOT 11-15!).
 * 2. Tolerant FOW row parsing for low-contrast grey OCR tokens:
 *    - Fixes "O.4" -> "0.4", "0,4" -> "0.4", "I-8" -> "1-8", split hyphen "5 - 132",
 *      and dropped hyphen "5 132 14.1" when in confirmed FOW section!
 *    - Allows Over right-aligned up to nxc <= 0.962 (previously <= 0.95 dropped right-shifted overs!).
 * 3. Strict Per-Record-Type Dedupe (Section 1):
 *    - Dedupe key = (inningsNumber, wicket_no) ONLY!
 *    - NEVER dedupes by score alone ("5-132 14.1" & "6-132 14.2" BOTH survive!).
 *    - NEVER dedupes by over alone!
 *    - Logs every skipped duplicate in `dedupeLog`.
 * 4. Cross-checks FOW batsman names against batting card dismissals (`crossCheckFowWithBatters`).
 */

const FALSE_POSITIVE_WICKET_PHRASES = [
    /\balmost\s+(bowled|caught|out|run\s*out|lbw|stumped)\b/i,
    /\bdropped\b/i, /\bput\s+down\b/i, /\bmissed\s+(a\s+)?(chance|catch|stumping|run\s*out)\b/i,
    /\bsaved\s+(a\s+)?(run\s*out|wicket)\b/i, /\bsurvives?\b/i, /\bnot\s+out\b/i,
    /\bappeal(s|ed|ing)?\s+(for\s+)?(lbw|caught|stumped)?\b/i, /\bturned\s+down\b/i,
    /\brefused\b/i, /\bno\s+wicket\b/i, /\bwould\s+have\s+been\s+(out|run\s*out)\b/i,
    /\bclose\s+call\b/i, /\bfree\s+hit\b/i, /\bno\s*ball\b/i
];

const CONFIRMED_DISMISSAL_PATTERNS = [
    /\bOUT!\b/, /\bWICKET!\b/i,
    /\bc\s+[A-Z][A-Za-z .'-]{1,28}\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\bc\s*&\s*b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\blbw\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/i,
    /\bst\s+[A-Z][A-Za-z .'-]{1,28}\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\brun\s*out\s*\([^)]+\)/i,
    /\b(clean\s+bowled|timber!|castled!|trapped\s+lbw|given\s+out|departs\s+for|dismissed\s+for|walks\s+back)\b/i,
    /\b\d+\s*\(\s*\d+\s*b\s*\)/i
];

export function sanitizeOverToken(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw)
        .trim()
        .replace(/[oO]/g, '0')
        .replace(/[lI|]/g, '1')
        .replace(/[,:]/g, '.')
        .replace(/\s*\.\s*/g, '.');
}

/**
 * Parses cricket over.ball notation strictly as a STRING "x.y".
 * For FOW events (allowBallSix = true), y is 1..6 (0.4 -> over 1, 8.6 -> over 9, 15.6 -> over 16).
 * For overs-bowled (header/bowler), y is 0..5.
 */
export function parseCricketOverBall(raw, options = {}) {
    if (raw === null || raw === undefined) return null;
    const allowBallSix = options.allowBallSix !== false;
    const str = sanitizeOverToken(raw);
    if (!/^\d{1,2}(\.\d)?$/.test(str)) return null;

    const parts = str.split('.');
    const wholeOver = parseInt(parts[0], 10);
    const ballInOver = parts.length === 2 ? parseInt(parts[1], 10) : 0;

    if (Number.isNaN(wholeOver) || wholeOver < 0 || wholeOver > 90) return null;
    const maxBall = allowBallSix ? 6 : 5;
    if (Number.isNaN(ballInOver) || ballInOver < 0 || ballInOver > maxBall) return null;

    const totalBalls = wholeOver * 6 + ballInOver;
    const overStr = `${wholeOver}.${ballInOver}`;

    // FOW ball 1..6: overNumber = wholeOver + 1 (so 0.4 -> 1, 8.6 -> 9, 11.6 -> 12, 15.6 -> 16!)
    // Completed whole overs (y === 0 && x > 0): overNumber = wholeOver (last ball of over x).
    let overNumber = null;
    if (ballInOver === 0 && wholeOver > 0) overNumber = wholeOver;
    else if (ballInOver > 0) overNumber = wholeOver + 1;

    return {
        over: overStr,
        wholeOver,
        ballInOver,
        overNumber,
        totalBalls,
        decimalOvers: totalBalls / 6
    };
}

export function getPhaseKeyForOverBall(rawOver) {
    const parsed = (typeof rawOver === 'object' && rawOver !== null && rawOver.overNumber !== undefined)
        ? rawOver
        : parseCricketOverBall(rawOver, { allowBallSix: true });
    if (!parsed || parsed.overNumber === null || Number.isNaN(parsed.overNumber) || parsed.overNumber < 1) {
        return null;
    }
    const ovNum = parsed.overNumber;
    if (ovNum <= 6) return '1-6';
    if (ovNum <= 10) return '7-10';
    if (ovNum <= 15) return '11-15';
    return '16-20';
}

function cleanBatsmanNameFow(raw) {
    return String(raw || '')
        .replace(/\((c|wk|c&wk|c\s*&\s*wk|sub|imp)\)/gi, '')
        .replace(/\b(impact|sub)\b/gi, '')
        .replace(/[→←•*<>«»✓✔]+/g, '')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+(?:il|li|i|l|v|y)$/i, '')
        .trim();
}

function isValidFowBatsmanName(name) {
    const s = cleanBatsmanNameFow(name);
    if (s.length < 2 || s.length > 36) return false;
    if (/^(batter|batters|bowler|bowlers|score|over|overs|fall of wickets|fow|partnerships?|extras|total|did not bat|won by|dls|session|powerplay|poll results|ai recap|watch recap)$/i.test(s)) {
        return false;
    }
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

/**
 * Parses a single Fall of Wickets table row cleanly.
 * Coordinates on 1080px CREX: Name < 0.56, Score right-aligned ~0.751 (wkt-score), Over right-aligned ~0.926.
 */
export function parseFallOfWicketRow(row, options = {}) {
    const rawTxt = String(row?.text || row || '').trim();
    if (!rawTxt) return null;

    const provider = options.provider || '';
    const formatHint = options.scoreOrder || '';
    const inConfirmedFowSection = !!options.inConfirmedFowSection;

    const sanitizeNamePart = (s) => String(s || '')
        .replace(/\(\s*(?:c\s*&\s*wk|c|wk|sub|imp)\s*\)/gi, '')
        .replace(/[→←↓↑•*<>«»✓✔†]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    let cleanedLine = sanitizeNamePart(rawTxt.replace(/\s+[vVyY<>^~\\\/]+$/, ''));
    const words = Array.isArray(row?.words) ? row.words : null;

    if (words && words.length >= 2) {
        const nameTokens = words.filter(w => w.nxc < 0.56).map(w => w.text);
        const rightTokens = words
            .filter(w => w.nxc >= 0.56 && w.nxc <= 0.975)
            .filter(w => !(w.nxc > 0.945 && /^[vVyY<>^~]+$/.test(String(w.text || '').trim())))
            .map(w =>
                String(w.text || '')
                    .replace(/[oO]/g, '0')
                    .replace(/[lI|]/g, '1')
                    .replace(/[sS]/g, '5')
                    .replace(/[,:]/g, '.')
                    .replace(/[–—_~]/g, '-')
            );
        const cleanNameJoin = sanitizeNamePart(nameTokens.join(' '));
        if (cleanNameJoin && rightTokens.length >= 2) {
            cleanedLine = `${cleanNameJoin} ${rightTokens.join(' ')}`
                .replace(/\s*-\s*/g, '-')
                .replace(/\s*\.\s*/g, '.')
                .trim();
        }
    } else {
        cleanedLine = cleanedLine.replace(/(\s+)([0-9oOlI|]{1,3})\s*[-–—\/~]\s*([0-9oOlI|]{1,3})\s+([0-9oOlI|]{1,2})\s*[.,:]\s*([0-6oOlI|])\b/, (_, sp, a, b, ox, oy) => {
            const fixD = (s) => s.replace(/[oO]/g, '0').replace(/[lI|]/g, '1');
            return `${sp}${fixD(a)}-${fixD(b)} ${fixD(ox)}.${fixD(oy)}`;
        });
    }

    let m = cleanedLine.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,3})\s*[-–\/]\s*(\d{1,3})\s+(\d{1,2}(?:\.[0-6])?)\b/);

    if (!m && inConfirmedFowSection) {
        m = cleanedLine.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,3})\s+(\d{1,3})\s+(\d{1,2}\.[0-6])\b/);
    }
    if (!m && inConfirmedFowSection) {
        const mNoDot = cleanedLine.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,3})\s*[-–\/]\s*(\d{1,3})\s+(\d{2,3})\b/);
        if (mNoDot) {
            const ovDigits = mNoDot[4];
            const ballD = parseInt(ovDigits.slice(-1), 10);
            const wholeD = parseInt(ovDigits.slice(0, -1), 10);
            if (ballD >= 1 && ballD <= 6 && wholeD >= 0 && wholeD <= 50) {
                m = [mNoDot[0], mNoDot[1], mNoDot[2], mNoDot[3], `${wholeD}.${ballD}`];
            }
        }
    }
    if (!m) return null;

    const batsman = cleanBatsmanNameFow(m[1]);
    if (!isValidFowBatsmanName(batsman)) return null;

    const nA = parseInt(m[2], 10);
    const nB = parseInt(m[3], 10);
    const overToken = m[4].includes('.') ? m[4] : `${m[4]}.0`;
    const overParsed = parseCricketOverBall(overToken, { allowBallSix: true });
    if (!overParsed || overParsed.overNumber === null) return null;

    let wicket, score;
    if (nA === 0 && nB >= 1 && nB <= 10) {
        score = 0; wicket = nB;
    } else if (nB === 0 && nA >= 1 && nA <= 10) {
        wicket = nA; score = 0;
    } else if (nA > 10 && nB >= 1 && nB <= 10) {
        score = nA; wicket = nB;
    } else if (nB > 10 && nA >= 1 && nA <= 10) {
        wicket = nA; score = nB;
    } else if (formatHint === 'score_first' || provider === 'cricbuzz-dark' || provider === 'cricbuzz-light') {
        score = nA; wicket = nB;
    } else if (formatHint === 'wkt_first' || provider === 'crex-dark' || provider === 'crex-light') {
        wicket = nA; score = nB;
    } else if (nA <= nB && nA >= 1 && nA <= 10) {
        wicket = nA; score = nB;
    } else {
        score = nA; wicket = nB;
    }

    if (wicket < 1 || wicket > 10 || score < 0 || score > 500) return null;

    return {
        type: 'WICKET_EVENT',
        wicket,
        score,
        over: overParsed.over,
        overNumber: overParsed.overNumber,
        totalBalls: overParsed.totalBalls,
        phase: getPhaseKeyForOverBall(overParsed),
        batsman,
        source: 'fow_table',
        confidence: row?.conf ?? 92,
        nyc: row?.nyc ?? null
    };
}

export function extractWicketsFromCommentary(rows = [], startingWicketNo = 1) {
    const events = [];
    let nextWkt = startingWicketNo;

    for (const row of (rows || [])) {
        const txt = String(row?.text || row || '').trim();
        if (!txt || txt.length < 8) continue;

        const ovM = txt.match(/(?:^|\b)([0-9oO]{1,2}[.,][1-6])\b/);
        if (!ovM) continue;
        const overParsed = parseCricketOverBall(ovM[1], { allowBallSix: true });
        if (!overParsed || overParsed.overNumber === null) continue;

        if (FALSE_POSITIVE_WICKET_PHRASES.some(rx => rx.test(txt))) continue;

        const hasWBadge = /^[0-9oO]{1,2}[.,][1-6]\s+W\b/.test(txt) || /\bW\s+(?:OUT|bowled|caught|lbw|run\s*out)/i.test(txt);
        const hasConfirmedPattern = CONFIRMED_DISMISSAL_PATTERNS.some(rx => rx.test(txt));
        if (!hasWBadge && !hasConfirmedPattern) continue;

        let score = null, wktNo = null;
        const scM = txt.match(/\b(\d{1,3})\s*[-\/]\s*(\d{1,2})\b/);
        if (scM) {
            const a = parseInt(scM[1], 10);
            const b = parseInt(scM[2], 10);
            if (b >= 1 && b <= 10) { score = a; wktNo = b; }
            else if (a >= 1 && a <= 10) { wktNo = a; score = b; }
        }

        let batsman = 'Unknown Batter';
        const batM = txt.match(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+(?:c\s+|b\s+|lbw\s+|st\s+|run\s*out)/);
        if (batM && isValidFowBatsmanName(batM[1])) batsman = cleanBatsmanNameFow(batM[1]);

        events.push({
            type: 'WICKET_EVENT',
            wicket: wktNo || nextWkt++,
            score,
            over: overParsed.over,
            overNumber: overParsed.overNumber,
            totalBalls: overParsed.totalBalls,
            phase: getPhaseKeyForOverBall(overParsed),
            batsman,
            source: 'commentary',
            confidence: hasWBadge ? 88 : 80,
            rawText: txt
        });
    }

    return normalizeAndSortFallOfWickets(events).list;
}

/**
 * Strict Per-Record-Type FOW Dedupe (Section 1):
 * Key = (inningsNumber, wicket_no) ONLY!
 * NEVER dedupes by score (5-132 & 6-132 are distinct!) and NEVER dedupes by over!
 * Logs every skipped duplicate in `dedupeLog`.
 */
export function normalizeAndSortFallOfWickets(rawEvents = [], inningsNumber = 1) {
    const byKey = new Map();
    const dedupeLog = [];

    for (const ev of (rawEvents || [])) {
        if (!ev) continue;
        const overParsed = parseCricketOverBall(ev.over, { allowBallSix: true });
        if (!overParsed || overParsed.overNumber === null) continue;

        const wktNum = (ev.wicket !== null && ev.wicket !== undefined) ? Number(ev.wicket) : NaN;
        if (Number.isNaN(wktNum) || wktNum < 1 || wktNum > 10) continue;

        const wktInt = Math.round(wktNum);
        const dedupeKey = `inn${inningsNumber}::fow_wkt:${wktInt}`;

        const normalized = {
            wicket: wktInt,
            score: (ev.score !== null && ev.score !== undefined && !Number.isNaN(Number(ev.score))) ? Math.round(Number(ev.score)) : null,
            over: overParsed.over,
            overNumber: overParsed.overNumber,
            totalBalls: overParsed.totalBalls,
            phase: getPhaseKeyForOverBall(overParsed),
            batsman: cleanBatsmanNameFow(ev.batsman || ev.batter || ''),
            source: ev.source || 'fow_table',
            confidence: ev.confidence ?? 90
        };

        const prev = byKey.get(dedupeKey);
        if (prev) {
            const upgrade = normalized.confidence > prev.confidence || (!prev.batsman && normalized.batsman);
            dedupeLog.push({
                recordType: 'fow',
                key: dedupeKey,
                rule: 'fow_key=(innings,wicket_no)',
                action: upgrade ? 'merged_upgraded' : 'skipped_duplicate',
                kept: `${prev.wicket}-${prev.score}@${prev.over}`,
                incoming: `${normalized.wicket}-${normalized.score}@${normalized.over}`
            });
            if (upgrade) byKey.set(dedupeKey, normalized);
        } else {
            byKey.set(dedupeKey, normalized);
        }
    }

    const list = [...byKey.values()].sort((a, b) => a.wicket - b.wicket || a.totalBalls - b.totalBalls);
    return { list, dedupeLog };
}

/**
 * Cross-checks FOW batsman names against dismissed batters in the batting card.
 */
export function crossCheckFowWithBatters(fowList = [], batters = []) {
    if (!fowList.length || !batters.length) return { matched: 0, unmatched: [] };
    const dismissedKeys = new Set(
        batters
            .filter(b => b.status !== 'not_out' && b.status !== 'retired_hurt')
            .map(b => cleanBatsmanNameFow(b.name).toLowerCase().split(/\s+/).pop())
            .filter(Boolean)
    );
    let matched = 0;
    const unmatched = [];
    for (const f of fowList) {
        const last = cleanBatsmanNameFow(f.batsman).toLowerCase().split(/\s+/).pop();
        if (last && dismissedKeys.has(last)) matched++;
        else unmatched.push(f.batsman);
    }
    return { matched, unmatched };
}

export function classifyWicketsByPhase(fallOfWickets = [], inningsOvers = null, headerWickets = null, inningsNumber = 1) {
    const stageTrace = {
        inputCount: Array.isArray(fallOfWickets) ? fallOfWickets.length : 0,
        inputSnapshot: (fallOfWickets || []).map(e => `${e?.wicket}-${e?.score}@${e?.over}`),
        normalizedSnapshot: [],
        bucketed: {}
    };

    const { list: validated, dedupeLog } = normalizeAndSortFallOfWickets(fallOfWickets, inningsNumber);
    stageTrace.normalizedSnapshot = validated.map(e => `${e.wicket}-${e.score}@${e.over}(ov#${e.overNumber}->${e.phase})`);

    const warnings = [];
    if (validated.length === 0) {
        if (headerWickets !== null && headerWickets !== undefined && Number(headerWickets) > 0) {
            warnings.push(`FOW not present in uploaded screenshots (header has ${headerWickets} wickets); wickets_by_phase marked unknown.`);
        }
        return {
            hasEvents: false,
            wickets_by_phase: 'unknown',
            isPartial: headerWickets !== null && Number(headerWickets) > 0,
            missingWickets: (headerWickets !== null && Number(headerWickets) > 0)
                ? Array.from({ length: Number(headerWickets) }, (_, i) => i + 1)
                : [],
            phaseWickets: { '1-6': null, '7-10': null, '11-15': null, '16-20': null },
            pitchStatsPhaseWkts: { ov6Wkt: null, ov10Wkt: null, ov15Wkt: null, ov20Wkt: null },
            cumulativeAtMilestones: { 6: null, 10: null, 15: null, 20: null },
            totalEvents: 0,
            fallOfWickets: [],
            dedupeLog,
            warnings,
            stageTrace
        };
    }

    for (let i = 1; i < validated.length; i++) {
        if (validated[i].score !== null && validated[i - 1].score !== null && validated[i].score < validated[i - 1].score) {
            warnings.push(`Non-decreasing FOW score violation: wkt ${validated[i - 1].wicket} (${validated[i - 1].score}) > wkt ${validated[i].wicket} (${validated[i].score})`);
        }
    }

    const maxObservedWkt = Math.max(...validated.map(v => v.wicket || 0));
    const expectedTotalWkts = (headerWickets !== null && headerWickets !== undefined && !Number.isNaN(Number(headerWickets)))
        ? Math.max(maxObservedWkt, Number(headerWickets))
        : maxObservedWkt;

    const presentSet = new Set(validated.map(v => v.wicket));
    const missingWickets = [];
    for (let w = 1; w <= expectedTotalWkts; w++) {
        if (!presentSet.has(w)) missingWickets.push(w);
    }
    const isPartial = missingWickets.length > 0;
    if (isPartial) {
        warnings.push(`Partial FOW detected: missing wicket number(s) [${missingWickets.join(', ')}]`);
    }

    const endOverParsed = (inningsOvers !== null && inningsOvers !== undefined) ? parseCricketOverBall(inningsOvers) : null;
    const endBalls = endOverParsed ? endOverParsed.totalBalls : null;

    const counts = { '1-6': 0, '7-10': 0, '11-15': 0, '16-20': 0 };
    for (const ev of validated) {
        const pk = ev.phase || getPhaseKeyForOverBall(ev.over);
        if (pk && counts[pk] !== undefined) counts[pk]++;
    }

    const phaseWickets = {
        '1-6': counts['1-6'],
        '7-10': (endBalls !== null && endBalls <= 36) ? null : counts['7-10'],
        '11-15': (endBalls !== null && endBalls <= 60) ? null : counts['11-15'],
        '16-20': (endBalls !== null && endBalls <= 90) ? null : counts['16-20']
    };
    stageTrace.bucketed = { ...phaseWickets };

    const cum6 = counts['1-6'];
    const cum10 = cum6 + counts['7-10'];
    const cum15 = cum10 + counts['11-15'];
    const cum20 = cum15 + counts['16-20'];

    return {
        hasEvents: true,
        wickets_by_phase: phaseWickets,
        isPartial,
        missingWickets,
        phaseWickets,
        pitchStatsPhaseWkts: {
            ov6Wkt: phaseWickets['1-6'],
            ov10Wkt: phaseWickets['7-10'],
            ov15Wkt: phaseWickets['11-15'],
            ov20Wkt: phaseWickets['16-20']
        },
        cumulativeAtMilestones: {
            6: (endBalls !== null && endBalls < 36) ? null : cum6,
            10: (endBalls !== null && endBalls < 60) ? null : cum10,
            15: (endBalls !== null && endBalls < 90) ? null : cum15,
            20: (endBalls !== null && endBalls < 120) ? null : cum20
        },
        totalEvents: validated.length,
        fallOfWickets: validated.map(e => ({
            wicket: e.wicket,
            score: e.score,
            over: e.over,
            overNumber: e.overNumber,
            batsman: e.batsman,
            phase: e.phase,
            source: e.source
        })),
        dedupeLog,
        warnings,
        stageTrace
    };
}
