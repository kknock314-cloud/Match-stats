/**
 * PitchStats Pro V96 — Screenshot Classification, Semantic Separation,
 * Coordinate Column Mapping & Persistent Layout Memory
 *
 * Implements all 8 dedicated screenshot classification profiles:
 *   1. MATCH_SUMMARY
 *   2. SESSION_TABLE
 *   3. BATTING_SCORECARD
 *   4. BOWLING_SCORECARD
 *   5. FALL_OF_WICKETS
 *   6. BALL_BY_BALL_COMMENTARY
 *   7. MATCH_RESULT
 *   8. INNINGS_STATISTICS
 *
 * Strictly prevents cross-category contamination (Match Results, Innings Scores,
 * Session Table rows, and Wicket Events can NEVER pollute Batting/Bowling player rows).
 */

import { parseCrexSessionRow } from './ocr-session-engine.js';
import { parseFallOfWicketRow, extractWicketsFromCommentary, parseCricketOverBall } from './ocr-fow-engine.js';

const LAYOUT_MEM_KEY = 'pitchstats_ocr_layout_memory_v96';
const IDB_NAME = 'PitchStatsOcrLayoutDB';
const IDB_STORE = 'layouts';

export const SCREENSHOT_PROFILES = Object.freeze({
    MATCH_SUMMARY: 'MATCH_SUMMARY',
    SESSION_TABLE: 'SESSION_TABLE',
    BATTING_SCORECARD: 'BATTING_SCORECARD',
    BOWLING_SCORECARD: 'BOWLING_SCORECARD',
    FALL_OF_WICKETS: 'FALL_OF_WICKETS',
    BALL_BY_BALL_COMMENTARY: 'BALL_BY_BALL_COMMENTARY',
    MATCH_RESULT: 'MATCH_RESULT',
    INNINGS_STATISTICS: 'INNINGS_STATISTICS'
});

// Empirically calibrated normalized column X-centers (0..1 of image width)
export const CANONICAL_LAYOUT_PRIORS = {
    'crex-dark': {
        nameMaxX: 0.455,
        chevronMinX: 0.946,
        batCols: { r: 0.510, b: 0.603, fours: 0.700, sixes: 0.790, sr: 0.895 },
        bowlCols: { o: 0.501, m: 0.592, r: 0.683, w: 0.775, er: 0.895 },
        fowCols: { score: 0.702, over: 0.900 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    },
    'crex-light': {
        nameMaxX: 0.445,
        chevronMinX: 0.985,
        batCols: { r: 0.482, b: 0.580, fours: 0.676, sixes: 0.773, sr: 0.889 },
        bowlCols: { o: 0.482, m: 0.579, r: 0.675, w: 0.775, er: 0.885 },
        fowCols: { score: 0.656, over: 0.867 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    },
    'cricbuzz-dark': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.518, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    },
    'cricbuzz-light': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.515, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    },
    'generic-dark': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.512, b: 0.610, fours: 0.700, sixes: 0.782, sr: 0.896 },
        bowlCols: { o: 0.508, m: 0.605, r: 0.700, w: 0.790, er: 0.896 },
        fowCols: { score: 0.704, over: 0.898 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    },
    'generic-light': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.510, b: 0.610, fours: 0.695, sixes: 0.776, sr: 0.895 },
        bowlCols: { o: 0.510, m: 0.610, r: 0.708, w: 0.800, er: 0.895 },
        fowCols: { score: 0.700, over: 0.890 },
        sessionCols: { min: 0.409, max: 0.561, open: 0.714, trend: 0.818, pass: 0.920 }
    }
};

export class LayoutMemoryStore {
    constructor() {
        this.memCache = {};
        this._loadLocalStorage();
    }

    _loadLocalStorage() {
        try {
            if (typeof localStorage === 'undefined') return;
            const raw = localStorage.getItem(LAYOUT_MEM_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') this.memCache = parsed;
            }
        } catch (e) {}
    }

    _saveLocalStorage() {
        try {
            if (typeof localStorage === 'undefined') return;
            localStorage.setItem(LAYOUT_MEM_KEY, JSON.stringify(this.memCache));
        } catch (e) {}
    }

    async _mirrorToIndexedDB(key, value) {
        try {
            if (typeof indexedDB === 'undefined') return;
            await new Promise((resolve) => {
                const req = indexedDB.open(IDB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
                };
                req.onsuccess = () => {
                    try {
                        const db = req.result;
                        const tx = db.transaction(IDB_STORE, 'readwrite');
                        tx.objectStore(IDB_STORE).put(value, key);
                        tx.oncomplete = () => { db.close(); resolve(); };
                        tx.onerror = () => { db.close(); resolve(); };
                    } catch (e) { resolve(); }
                };
                req.onerror = () => resolve();
            });
        } catch (e) {}
    }

    getLayoutKey(provider, aspectBucket = 'tall_20_9') {
        return `${provider || 'generic-dark'}::${aspectBucket || 'tall_20_9'}`;
    }

    getLayout(provider, aspectBucket = 'tall_20_9') {
        const key = this.getLayoutKey(provider, aspectBucket);
        const prior = CANONICAL_LAYOUT_PRIORS[provider] || CANONICAL_LAYOUT_PRIORS['generic-dark'];
        const saved = this.memCache[key];
        if (!saved) {
            return {
                nameMaxX: prior.nameMaxX,
                chevronMinX: prior.chevronMinX,
                batCols: { ...prior.batCols },
                bowlCols: { ...prior.bowlCols },
                fowCols: { ...prior.fowCols },
                sessionCols: { ...prior.sessionCols },
                calibrated: false,
                samples: 0
            };
        }
        return {
            nameMaxX: saved.nameMaxX ?? prior.nameMaxX,
            chevronMinX: saved.chevronMinX ?? prior.chevronMinX,
            batCols: { ...prior.batCols, ...(saved.batCols || {}) },
            bowlCols: { ...prior.bowlCols, ...(saved.bowlCols || {}) },
            fowCols: { ...prior.fowCols, ...(saved.fowCols || {}) },
            sessionCols: { ...prior.sessionCols, ...(saved.sessionCols || {}) },
            calibrated: true,
            samples: saved.samples || 1
        };
    }

