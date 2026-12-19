/**
 * PitchStats Pro V96 — Independent Fall of Wickets (FOW), Over.Ball Math &
 * Ball-by-Ball Commentary Wicket Detection Engine
 *
 * Critical Fixes Implemented:
 * 1. Exact Cricket Over.Ball Parsing (`parseCricketOverBall`):
 *    - Correctly recognizes `0.4` (0 overs, 4th ball = totalBalls 4, phase "1-6").
 *    - NEVER discards over `0` (`0.1`..`0.6`).
 *    - NEVER treats `0.4` as decimal 0.4 overs.
 *    - Properly handles CREX/Cricbuzz `.6` notation (e.g. `8.6`, `11.6`, `15.6`, `19.6` = 6th ball of over).
 * 2. Dual-Source Extraction:
 *    - FOW Table extraction (both CREX `wkt-score` e.g. `1-8 0.4` and Cricbuzz `score-wkt` e.g. `8 - 1 0.4`).
 *    - Ball-by-ball commentary wicket extraction with strict context validation
 *      (rejects "almost bowled", "dropped catch", "appeal for lbw", "saved run out", "no wicket").
 * 3. Independent Wicket Phase Classification:
 *    - Maps every validated wicket event strictly by legal ball count:
 *        balls 1..36   -> "1-6"
 *        balls 37..60  -> "7-10"
 *        balls 61..90  -> "11-15"
 *        balls 91..120 -> "16-20"
 *    - Also computes cumulative wickets at 6, 10, 15, and 20 over milestones.
 */

const FALSE_POSITIVE_WICKET_PHRASES = [
    /\balmost\s+(bowled|caught|out|run\s*out|lbw|stumped)\b/i,
    /\bdropped\b/i,
    /\bput\s+down\b/i,
    /\bmissed\s+(a\s+)?(chance|catch|stumping|run\s*out)\b/i,
    /\bsaved\s+(a\s+)?(run\s*out|wicket)\b/i,
    /\bsurvives?\b/i,
    /\bnot\s+out\b/i,
    /\bappeal(s|ed|ing)?\s+(for\s+)?(lbw|caught|stumped)?\b/i,
    /\bturned\s+down\b/i,
    /\brefused\b/i,
    /\bno\s+wicket\b/i,
    /\bwould\s+have\s+been\s+(out|run\s*out)\b/i,
    /\bclose\s+call\b/i,
    /\bfree\s+hit\b/i,
    /\bno\s*ball\b/i
];

const CONFIRMED_DISMISSAL_PATTERNS = [
    /\bOUT!\b/,
    /\bWICKET!\b/i,
    /\bc\s+[A-Z][A-Za-z .'-]{1,28}\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\bc\s*&\s*b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\blbw\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/i,
    /\bst\s+[A-Z][A-Za-z .'-]{1,28}\s+b\s+[A-Z][A-Za-z .'-]{1,28}\b/,
    /\brun\s*out\s*\([^)]+\)/i,
    /\b(clean\s+bowled|timber!|castled!|trapped\s+lbw|given\s+out|departs\s+for|dismissed\s+for|walks\s+back)\b/i,
    /\b\d+\s*\(\s*\d+\s*b\s*\)/i
];

/**
 * Parses cricket over.ball notation strictly as legal deliveries.
 * Accepts: "0.4", 0.4, "5.6", "6.0", "8.6", "14.5", "17.0", "19.6".
 * Rejects invalid ball numbers > 6 (e.g. "3.8") or negative numbers.
 */
export function parseCricketOverBall(raw) {
    if (raw === null || raw === undefined) return null;
    const str = String(raw).trim().replace(/,/g, '.');
    if (!/^\d{1,2}(\.\d)?$/.test(str)) return null;

    const parts = str.split('.');
    const wholeOver = parseInt(parts[0], 10);
    const ballInOver = parts.length === 2 ? parseInt(parts[1], 10) : 0;

    if (!Number.isFinite(wholeOver) || wholeOver < 0 || wholeOver > 90) return null;
    if (!Number.isFinite(ballInOver) || ballInOver < 0 || ballInOver > 6) return null;

    // 0.0 is not a delivery, but 0.1..0.6 ARE valid deliveries in the 1st over!
    const totalBalls = wholeOver * 6 + ballInOver;
    const normalizedOverStr = `${wholeOver}.${ballInOver}`;

    return {
        over: normalizedOverStr,
        wholeOver,
        ballInOver,
        totalBalls,
        decimalOvers: totalBalls / 6
    };
}