    updateCalibration(provider, aspectBucket, tableKind, detectedCols) {
        if (!detectedCols || typeof detectedCols !== 'object') return;
        const key = this.getLayoutKey(provider, aspectBucket);
        const current = this.getLayout(provider, aspectBucket);
        const alpha = current.samples > 0 ? 0.35 : 0.70;
        const fieldMap = { bat: 'batCols', bowl: 'bowlCols', fow: 'fowCols', session: 'sessionCols' };
        const targetField = fieldMap[tableKind];
        if (!targetField) return;

        const merged = { ...current[targetField] };
        for (const [colKey, val] of Object.entries(detectedCols)) {
            if (typeof val === 'number' && val > 0.30 && val < 0.98) {
                merged[colKey] = Number(((1 - alpha) * (merged[colKey] ?? val) + alpha * val).toFixed(4));
            }
        }
        const nextEntry = {
            ...current,
            [targetField]: merged,
            samples: (current.samples || 0) + 1,
            updatedAt: Date.now()
        };
        this.memCache[key] = nextEntry;
        this._saveLocalStorage();
        this._mirrorToIndexedDB(key, nextEntry);
    }
}

export function cleanNumericToken(raw) {
    return String(raw || '')
        .replace(/[oO]/g, '0')
        .replace(/[lI|!]/g, '1')
        .replace(/[sS]/g, '5')
        .replace(/,/g, '.')
        .replace(/[^0-9.]/g, '');
}

export function cleanPlayerName(raw) {
    return String(raw || '')
        .replace(/\((c|wk|c&wk|sub|imp)\)/gi, '')
        .replace(/\b(impact|sub)\b/gi, '')
        .replace(/[→←↓↑•*<>«»✓✔]+/g, '')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+(?:il|li|i|l|v|y)$/i, '')
        .replace(/\s*-+\s*$/g, '')
        .trim();
}

export function normalizePlayerKey(name) {
    return cleanPlayerName(name)
        .toLowerCase()
        .replace(/[^a-z]/g, '')
        .trim();
}

/**
 * Strict anti-contamination guard: detects Match Result text (including OCR-corrupted forms
 * like "Svdney Thunderwaon" or "won by 5 runs (DLS METHOD)") so it NEVER enters player arrays!
 */
export function isMatchResultOrBannerLine(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;
    const low = raw.toLowerCase();
    if (/\b(won\s+by|w[ao0]{1,2}n\b|dls\s*method|duckworth|match\s+tied|no\s+result|abandoned|match\s+drawn|super\s+over|opt\s+to\s+(bat|bowl)|elected\s+to|target\s+\d+|revised\s+target|overs?\s+game\s+due\s+to\s+rain|catch\s+drops?|poll\s+results|total\s+votes|discuss)\b/i.test(low)) {
        return true;
    }
    // Catch OCR-merged "Thunderwaon" / "Giantswon" / "Sixerswon"
    if (/[a-z]{4,}(?:waon|won)\b/i.test(low)) {
        return true;
    }
    return false;
}

/**
 * Independent Match Result parser. Extracts winner, margin, resultType, method (DLS),
 * revisedTarget / target, and reducedOvers into a dedicated MATCH_RESULT structure.
 */
export function parseMatchResult(text) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (!raw) return null;

    let winner = null;
    let margin = null;
    let resultType = null;
    let method = null;
    let target = null;
    let revisedTarget = null;
    let reducedOvers = null;

    if (/\b(dls|d\/l|duckworth)/i.test(raw)) {
        method = 'DLS';
    } else if (/\bsuper\s*over\b/i.test(raw)) {
        method = 'SUPER_OVER';
    }

    const wonRuns = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,3})\s+runs?/i);
    const wonWkts = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,2})\s+wickets?/i);
    const tiedM = raw.match(/\bmatch\s+tied\b/i);
    const noResM = raw.match(/\b(no\s+result|abandoned)\b/i);

    if (wonRuns) {
        winner = cleanPlayerName(wonRuns[1]);
        margin = parseInt(wonRuns[2], 10);
        resultType = 'runs';
    } else if (wonWkts) {
        winner = cleanPlayerName(wonWkts[1]);
        margin = parseInt(wonWkts[2], 10);
        resultType = 'wickets';
    } else if (tiedM) {
        resultType = 'tied';
    } else if (noResM) {
        resultType = 'no_result';
    }

    const revTargetM = raw.match(/\brevised\s+target\s*[:=]?\s*(\d{2,3})\b/i);
    const targetM = raw.match(/\btarget\s*[:=]?\s*(\d{2,3})\b/i);
    if (revTargetM) {
        revisedTarget = parseInt(revTargetM[1], 10);
        target = revisedTarget;
    } else if (targetM) {
        target = parseInt(targetM[1], 10);
        if (method === 'DLS') revisedTarget = target;
    }

    const redOvM = raw.match(/\b(\d{1,2})\s*overs?\s*(?:game|match|innings|per\s+side)/i);
    if (redOvM) {
        reducedOvers = parseInt(redOvM[1], 10);
    }

    if (!winner && !resultType && !method && !target) return null;

    return {
        type: 'MATCH_RESULT',
        winner,
        margin,
        resultType,
        method,
        target,
        revisedTarget,
        reducedOvers,
        rawText: raw
    };
}

export function isValidPlayerName(name) {
    const s = cleanPlayerName(name);
    if (s.length < 2 || s.length > 36) return false;
    if (isMatchResultOrBannerLine(s)) return false;
    if (/^(batter|batters|batting|bowler|bowlers|bowling|extras|total|did not bat|yet to bat|scorecard|summary|commentary|powerplay|partnerships?|fall of wickets|fow|info|live|squads|overs|highlights|mandatory|cricbuzz fan poll|who will win|move to top|not out|retired hurt|run out|runout|view all|session|session table|poll results|graphs|points|points table|batter 1|batter 2|catch drops|discuss)$/i.test(s)) {
        return false;
    }
    // Reject team-innings pills like "SYT 163-6" or short all-caps team codes alone
    if (/^[A-Z]{2,4}$/.test(s)) return false;
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

export function clusterWordsIntoRows(words = [], visualProfile = {}) {
    if (!Array.isArray(words) || words.length === 0) return [];

    const pill = visualProfile?.floatingPillBox || null;
    const filtered = words.filter(w => {
        if (!w || !String(w.text || '').trim()) return false;
        if (w.nyc < 0.042 || w.nyc > 0.985) return false;
        if (pill && w.nxc >= pill.nx0 && w.nxc <= pill.nx1 && w.nyc >= pill.ny0 && w.nyc <= pill.ny1) {
            return false;
        }
        if (w.color?.tag === 'arrow_accent') return false;
        if (w.nxc > 0.942 && /^[vVyY<>^~\\\/\-_•*]{1,2}$/.test(String(w.text).trim())) return false;
        return true;
    });

    if (filtered.length === 0) return [];

    const heights = filtered.map(w => Math.max(0.006, (w.ny1 - w.ny0))).sort((a, b) => a - b);
    const medH = heights[heights.length >> 1] || 0.015;
    const yTol = Math.max(0.0085, Math.min(0.016, medH * 0.62));

    const sorted = [...filtered].sort((a, b) => a.nyc - b.nyc || a.nx0 - b.nx0);
    const rows = [];

    for (const word of sorted) {
        let bestRow = null;
        let bestDist = Infinity;
        for (let i = rows.length - 1; i >= Math.max(0, rows.length - 4); i--) {
            const d = Math.abs(word.nyc - rows[i].nyc);
            if (d <= yTol && d < bestDist) {
                bestDist = d;
                bestRow = rows[i];
            }
        }
        if (bestRow) {
            bestRow.words.push(word);
            const n = bestRow.words.length;
            bestRow.nyc = bestRow.nyc + (word.nyc - bestRow.nyc) / n;
            bestRow.ny0 = Math.min(bestRow.ny0, word.ny0);
            bestRow.ny1 = Math.max(bestRow.ny1, word.ny1);
        } else {
            rows.push({
                nyc: word.nyc,
                ny0: word.ny0,
                ny1: word.ny1,
                words: [word]
            });
        }
    }

    rows.sort((a, b) => a.nyc - b.nyc);
    rows.forEach(row => {
        row.words.sort((a, b) => a.nx0 - b.nx0);
        row.text = row.words.map(w => w.text).join(' ').replace(/\s+/g, ' ').trim();
    });
    return rows;
}

/**
 * Classifies a screenshot into one or more of the 8 dedicated screenshot profiles.
 */
export function classifyScreenshotProfile(rows = [], visualProfile = {}) {
    const fullText = rows.map(r => r.text).join('\n');
    const low = fullText.toLowerCase();
    const detectedProfiles = new Set();

    const hasSessionHdr = /\bsession\s+table\b/i.test(low) || (/\bsession\b/i.test(low) && /\bmin\b/i.test(low) && /\bmax\b/i.test(low) && /\bpass\b/i.test(low));
    const hasSessionRows = rows.some(r => /^\d{1,2}\s*overs?\b/i.test(r.text));
    if (hasSessionHdr || (hasSessionRows && visualProfile?.hasSessionPassColors)) {
        detectedProfiles.add(SCREENSHOT_PROFILES.SESSION_TABLE);
        detectedProfiles.add(SCREENSHOT_PROFILES.MATCH_SUMMARY);
    }

    if (/\bbatter\b/i.test(low) && (/\br\b/i.test(low) && /\bsr\b/i.test(low))) {
        detectedProfiles.add(SCREENSHOT_PROFILES.BATTING_SCORECARD);
    }
    if (/\bbowler\b/i.test(low) && (/\bo\b|\b0\b/i.test(low)) && (/\beco\b|\ber\b|\becon\b/i.test(low))) {
        detectedProfiles.add(SCREENSHOT_PROFILES.BOWLING_SCORECARD);
    }
    if (/\bfall\s+of\s+wickets\b/i.test(low) || rows.some(r => parseFallOfWicketRow(r, { provider: visualProfile?.provider }))) {
        detectedProfiles.add(SCREENSHOT_PROFILES.FALL_OF_WICKETS);
    }
    if (/\bcommentary\b/i.test(low) && rows.filter(r => /^\d{1,2}\.[0-6]\b/.test(r.text)).length >= 2) {
        detectedProfiles.add(SCREENSHOT_PROFILES.BALL_BY_BALL_COMMENTARY);
    }
    if (parseMatchResult(fullText)) {
        detectedProfiles.add(SCREENSHOT_PROFILES.MATCH_RESULT);
    }
    if (/\b(extras|total|powerplay|partnerships?)\b/i.test(low)) {
        detectedProfiles.add(SCREENSHOT_PROFILES.INNINGS_STATISTICS);
    }

    const list = [...detectedProfiles];
    let primary = SCREENSHOT_PROFILES.INNINGS_STATISTICS;
    if (detectedProfiles.has(SCREENSHOT_PROFILES.SESSION_TABLE)) primary = SCREENSHOT_PROFILES.SESSION_TABLE;
    else if (detectedProfiles.has(SCREENSHOT_PROFILES.FALL_OF_WICKETS) && !detectedProfiles.has(SCREENSHOT_PROFILES.BATTING_SCORECARD) && !detectedProfiles.has(SCREENSHOT_PROFILES.BOWLING_SCORECARD)) {
        primary = SCREENSHOT_PROFILES.FALL_OF_WICKETS;
    } else if (detectedProfiles.has(SCREENSHOT_PROFILES.BATTING_SCORECARD)) primary = SCREENSHOT_PROFILES.BATTING_SCORECARD;
    else if (detectedProfiles.has(SCREENSHOT_PROFILES.BOWLING_SCORECARD)) primary = SCREENSHOT_PROFILES.BOWLING_SCORECARD;
    else if (detectedProfiles.has(SCREENSHOT_PROFILES.BALL_BY_BALL_COMMENTARY)) primary = SCREENSHOT_PROFILES.BALL_BY_BALL_COMMENTARY;
    else if (detectedProfiles.has(SCREENSHOT_PROFILES.MATCH_RESULT)) primary = SCREENSHOT_PROFILES.MATCH_RESULT;

    return { primary, profiles: list };
}

export function detectHeaderColumnAnchors(row) {
    const low = row.text.toLowerCase();

    // CREX Session Table Header: Session | Min | Max | Open | Pass
    if (/\bsession\b/i.test(low) && (/\bpass\b/i.test(low) || (/\bmin\b/i.test(low) && /\bmax\b/i.test(low)))) {
        const cols = {};
        for (const w of row.words) {
            const t = w.text.trim().toLowerCase().replace(/[^a-z]/g, '');
            if (t === 'min') cols.min = w.nxc;
            else if (t === 'max') cols.max = w.nxc;
            else if (t === 'open') cols.open = w.nxc;
            else if (t === 'pass') cols.pass = w.nxc;
        }
        return { kind: 'session_table', cols };
    }
    if (/^session\s+table\b/i.test(low)) {
        return { kind: 'session_table', cols: {} };
    }

    // Batting Header: Batter | R | B | 4s | 6s | SR
    if (/\bbatter\b/i.test(low) && (/\br\b/i.test(low) || /\bsr\b/i.test(low)) && !/\bbatter\s+1\b/i.test(low)) {
        const cols = {};
        for (const w of row.words) {
            const t = w.text.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            if (w.nxc < 0.42) continue;
            if (t === 'r' && !cols.r) cols.r = w.nxc;
            else if (t === 'b' && !cols.b) cols.b = w.nxc;
            else if ((t === '4s' || t === '45' || t === '4') && !cols.fours) cols.fours = w.nxc;
            else if ((t === '6s' || t === '65' || t === '6') && !cols.sixes) cols.sixes = w.nxc;
            else if ((t === 'sr' || t === '5r') && !cols.sr) cols.sr = w.nxc;
        }
        return { kind: 'batting', cols };
    }

    // Bowling Header: Bowler | O | M | R | W | ER / Eco / Econ
    if (/\bbowler\b/i.test(low) && (/\bo\b|\b0\b/i.test(low) || /\ber\b|\becon\b|\beco\b|\bw\b/i.test(low))) {
        const cols = {};
        for (const w of row.words) {
            const t = w.text.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            if (w.nxc < 0.42) continue;
            if ((t === 'o' || t === '0') && !cols.o) cols.o = w.nxc;
            else if (t === 'm' && !cols.m) cols.m = w.nxc;
            else if (t === 'r' && !cols.r) cols.r = w.nxc;
            else if (t === 'w' && !cols.w) cols.w = w.nxc;
            else if ((t === 'er' || t === 'econ' || t === 'eco') && !cols.er) cols.er = w.nxc;
        }
        return { kind: 'bowling', cols };
    }

    // Fall of Wickets Header (both Cricbuzz "Fall of Wickets | Score | Over" & CREX "FALL OF WICKETS" + "Batter | Score | Over")
    if (/\bfall\s+of\s+wickets\b/i.test(low) || (/\bbatter\b/i.test(low) && /\bscore\b/i.test(low) && /\bover\b/i.test(low))) {
        const cols = {};
        for (const w of row.words) {
            const t = w.text.trim().toLowerCase().replace(/[^a-z]/g, '');
            if (t === 'score') cols.score = w.nxc;
            else if (t === 'over' || t === 'overs') cols.over = w.nxc;
        }
        return { kind: 'fow', cols };
    }

    if (/^bowling$/i.test(low)) return { kind: 'bowling', cols: {} };
    if (/^powerplay\b/i.test(low)) return { kind: 'powerplay', cols: {} };
    if (/^partnerships?\b/i.test(low) || (/\bbatter\s+1\b/i.test(low) && /\bbatter\s+2\b/i.test(low))) return { kind: 'partnerships', cols: {} };
    if (/^(cricbuzz\s+fan\s+poll|poll\s+results|who\s+will\s+win)/i.test(low)) return { kind: 'fan_poll', cols: {} };
    if (/^(did\s+not\s+bat|yet\s+to\s+bat)\b/i.test(low)) return { kind: 'did_not_bat', cols: {} };

    return null;
}

export function mapNumericWordsToColumns(rowWords, colCenters, maxTolerance = 0.062) {
    const assigned = {};
    const colKeys = Object.keys(colCenters);

    const numericWords = [];
    for (const w of rowWords) {
        if (w.nxc < 0.43) continue;
        const cleaned = cleanNumericToken(w.text);
        if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) continue;
        if (/^[A-Za-z]{2,}$/.test(w.text.trim()) && !/^[oOlI|]+$/.test(w.text.trim())) continue;
        numericWords.push({
            raw: w.text,
            cleaned,
            val: parseFloat(cleaned),
            nxc: w.nxc,
            nx0: w.nx0,
            nx1: w.nx1,
            conf: w.conf ?? 80,
            color: w.color
        });
    }

    for (const tok of numericWords) {
        let bestCol = null;
        let bestDist = Infinity;
        for (const ck of colKeys) {
            const d = Math.abs(tok.nxc - colCenters[ck]);
            if (d < bestDist && d <= maxTolerance) {
                bestDist = d;
                bestCol = ck;
            }
        }
        if (bestCol) {
            if (!assigned[bestCol] || bestDist < assigned[bestCol].dist) {
                assigned[bestCol] = { ...tok, dist: bestDist };
            }
        }
    }
    return assigned;
}