/**
 * Classifies a parsed over.ball delivery into its exact T20 phase bucket.
 *   Balls 1..36   (0.1 .. 5.6 / 6.0)  -> "1-6"
 *   Balls 37..60  (6.1 .. 9.6 / 10.0) -> "7-10"
 *   Balls 61..90  (10.1 .. 14.6 / 15.0) -> "11-15"
 *   Balls 91..120 (15.1 .. 19.6 / 20.0) -> "16-20"
 */
export function getPhaseKeyForOverBall(rawOver) {
    const parsed = typeof rawOver === 'object' && rawOver !== null && Number.isFinite(rawOver.totalBalls)
        ? rawOver
        : parseCricketOverBall(rawOver);
    if (!parsed || parsed.totalBalls <= 0) return null;

    const b = parsed.totalBalls;
    if (b <= 36) return '1-6';
    if (b <= 60) return '7-10';
    if (b <= 90) return '11-15';
    return '16-20';
}

function cleanBatsmanNameFow(raw) {
    return String(raw || '')
        .replace(/\((c|wk|c&wk|sub|imp)\)/gi, '')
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
    if (/^(batter|batters|bowler|bowlers|score|over|overs|fall of wickets|fow|partnerships?|extras|total|did not bat|won by|dls|session|powerplay)$/i.test(s)) {
        return false;
    }
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

/**
 * Parses a single Fall of Wickets table row cleanly.
 * Supports BOTH:
 *   - CREX format (`wkt-score`):  "Oliver Davies 1-8 0.4", "Sam Konstas 1-60 7.1", "David Warner 3-72 8.6"
 *   - Cricbuzz format (`score-wkt`): "Oliver Davies 8 - 1 0.4", "Tim Seifert 61 - 2 6.4", "Ben Dwarshuis 138 - 7 14.5"
 * Rejects bowling figures (e.g. "Trent Boult 4.0 0 35 1 8.75") strictly because bowling rows have no `A-B` score pair!
 */
export function parseFallOfWicketRow(row, options = {}) {
    const txt = String(row?.text || row || '').trim();
    if (!txt) return null;
    // Strip trailing chevron/arrow noise
    const cleanedLine = txt.replace(/\s+[vVyY<>^]+$/, '').trim();

    // Match: <Batsman Name> <NumA> - <NumB> <Over.Ball>
    // Allow 1-digit scores (e.g., 1-8 or 8-1!) and .0-.6 overs (e.g., 0.4, 8.6, 11.6, 15.6!)
    const m = cleanedLine.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,3})\s*[-–\/]\s*(\d{1,3})\s+(\d{1,2}\.[0-6])\b/);
    if (!m) return null;

    const batsman = cleanBatsmanNameFow(m[1]);
    if (!isValidFowBatsmanName(batsman)) return null;

    const nA = parseInt(m[2], 10);
    const nB = parseInt(m[3], 10);
    const overParsed = parseCricketOverBall(m[4]);
    if (!overParsed || overParsed.totalBalls <= 0) return null;

    const provider = options.provider || '';
    const formatHint = options.scoreOrder || ''; // 'wkt_first' (CREX) | 'score_first' (Cricbuzz)

    let wicket;
    let score;
    if (formatHint === 'wkt_first' || provider === 'crex-dark' || provider === 'crex-light') {
        // CREX always displays Wicket-Score (e.g. 1-8, 1-60, 4-105, 10-164)
        wicket = nA;
        score = nB;
    } else if (formatHint === 'score_first' || provider === 'cricbuzz-dark' || provider === 'cricbuzz-light') {
        // Cricbuzz always displays Score-Wicket (e.g. 8 - 1, 60 - 1, 138 - 7)
        score = nA;
        wicket = nB;
    } else {
        // Auto-disambiguate when provider unknown
        if (nA >= 1 && nA <= 10 && nB > 10) {
            wicket = nA;
            score = nB;
        } else if (nB >= 1 && nB <= 10 && nA > 10) {
            score = nA;
            wicket = nB;
        } else if (nA <= nB && nA >= 1 && nA <= 10) {
            wicket = nA;
            score = nB;
        } else {
            score = nA;
            wicket = nB;
        }
    }

    if (wicket < 1 || wicket > 10 || score < 0 || score > 500) return null;

    return {
        type: 'WICKET_EVENT',
        wicket,
        score,
        over: overParsed.over,
        totalBalls: overParsed.totalBalls,
        phase: getPhaseKeyForOverBall(overParsed),
        batsman,
        source: 'fow_table',
        confidence: row?.conf ?? 92,
        nyc: row?.nyc ?? null
    };
}