export function parseDismissalLineText(rawText) {
    const raw = String(rawText || '').trim();
    const low = raw.toLowerCase();
    if (!low) return null;

    if (/\bnot\s*out\b/i.test(low) || /^batting$/i.test(low)) {
        return { dismissalMode: 'not_out', status: 'not_out', bowler: '', dismissalText: 'not out' };
    }
    if (/\bretired\s*hurt\b/i.test(low)) {
        return { dismissalMode: 'retired_hurt', status: 'retired_hurt', bowler: '', dismissalText: 'retired hurt' };
    }
    if (/\brun\s*out\b/i.test(low) || /\brunout\b/i.test(low)) {
        return { dismissalMode: 'run_out', status: 'out', runOut: true, bowler: '', dismissalText: raw };
    }
    const cbMatch = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z .'-]{2,35})/i);
    if (cbMatch) {
        return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cbMatch[1]), dismissalText: raw };
    }
    const cMatch = raw.match(/\bc\s+[A-Za-z .'-]{1,35}?\s+b\s+([A-Za-z .'-]{2,35})/i);
    if (cMatch) {
        return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cMatch[1]), dismissalText: raw };
    }
    const bMatch = raw.match(/(?:^|\b)(?:lbw\s+)?(?:st\s+[A-Za-z .'-]{1,35}?\s+)?b\s+([A-Za-z .'-]{2,35})/i);
    if (bMatch) {
        return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(bMatch[1]), dismissalText: raw };
    }
    if (/^(hit\s*wicket|handled|obstructing)/i.test(low)) {
        return { dismissalMode: 'out', status: 'out', bowler: '', dismissalText: raw };
    }
    return null;
}

export function isLikelyDismissalRow(row, provider = 'cricbuzz-dark') {
    const low = row.text.trim().toLowerCase();
    if (!low) return false;
    if (/^(not\s*out|batting|retired\s*hurt|retired\s*out|run\s*out|runout|lbw\b|b\s+|c\s+|st\s+|hit\s*wicket)/i.test(low)) {
        return true;
    }
    const hasRightStats = row.words.some(w => w.nxc > 0.48 && /^\d+(\.\d+)?$/.test(cleanNumericToken(w.text)));
    if (!hasRightStats) {
        const leftWords = row.words.filter(w => w.nxc < 0.52);
        const amberCnt = leftWords.filter(w => w.color?.tag === 'dismissal_amber').length;
        const mutedCnt = leftWords.filter(w => w.color?.tag === 'dismissal_muted').length;
        const blueCnt = leftWords.filter(w => w.color?.tag === 'player_link_blue').length;
        if (provider === 'crex-light' && amberCnt > 0) return true;
        if (blueCnt === 0 && mutedCnt > 0 && /\bb\s+[A-Za-z]{2,}/i.test(row.text)) return true;
    }
    return false;
}

/**
 * Extracts CREX dual-innings scoreboard pill totals (e.g. "SYT 163-6 (17.0)" & "SYS 163-7 (17.0)")
 * from top header rows (nyc < 0.38) cleanly separated as INNINGS_SCORE objects.
 */
function extractTopInningsScorePills(rows) {
    const inningsScores = {}; // 1 -> { team, runs, wkts, overs }, 2 -> ...
    for (const row of rows) {
        if (row.nyc > 0.40) break;
        const txt = row.text;
        // Pattern 1: Dual pills on same line: "SYT 163-6 (17.0)  SYS 163-7 (17.0)"
        const dual = [...txt.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,18}(?:\s+[A-Za-z]{2,14})?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/g)];
        if (dual.length >= 2) {
            [0, 1].forEach(idx => {
                const m = dual[idx];
                if (!isMatchResultOrBannerLine(m[1])) {
                    inningsScores[idx + 1] = {
                        type: 'INNINGS_SCORE',
                        inningsNumber: idx + 1,
                        team: cleanPlayerName(m[1]),
                        totalRuns: parseInt(m[2], 10),
                        wickets: parseInt(m[3], 10),
                        overs: parseCricketOverBall(m[4])?.over || m[4]
                    };
                }
            });
            continue;
        }
        // Pattern 2: CREX top score banner: "163-6 (17.0)" on left and "(17.0) 163-7" on right
        const leftRightM = txt.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\).*?\(\s*(\d{1,2}\.[0-6])\s*\)\s*(\d{1,3})\s*[-\/]\s*(\d{1,2})/);
        if (leftRightM) {
            if (!inningsScores[1]) {
                inningsScores[1] = {
                    type: 'INNINGS_SCORE',
                    inningsNumber: 1,
                    team: null,
                    totalRuns: parseInt(leftRightM[1], 10),
                    wickets: parseInt(leftRightM[2], 10),
                    overs: parseCricketOverBall(leftRightM[3])?.over || leftRightM[3]
                };
            }
            if (!inningsScores[2]) {
                inningsScores[2] = {
                    type: 'INNINGS_SCORE',
                    inningsNumber: 2,
                    team: null,
                    totalRuns: parseInt(leftRightM[5], 10),
                    wickets: parseInt(leftRightM[6], 10),
                    overs: parseCricketOverBall(leftRightM[4])?.over || leftRightM[4]
                };
            }
        }
    }
    return inningsScores;
}