/**
 * Extracts validated wicket events from Ball-by-Ball commentary lines.
 * Strict context validation prevents false positives on "almost bowled", "dropped catch", etc.
 */
export function extractWicketsFromCommentary(rows = [], startingWicketNo = 1) {
    const events = [];
    let nextWkt = startingWicketNo;

    for (const row of (rows || [])) {
        const txt = String(row?.text || row || '').trim();
        if (!txt || txt.length < 8) continue;

        // Must begin with or prominently feature an over.ball timestamp (including 0.1..0.6!)
        const ovM = txt.match(/(?:^|\b)(\d{1,2}\.[0-6])\b/);
        if (!ovM) continue;
        const overParsed = parseCricketOverBall(ovM[1]);
        if (!overParsed || overParsed.totalBalls <= 0) continue;

        // Reject false positive commentary phrases immediately
        if (FALSE_POSITIVE_WICKET_PHRASES.some(rx => rx.test(txt))) continue;

        // Must contain a confirmed dismissal indicator (W token after over, OUT!, c X b Y, lbw b Y, run out (...), etc.)
        const hasWBadge = /^\d{1,2}\.[0-6]\s+W\b/.test(txt) || /\bW\s+(?:OUT|bowled|caught|lbw|run\s*out)/i.test(txt);
        const hasConfirmedPattern = CONFIRMED_DISMISSAL_PATTERNS.some(rx => rx.test(txt));
        if (!hasWBadge && !hasConfirmedPattern) continue;

        // Extract score if mentioned (e.g. "8/1" or "1-8" or "61-2")
        let score = null;
        let wktNo = null;
        const scM = txt.match(/\b(\d{1,3})\s*[-\/]\s*(\d{1,2})\b/);
        if (scM) {
            const a = parseInt(scM[1], 10);
            const b = parseInt(scM[2], 10);
            if (b >= 1 && b <= 10) { score = a; wktNo = b; }
            else if (a >= 1 && a <= 10) { wktNo = a; score = b; }
        }

        // Extract dismissed batsman name when present (e.g. "Oliver Davies c Gilkes b Boult 7(3)")
        let batsman = 'Unknown Batter';
        const batM = txt.match(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\s+(?:c\s+|b\s+|lbw\s+|st\s+|run\s*out)/);
        if (batM && isValidFowBatsmanName(batM[1])) {
            batsman = cleanBatsmanNameFow(batM[1]);
        }

        events.push({
            type: 'WICKET_EVENT',
            wicket: wktNo || nextWkt++,
            score,
            over: overParsed.over,
            totalBalls: overParsed.totalBalls,
            phase: getPhaseKeyForOverBall(overParsed),
            batsman,
            source: 'commentary',
            confidence: hasWBadge ? 88 : 80,
            rawText: txt
        });
    }

    return normalizeAndSortFallOfWickets(events);
}

/**
 * Deduplicates, validates, and sorts Fall of Wickets events strictly by wicket number and legal ball count.
 */