export function extractStructuredScorecardFromLayout(words, visualProfile, layoutStore, options = {}) {
    const scanMode = options.scanMode || 'auto';
    const provider = visualProfile?.provider || 'cricbuzz-dark';
    const aspectBucket = visualProfile?.aspectBucket || 'tall_20_9';
    const layout = layoutStore
        ? layoutStore.getLayout(provider, aspectBucket)
        : (CANONICAL_LAYOUT_PRIORS[provider] || CANONICAL_LAYOUT_PRIORS['generic-dark']);

    const rows = clusterWordsIntoRows(words, visualProfile);
    const screenClassification = classifyScreenshotProfile(rows, visualProfile);
    const inningsScoreHeader = extractTopInningsScorePills(rows);

    const batters = [];
    const bowlers = [];
    const fow = [];
    const powerplay = [];
    const didNotBat = [];
    const teamTotals = [];
    const sessionTablesByInnings = { 1: [], 2: [] };
    const sessionTeamLabels = { 1: null, 2: null };

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';

    let activeSection = scanMode === 'bowl' ? 'bowling' : 'preamble';
    let currentSessionInnings = 1;
    let activeBatCols = { ...layout.batCols };
    let activeBowlCols = { ...layout.bowlCols };
    let activeFowCols = { ...layout.fowCols };
    let activeSessionCols = { ...layout.sessionCols };
    let pendingBatter = null;
    let headerCalibrationEvents = 0;

    // Detected active innings from CREX highlighted blue pill (or explicit user option)
    const detectedActiveInnings = visualProfile?.activeInnings || options.targetInnings || null;

    // Seed totalMeta for the active innings from top score pills if present
    if (detectedActiveInnings && inningsScoreHeader[detectedActiveInnings]) {
        const sc = inningsScoreHeader[detectedActiveInnings];
        totalMeta = {
            runs: sc.totalRuns,
            wkts: sc.wickets,
            overs: parseFloat(sc.overs),
            oversStr: sc.overs,
            team: sc.team
        };
    }

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        const txt = row.text;
        const low = txt.toLowerCase();

        // 1. Skip app navigation chrome (Summary | Scorecard | Graphs | Points | Commentary)
        if (row.nyc < 0.14 && /\b(info|live|scorecard|squads|overs|commentary|summary|graphs|points)\b/i.test(low)) {
            continue;
        }

        // 2. Skip CREX top innings switcher pill row (already captured in inningsScoreHeader!)
        if (row.nyc >= 0.24 && row.nyc <= 0.37 && row.words.some(w => w.color?.tag === 'innings_pill_active')) {
            continue;
        }

        // 3. Dedicated MATCH_RESULT separation — NEVER falls through to player/session parsers!
        if (isMatchResultOrBannerLine(txt)) {
            const parsedRes = parseMatchResult(txt);
            if (parsedRes) {
                matchResult = matchResult
                    ? { ...matchResult, ...Object.fromEntries(Object.entries(parsedRes).filter(([, v]) => v !== null)) }
                    : parsedRes;
            }
            if (row.nyc < 0.28) {
                matchResultText = matchResultText ? `${matchResultText} ${txt}` : txt;
            }
            continue;
        }

        // 4. CREX Session Table innings sub-headers: "SYT - 1st Inn", "SYS - 2nd Inn", "GG - 1st Inn", "DC - 2nd Inn"
        const sessInnHdr = txt.match(/([A-Za-z][A-Za-z0-9 .'-]{1,22})?\s*[-–]?\s*\b(1st|2nd)\s+inn(?:ings?)?\b/i);
        if (sessInnHdr && (activeSection === 'session_table' || screenClassification.profiles.includes(SCREENSHOT_PROFILES.SESSION_TABLE))) {
            const innNum = sessInnHdr[2].toLowerCase().startsWith('2') ? 2 : 1;
            currentSessionInnings = innNum;
            if (sessInnHdr[1] && sessInnHdr[1].trim().length >= 2) {
                sessionTeamLabels[innNum] = cleanPlayerName(sessInnHdr[1]);
            }
            activeSection = 'session_table';
            continue;
        }

        // 5. Team innings header bar (Cricbuzz style e.g. "Sydney Thunder 163-6 (17.0)")
        const tmMatch = txt.match(/^([A-Za-z][A-Za-z .'-]{2,32}?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/i);
        if (tmMatch && !/^total\b/i.test(low)) {
            const tName = cleanPlayerName(tmMatch[1]);
            if (!isMatchResultOrBannerLine(tName)) {
                const ovObj = parseCricketOverBall(tmMatch[4]);
                const tEntry = {
                    team: tName,
                    runs: parseInt(tmMatch[2], 10),
                    wkts: parseInt(tmMatch[3], 10),
                    overs: parseFloat(ovObj?.over || tmMatch[4]),
                    oversStr: ovObj?.over || tmMatch[4],
                    nyc: row.nyc
                };
                teamTotals.push(tEntry);
                if (!totalMeta || row.nyc > 0.18) {
                    totalMeta = { runs: tEntry.runs, wkts: tEntry.wkts, overs: tEntry.overs, oversStr: tEntry.oversStr, team: tEntry.team };
                }
            }
            continue;
        }

        // 6. Table & Section Headers
        const hdr = detectHeaderColumnAnchors(row);
        if (hdr) {
            pendingBatter = null;
            if (hdr.kind === 'session_table') {
                activeSection = 'session_table';
                if (Object.keys(hdr.cols).length >= 2) {
                    activeSessionCols = { ...activeSessionCols, ...hdr.cols };
                    headerCalibrationEvents++;
                    if (layoutStore) layoutStore.updateCalibration(provider, aspectBucket, 'session', hdr.cols);
                }
                continue;
            }
            if (hdr.kind === 'batting') {
                activeSection = 'batting';
                if (Object.keys(hdr.cols).length >= 3) {
                    activeBatCols = { ...activeBatCols, ...hdr.cols };
                    headerCalibrationEvents++;
                    if (layoutStore) layoutStore.updateCalibration(provider, aspectBucket, 'bat', hdr.cols);
                }
                continue;
            }
            if (hdr.kind === 'bowling') {
                activeSection = 'bowling';
                if (Object.keys(hdr.cols).length >= 3) {
                    activeBowlCols = { ...activeBowlCols, ...hdr.cols };
                    headerCalibrationEvents++;
                    if (layoutStore) layoutStore.updateCalibration(provider, aspectBucket, 'bowl', hdr.cols);
                }
                continue;
            }
            if (hdr.kind === 'fow') {
                activeSection = 'fow';
                if (Object.keys(hdr.cols).length >= 2) {
                    activeFowCols = { ...activeFowCols, ...hdr.cols };
                    headerCalibrationEvents++;
                    if (layoutStore) layoutStore.updateCalibration(provider, aspectBucket, 'fow', hdr.cols);
                }
                continue;
            }
            activeSection = hdr.kind;
            continue;
        }

        // 7. Extras Row (both Cricbuzz "Extras 6 b 0..." and CREX "Extras: 0")
        if (/^extras\b/i.test(low)) {
            pendingBatter = null;
            const em = txt.match(/extras[:\s]*(\d{1,3})\b/i);
            if (em) {
                const extTotal = parseInt(em[1], 10);
                const bM = txt.match(/\bb\s*(\d+)|(\d+)\s*b\b/i);
                const lbM = txt.match(/\blb\s*(\d+)|(\d+)\s*lb\b/i);
                const wM = txt.match(/\b(?:w|wd)\s*(\d+)|(\d+)\s*(?:w|wd)\b/i);
                const nbM = txt.match(/\bnb\s*(\d+)|(\d+)\s*nb\b/i);
                const pM = txt.match(/\bp\s*(\d+)|(\d+)\s*p\b/i);
                extras = {
                    total: extTotal,
                    b: parseInt(bM?.[1] || bM?.[2] || '0', 10) || 0,
                    lb: parseInt(lbM?.[1] || lbM?.[2] || '0', 10) || 0,
                    w: parseInt(wM?.[1] || wM?.[2] || '0', 10) || 0,
                    nb: parseInt(nbM?.[1] || nbM?.[2] || '0', 10) || 0,
                    p: parseInt(pM?.[1] || pM?.[2] || '0', 10) || 0
                };
            }
            continue;
        }

        // 8. Total Row
        if (/^total\b/i.test(low)) {
            pendingBatter = null;
            const totM = txt.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/);
            if (totM) {
                const ovObj = parseCricketOverBall(totM[3]);
                totalMeta = {
                    ...(totalMeta || {}),
                    runs: parseInt(totM[1], 10),
                    wkts: parseInt(totM[2], 10),
                    overs: parseFloat(ovObj?.over || totM[3]),
                    oversStr: ovObj?.over || totM[3]
                };
            }
            continue;
        }

        // 9. Isolated Non-Scorecard Sections
        if (activeSection === 'fan_poll' || activeSection === 'partnerships') {
            continue;
        }

        if (activeSection === 'did_not_bat') {
            // In CREX Dark, Did Not Bat has cards with "SR: 113.36" underneath player names
            if (/^sr[:\s]/i.test(low)) continue;
            const parts = txt.split(',').map(cleanPlayerName).filter(isValidPlayerName);
            didNotBat.push(...parts);
            continue;
        }

        if (activeSection === 'powerplay') {
            const pm = txt.match(/\b(mandatory|batting|bowling|powerplay)\b.*?(\d{1,2}\.\d\s*[-–]\s*\d{1,2}\.\d)\s+(\d{1,3})\b/i);
            if (pm) {
                powerplay.push({ type: pm[1], oversRange: pm[2].replace(/\s+/g, ''), runs: parseInt(pm[3], 10) });
            }
            continue;
        }

        // 10. CREX Session Table Rows (strictly separated into 1st Inn vs 2nd Inn!)
        if (activeSection === 'session_table' || /^\d{1,2}\s*overs?\b/i.test(low)) {
            const sessRow = parseCrexSessionRow(row, activeSessionCols);
            if (sessRow) {
                // If we already recorded this exact over in 1st Inn (e.g. a second "6 Overs" row appears after "17 Overs"),
                // auto-advance to 2nd Inn even if the "SYS - 2nd Inn" sub-header was clipped!
                if (currentSessionInnings === 1 && sessionTablesByInnings[1].some(r => r.over >= sessRow.over)) {
                    currentSessionInnings = 2;
                }
                sessionTablesByInnings[currentSessionInnings].push(sessRow);
                activeSection = 'session_table';
                continue;
            }
            if (activeSection === 'session_table') continue;
        }

        // 11. Fall of Wickets Rows (delegated to dedicated ocr-fow-engine.js — handles 0.4, .6, 1-8, 8-1!)
        if (activeSection === 'fow' || activeSection === 'preamble') {
            const fowEv = parseFallOfWicketRow(row, { provider });
            if (fowEv) {
                fow.push(fowEv);
                activeSection = 'fow';
                continue;
            }
            if (activeSection === 'fow') continue;
        }

        // 12. Dismissal Sub-Line Under Active Batter (including CREX Dark blue "Not out"!)
        if ((activeSection === 'batting' || activeSection === 'preamble') && pendingBatter) {
            const isDism = isLikelyDismissalRow(row, provider);
            const isWrappedTail = pendingBatter._awaitingTail &&
                !row.words.some(w => w.nxc > 0.45 && /^\d+(\.\d+)?$/.test(cleanNumericToken(w.text))) &&
                row.words.every(w => w.nxc < 0.48) &&
                /^[A-Za-z .')\/-]{2,28}$/.test(txt);

            if (isDism || isWrappedTail) {
                const combined = isWrappedTail
                    ? `${pendingBatter.dismissalText || ''} ${txt}`.trim()
                    : txt;
                const info = parseDismissalLineText(combined);
                if (info) {
                    pendingBatter.dismissalMode = info.dismissalMode;
                    pendingBatter.status = info.status;
                    if (info.runOut) pendingBatter.runOut = true;
                    if (info.dismissalMode === 'retired_hurt') pendingBatter.retiredHurt = true;
                    pendingBatter.dismissalText = info.dismissalText;
                    if (info.bowler) pendingBatter.dismissedBy = info.bowler;
                    pendingBatter._awaitingTail = (
                        (/\bb\s+[A-Za-z]+$/i.test(combined) && !/\)/.test(combined)) ||
                        (/\brun\s*out\b/i.test(combined) && combined.includes('(') && !combined.includes(')'))
                    );
                } else if (isWrappedTail) {
                    pendingBatter.dismissalText = combined;
                    pendingBatter._awaitingTail = false;
                }
                continue;
            }
        }

        // 13. Batting / Bowling Row Coordinate Extraction
        const leftNameWords = row.words.filter(w => w.nxc < layout.nameMaxX);
        const rightStatWords = row.words.filter(w => w.nxc >= 0.44 && w.nxc <= layout.chevronMinX);
        if (leftNameWords.length === 0 || rightStatWords.length < 3) continue;

        // Block Partnerships rows even if header was scrolled off
        const rightBlueWords = row.words.filter(w => w.nxc > 0.62 && w.color?.tag === 'player_link_blue');
        if (rightBlueWords.length >= 1) continue;
        if (/\d+\(\d+\)/.test(txt)) continue;

        const blueLeftWords = leftNameWords.filter(w => w.color?.tag === 'player_link_blue');
        const nameSourceWords = (blueLeftWords.length > 0 && (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light'))
            ? blueLeftWords
            : leftNameWords.filter(w => !/^\d+(\.\d+)?$/.test(w.text.trim()));
        const candidateName = cleanPlayerName(nameSourceWords.map(w => w.text).join(' '));
        if (!isValidPlayerName(candidateName)) continue;

        let rowSection = activeSection;
        if (rowSection === 'preamble') {
            const batTest = mapNumericWordsToColumns(rightStatWords, activeBatCols, 0.062);
            const bowlTest = mapNumericWordsToColumns(rightStatWords, activeBowlCols, 0.062);
            const batHits = ['r', 'b', 'fours', 'sixes', 'sr'].filter(k => batTest[k]).length;
            const bowlHits = ['o', 'm', 'r', 'w', 'er'].filter(k => bowlTest[k]).length;

            const oVal = bowlTest.o?.val;
            const mVal = bowlTest.m?.val;
            const wVal = bowlTest.w?.val;
            const erVal = bowlTest.er?.val;
            const srVal = batTest.sr?.val;

            if (scanMode === 'bowl') rowSection = 'bowling';
            else if (scanMode === 'bat') rowSection = 'batting';
            else if (
                bowlHits >= 4 &&
                oVal !== undefined && oVal > 0 && oVal <= 20 &&
                (mVal === undefined || mVal <= 5) &&
                wVal !== undefined && wVal <= 10 &&
                erVal !== undefined && erVal <= 36 &&
                (srVal === undefined || srVal < 36)
            ) {
                rowSection = 'bowling';
            } else if (batHits >= 4) {
                rowSection = 'batting';
            } else {
                continue;
            }
        }

        if (rowSection === 'batting' && scanMode !== 'bowl') {
            const cols = mapNumericWordsToColumns(rightStatWords, activeBatCols, 0.062);
            const r = cols.r ? Math.round(cols.r.val) : null;
            const b = cols.b ? Math.round(cols.b.val) : null;
            const fours = cols.fours ? Math.round(cols.fours.val) : 0;
            const sixes = cols.sixes ? Math.round(cols.sixes.val) : 0;
            const sr = cols.sr ? cols.sr.val : null;

            if (r !== null && b !== null && r <= 400 && b <= 400 && fours <= 70 && sixes <= 50) {
                const hasCrexNotOutBar = Array.isArray(visualProfile?.crexNotOutBars) &&
                    visualProfile.crexNotOutBars.some(bar => Math.abs(bar.nyc - row.nyc) <= 0.025);

                const batEntry = {
                    type: 'BATTING_ROW',
                    name: candidateName,
                    r,
                    b,
                    fours,
                    sixes,
                    ocrSr: sr,
                    dismissalMode: hasCrexNotOutBar ? 'not_out' : 'out',
                    status: hasCrexNotOutBar ? 'not_out' : 'out',
                    dismissalText: hasCrexNotOutBar ? 'not out' : '',
                    dismissedBy: '',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings,
                    colorVerified: blueLeftWords.length > 0 || hasCrexNotOutBar,
                    confidence: Math.round(
                        rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length)
                    )
                };
                batters.push(batEntry);
                pendingBatter = batEntry;
            }
        } else if (rowSection === 'bowling' && scanMode !== 'bat') {
            const cols = mapNumericWordsToColumns(rightStatWords, activeBowlCols, 0.062);
            const o = cols.o ? cols.o.val : null;
            const m = cols.m ? Math.round(cols.m.val) : 0;
            const r = cols.r ? Math.round(cols.r.val) : null;
            const w = cols.w ? Math.round(cols.w.val) : null;
            const er = cols.er ? cols.er.val : null;

            if (o !== null && r !== null && w !== null && o >= 0 && o <= 50 && w <= 10) {
                bowlers.push({
                    type: 'BOWLING_ROW',
                    name: candidateName,
                    o,
                    m,
                    r,
                    w,
                    ocrEr: er,
                    bowlType: 'pace',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings,
                    colorVerified: blueLeftWords.length > 0,
                    confidence: Math.round(
                        rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length)
                    )
                });
            }
        }
    }

    // If commentary screen detected and FOW table wasn't present, extract validated wickets from commentary!
    if (fow.length === 0 && screenClassification.profiles.includes(SCREENSHOT_PROFILES.BALL_BY_BALL_COMMENTARY)) {
        const commWkts = extractWicketsFromCommentary(rows);
        fow.push(...commWkts);
    }

    batters.forEach(b => { delete b._awaitingTail; });

    return {
        provider,
        theme: visualProfile?.theme || 'dark',
        aspectBucket,
        screenClassification,
        activeInnings: detectedActiveInnings,
        inningsScoreHeader,
        calibratedHeaders: headerCalibrationEvents,
        activeBatCols,
        activeBowlCols,
        activeSessionCols,
        matchResult,
        matchResultText,
        teamTotals,
        totalMeta,
        extras,
        didNotBat,
        batters,
        bowlers,
        fow,
        powerplay,
        sessionTablesByInnings,
        sessionTeamLabels
    };
}