export function normalizeAndSortFallOfWickets(rawEvents = []) {
    const byKey = new Map();
    for (const ev of (rawEvents || [])) {
        if (!ev) continue;
        const overParsed = parseCricketOverBall(ev.over);
        if (!overParsed || overParsed.totalBalls <= 0) continue;

        const wktNum = Number(ev.wicket);
        const key = Number.isFinite(wktNum) && wktNum >= 1 && wktNum <= 10
            ? `w:${wktNum}`
            : `b:${overParsed.totalBalls}`;

        const normalized = {
            wicket: Number.isFinite(wktNum) && wktNum >= 1 && wktNum <= 10 ? Math.round(wktNum) : null,
            score: (ev.score !== null && ev.score !== undefined && Number.isFinite(Number(ev.score))) ? Math.round(Number(ev.score)) : null,
            over: overParsed.over,
            totalBalls: overParsed.totalBalls,
            phase: getPhaseKeyForOverBall(overParsed),
            batsman: cleanBatsmanNameFow(ev.batsman || ev.batter || ''),
            source: ev.source || 'fow_table',
            confidence: ev.confidence ?? 90
        };

        const prev = byKey.get(key);
        if (!prev || normalized.confidence > prev.confidence || (!prev.batsman && normalized.batsman)) {
            byKey.set(key, normalized);
        }
    }

    const list = [...byKey.values()].sort((a, b) => {
        if (a.wicket !== null && b.wicket !== null && a.wicket !== b.wicket) {
            return a.wicket - b.wicket;
        }
        return a.totalBalls - b.totalBalls;
    });

    // Assign sequential wicket numbers if any commentary events lacked explicit numbers
    list.forEach((item, idx) => {
        if (item.wicket === null) item.wicket = idx + 1;
    });

    return list;
}

/**
 * Computes phase-wise wickets AND cumulative wickets at milestones (6, 10, 15, 20 overs)
 * strictly from validated Fall of Wickets events (never by guessing from batter rows).
 */
export function classifyWicketsByPhase(fallOfWickets = [], inningsOvers = null) {
    const validated = normalizeAndSortFallOfWickets(fallOfWickets);
    if (validated.length === 0) {
        return {
            hasEvents: false,
            phaseWickets: { '1-6': null, '7-10': null, '11-15': null, '16-20': null },
            pitchStatsPhaseWkts: { ov6Wkt: null, ov10Wkt: null, ov15Wkt: null, ov20Wkt: null },
            cumulativeAtMilestones: { 6: null, 10: null, 15: null, 20: null },
            totalEvents: 0,
            fallOfWickets: []
        };
    }

    const endOverParsed = inningsOvers !== null && inningsOvers !== undefined ? parseCricketOverBall(inningsOvers) : null;
    const endBalls = endOverParsed ? endOverParsed.totalBalls : null;

    const counts = { '1-6': 0, '7-10': 0, '11-15': 0, '16-20': 0 };
    for (const ev of validated) {
        const pk = ev.phase || getPhaseKeyForOverBall(ev.over);
        if (pk && counts[pk] !== undefined) {
            counts[pk]++;
        }
    }

    // If innings ended before a phase even started (e.g., ended at 15.0 overs -> 16-20 never bowled), mark as null
    const phaseWickets = {
        '1-6': counts['1-6'],
        '7-10': (endBalls !== null && endBalls <= 36) ? null : counts['7-10'],
        '11-15': (endBalls !== null && endBalls <= 60) ? null : counts['11-15'],
        '16-20': (endBalls !== null && endBalls <= 90) ? null : counts['16-20']
    };

    const cum6 = counts['1-6'];
    const cum10 = cum6 + counts['7-10'];
    const cum15 = cum10 + counts['11-15'];
    const cum20 = cum15 + counts['16-20'];

    const cumulativeAtMilestones = {
        6: (endBalls !== null && endBalls < 36) ? null : cum6,
        10: (endBalls !== null && endBalls < 60) ? null : cum10,
        15: (endBalls !== null && endBalls < 90) ? null : cum15,
        20: (endBalls !== null && endBalls < 120) ? null : cum20
    };

    return {
        hasEvents: true,
        phaseWickets,
        pitchStatsPhaseWkts: {
            ov6Wkt: phaseWickets['1-6'],
            ov10Wkt: phaseWickets['7-10'],
            ov15Wkt: phaseWickets['11-15'],
            ov20Wkt: phaseWickets['16-20']
        },
        cumulativeAtMilestones,
        totalEvents: validated.length,
        fallOfWickets: validated.map(e => ({
            wicket: e.wicket,
            score: e.score,
            over: e.over,
            batsman: e.batsman,
            phase: e.phase,
            source: e.source
        }))
    };
}
