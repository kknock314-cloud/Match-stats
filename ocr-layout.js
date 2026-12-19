/**
 * PitchStats Pro V95 — Intelligent Layout Detection, Coordinate Mapping & Persistent Layout Memory
 * Solves column shifts, mixed player names/numbers, and scrolled-screenshot alignment algorithmically.
 */

const LAYOUT_MEM_KEY = 'pitchstats_ocr_layout_memory_v95';
const IDB_NAME = 'PitchStatsOcrLayoutDB';
const IDB_STORE = 'layouts';

// Empirically calibrated column X-center priors (normalized 0..1 of image width)
// Measured directly across Cricbuzz Dark, Cricbuzz Light, and CREX Light screenshots
export const CANONICAL_LAYOUT_PRIORS = {
    'cricbuzz-dark': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.518, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 }
    },
    'cricbuzz-light': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.515, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 }
    },
    'crex-light': {
        nameMaxX: 0.445,
        chevronMinX: 0.985,
        batCols: { r: 0.482, b: 0.580, fours: 0.676, sixes: 0.773, sr: 0.889 },
        bowlCols: { o: 0.482, m: 0.579, r: 0.675, w: 0.775, er: 0.885 },
        fowCols: { score: 0.656, over: 0.867 }
    },
    'generic-dark': {
        nameMaxX: 0.465,
        chevronMinX: 0.955,
        batCols: { r: 0.515, b: 0.615, fours: 0.700, sixes: 0.778, sr: 0.898 },
        bowlCols: { o: 0.515, m: 0.615, r: 0.712, w: 0.802, er: 0.898 },
        fowCols: { score: 0.705, over: 0.895 }
    },
    'generic-light': {
        nameMaxX: 0.465,
        chevronMinX: 0.955,
        batCols: { r: 0.510, b: 0.610, fours: 0.695, sixes: 0.776, sr: 0.895 },
        bowlCols: { o: 0.510, m: 0.610, r: 0.708, w: 0.800, er: 0.895 },
        fowCols: { score: 0.700, over: 0.890 }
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
                if (parsed && typeof parsed === 'object') {
                    this.memCache = parsed;
                }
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
                    if (!db.objectStoreNames.contains(IDB_STORE)) {
                        db.createObjectStore(IDB_STORE);
                    }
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
            calibrated: true,
            samples: saved.samples || 1
        };
    }

    updateCalibration(provider, aspectBucket, tableKind, detectedCols) {
        if (!detectedCols || typeof detectedCols !== 'object') return;
        const key = this.getLayoutKey(provider, aspectBucket);
        const current = this.getLayout(provider, aspectBucket);
        const alpha = current.samples > 0 ? 0.35 : 0.70;

        const targetField = tableKind === 'bat' ? 'batCols' : (tableKind === 'bowl' ? 'bowlCols' : 'fowCols');
        const merged = { ...current[targetField] };
        for (const [colKey, val] of Object.entries(detectedCols)) {
            if (typeof val === 'number' && val > 0.35 && val < 0.98) {
                merged[colKey] = Number(((1 - alpha) * (merged[colKey] ?? val) + alpha * val).toFixed(4));
            }
        }
        const nextEntry = {
            nameMaxX: current.nameMaxX,
            chevronMinX: current.chevronMinX,
            batCols: targetField === 'batCols' ? merged : current.batCols,
            bowlCols: targetField === 'bowlCols' ? merged : current.bowlCols,
            fowCols: targetField === 'fowCols' ? merged : current.fowCols,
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
        .replace(/[→←•*<>«»✓✔]+/g, '')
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

export function isValidPlayerName(name) {
    const s = cleanPlayerName(name);
    if (s.length < 2 || s.length > 36) return false;
    if (/^(batter|batters|batting|bowler|bowlers|bowling|extras|total|did not bat|yet to bat|scorecard|summary|commentary|powerplay|partnerships?|fall of wickets|fow|info|live|squads|overs|highlights|mandatory|cricbuzz fan poll|who will win|move to top|not out|retired hurt|run out|runout|view all|session|session table|poll results)$/i.test(s)) {
        return false;
    }
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

/**
 * Groups normalized OCR word tokens into visual horizontal rows using adaptive Y-clustering.
 */
export function clusterWordsIntoRows(words = [], visualProfile = {}) {
    if (!Array.isArray(words) || words.length === 0) return [];

    const pill = visualProfile?.floatingPillBox || null;
    const filtered = words.filter(w => {
        if (!w || !String(w.text || '').trim()) return false;
        // Skip OS status bar & bottom navigation gesture bar
        if (w.nyc < 0.042 || w.nyc > 0.985) return false;
        // Skip Cricbuzz floating "Move to top" dark pill
        if (pill && w.nxc >= pill.nx0 && w.nxc <= pill.nx1 && w.nyc >= pill.ny0 && w.nyc <= pill.ny1) {
            return false;
        }
        // Skip Cricbuzz green/cyan arrow glyphs & lone right-edge dropdown chevrons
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
 * Extracts exact normalized X-column anchors from a table header row (Batter/Bowler/FOW).
 */
export function detectHeaderColumnAnchors(row) {
    const low = row.text.toLowerCase();

    // Batting Header: Batter | R | B | 4s | 6s | SR
    if (/\bbatter\b/i.test(low) && (/\br\b/i.test(low) || /\bsr\b/i.test(low))) {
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

    // Bowling Header: Bowler | O | M | R | W | ER (or Econ)
    if (/\bbowler\b/i.test(low) && (/\bo\b|\b0\b/i.test(low) || /\ber\b|\becon\b|\bw\b/i.test(low))) {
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

    // Fall of Wickets Header: Fall of Wickets | Score | Over
    if (/\bfall\s+of\s+wickets\b/i.test(low) || (/\bfow\b/i.test(low) && /\bover\b/i.test(low))) {
        const cols = {};
        for (const w of row.words) {
            const t = w.text.trim().toLowerCase().replace(/[^a-z]/g, '');
            if (t === 'score') cols.score = w.nxc;
            else if (t === 'over' || t === 'overs') cols.over = w.nxc;
        }
        return { kind: 'fow', cols };
    }

    if (/^powerplay\b/i.test(low)) return { kind: 'powerplay', cols: {} };
    if (/^partnerships?\b/i.test(low)) return { kind: 'partnerships', cols: {} };
    if (/^(cricbuzz\s+fan\s+poll|poll\s+results|who\s+will\s+win)/i.test(low)) return { kind: 'fan_poll', cols: {} };
    if (/^(did\s+not\s+bat|yet\s+to\s+bat)\b/i.test(low)) return { kind: 'did_not_bat', cols: {} };
    if (/^session\s+table\b/i.test(low) || (/\bsession\b/i.test(low) && /\bpass\b/i.test(low))) {
        return { kind: 'session_table', cols: {} };
    }

    return null;
}

/**
 * Maps numeric tokens in a row STRICTLY by normalized X-coordinate to the nearest column slot.
 * Prevents column shifts (e.g. missing Maiden '0' NEVER pulls Runs into Maidens or Wickets into Runs).
 */
export function mapNumericWordsToColumns(rowWords, colCenters, maxTolerance = 0.062) {
    const assigned = {};
    const colKeys = Object.keys(colCenters);

    // Merge adjacent dot-split tokens within the same column (e.g. "133" + ".33" or "8" + "." + "8")
    const numericWords = [];
    for (const w of rowWords) {
        if (w.nxc < 0.43) continue;
        const cleaned = cleanNumericToken(w.text);
        if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) continue;
        // Skip alpha words that accidentally had an 'O' or 'l' converted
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
    // "c & b Bowler" / "c and b Bowler"
    const cbMatch = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z .'-]{2,35})/i);
    if (cbMatch) {
        return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cbMatch[1]), dismissalText: raw };
    }
    // "c Fielder b Bowler"
    const cMatch = raw.match(/\bc\s+[A-Za-z .'-]{2,35}?\s+b\s+([A-Za-z .'-]{2,35})/i);
    if (cMatch) {
        return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cMatch[1]), dismissalText: raw };
    }
    // "lbw b Bowler" / "st Fielder b Bowler" / "b Bowler"
    const bMatch = raw.match(/(?:^|\b)(?:lbw\s+)?(?:st\s+[A-Za-z .'-]{2,35}?\s+)?b\s+([A-Za-z .'-]{2,35})/i);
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
    // Visual RGB/HSV confirmation: CREX amber dismissal line or Cricbuzz muted gray line without right-side stats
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
 * Master Layout & Coordinate Extraction Pipeline for a single screenshot.
 * Input: normalized word boxes (with optional RGB/HSV color profiles) + visualProfile + layoutStore.
 */
export function extractStructuredScorecardFromLayout(words, visualProfile, layoutStore, options = {}) {
    const scanMode = options.scanMode || 'auto';
    const provider = visualProfile?.provider || 'cricbuzz-dark';
    const aspectBucket = visualProfile?.aspectBucket || 'tall_20_9';
    const layout = layoutStore ? layoutStore.getLayout(provider, aspectBucket) : CANONICAL_LAYOUT_PRIORS[provider] || CANONICAL_LAYOUT_PRIORS['generic-dark'];

    const rows = clusterWordsIntoRows(words, visualProfile);

    const batters = [];
    const bowlers = [];
    const fow = [];
    const powerplay = [];
    const sessionPass = {};
    const didNotBat = [];
    const teamTotals = []; // { team, runs, wkts, overs, nyc }
    let extras = null;
    let totalMeta = null;
    let matchResultText = '';

    let activeSection = scanMode === 'bowl' ? 'bowling' : 'preamble';
    let activeBatCols = { ...layout.batCols };
    let activeBowlCols = { ...layout.bowlCols };
    let activeFowCols = { ...layout.fowCols };
    let pendingBatter = null;
    let headerCalibrationEvents = 0;

    // Pre-scan for top match header / team innings banners
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        const txt = row.text;
        const low = txt.toLowerCase();

        // Skip top app navigation tabs (INFO | LIVE | SCORECARD | SQUADS | OVERS)
        if (row.nyc < 0.14 && /\b(info|live|scorecard|squads|overs|commentary|points\s+table)\b/i.test(low)) {
            continue;
        }
        if (/won\s+by\s+\d+|opt\s+to\s+(bat|bowl)|match\s+tied|super\s+over/i.test(low) && row.nyc < 0.25) {
            matchResultText = matchResultText ? `${matchResultText} ${txt}` : txt;
            continue;
        }

        // Team innings header bar e.g. "Sydney Thunder 163-6 (17.0)" or "Gulf Giants 164/10 (20.0)"
        const tmMatch = txt.match(/^([A-Za-z][A-Za-z .'-]{2,32}?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-5])\s*\)/i);
        if (tmMatch && !/^total\b/i.test(low)) {
            const tEntry = {
                team: cleanPlayerName(tmMatch[1]),
                runs: parseInt(tmMatch[2], 10),
                wkts: parseInt(tmMatch[3], 10),
                overs: parseFloat(tmMatch[4]),
                nyc: row.nyc
            };
            teamTotals.push(tEntry);
            if (!totalMeta || row.nyc > 0.18) {
                totalMeta = { runs: tEntry.runs, wkts: tEntry.wkts, overs: tEntry.overs, team: tEntry.team };
            }
            continue;
        }

        // Check section headers
        const hdr = detectHeaderColumnAnchors(row);
        if (hdr) {
            pendingBatter = null;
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
            activeSection = hdr.kind; // powerplay, partnerships, fan_poll, did_not_bat, session_table
            continue;
        }

        // Extras row: "Extras 6 b 0, lb 0, w 5, nb 1, p 0" or "Extras: 2 (0 b, 2 lb, 0 wd, 0 nb, 0 p)"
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

        // Total row: "Total 163-6 (17.0)" or "Total 160-8 (19.1) CRR 8.35"
        if (/^total\b/i.test(low)) {
            pendingBatter = null;
            const totM = txt.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-5])\s*\)/);
            if (totM) {
                totalMeta = {
                    ...(totalMeta || {}),
                    runs: parseInt(totM[1], 10),
                    wkts: parseInt(totM[2], 10),
                    overs: parseFloat(totM[3])
                };
            }
            continue;
        }

        // Isolated non-table sections
        if (activeSection === 'fan_poll' || activeSection === 'partnerships') {
            continue;
        }

        if (activeSection === 'did_not_bat') {
            // Stop did_not_bat if we hit another table implicitly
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

        if (activeSection === 'session_table') {
            const sm = txt.match(/\b(6|10|15|20)\s*overs?\b.*?(\d{2,3})\s*$/i);
            if (sm) {
                sessionPass[parseInt(sm[1], 10)] = parseInt(sm[2], 10);
            }
            continue;
        }

        // Also catch Session Table rows even if header was scrolled off
        const inlineSess = txt.match(/^(6|10|15|20)\s*overs?\b.*?(\d{2,3})\s*$/i);
        if (inlineSess) {
            sessionPass[parseInt(inlineSess[1], 10)] = parseInt(inlineSess[2], 10);
            continue;
        }

        // Fall of Wickets section (or scrolled screenshot starting directly on FOW rows like 1000052949 / 1000052953)
        const fowInlineMatch = txt.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s+(\d{1,2}\.[0-5])\b/);
        const fowAltMatch = txt.match(/^([A-Za-z][A-Za-z .'-]{1,34}?)\s+(\d{1,2})\s*[-\/]\s*(\d{1,3})\s+(\d{1,2}\.[0-5])\b/);
        if (activeSection === 'fow' || (activeSection === 'preamble' && (fowInlineMatch || fowAltMatch))) {
            const mF = fowInlineMatch || fowAltMatch;
            if (mF) {
                const batterNm = cleanPlayerName(mF[1]);
                if (isValidPlayerName(batterNm)) {
                    const nA = parseInt(mF[2], 10);
                    const nB = parseInt(mF[3], 10);
                    // Cricbuzz uses "Score - Wkt" (e.g. 60 - 1, 132 - 5); CREX uses "Wkt - Score" (e.g. 1-34, 5-153)
                    const isWktFirst = (nA <= 10 && nB > 10) || (nA <= 10 && nB >= nA && activeSection !== 'fow' && provider === 'crex-light');
                    fow.push({
                        batter: batterNm,
                        score: isWktFirst ? nB : nA,
                        wktNo: isWktFirst ? nA : nB,
                        over: parseFloat(mF[4]),
                        nyc: row.nyc
                    });
                    activeSection = 'fow';
                    continue;
                }
            }
            if (activeSection === 'fow') continue;
        }

        // Check for dismissal sub-line under an active batter (including wrapped 2-line dismissals)
        if ((activeSection === 'batting' || activeSection === 'preamble') && pendingBatter) {
            const isDism = isLikelyDismissalRow(row, provider);
            const isWrappedTail = pendingBatter._awaitingTail &&
                !row.words.some(w => w.nxc > 0.45 && /^\d+(\.\d+)?$/.test(cleanNumericToken(w.text))) &&
                row.words.every(w => w.nxc < 0.48) &&
                row.words.every(w => w.color?.tag !== 'player_link_blue') &&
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

        // Determine if this row is a Batting row or a Bowling row using Coordinate Column Mapping + RGB/HSV cues
        const leftNameWords = row.words.filter(w => w.nxc < layout.nameMaxX);
        const rightStatWords = row.words.filter(w => w.nxc >= 0.44 && w.nxc <= layout.chevronMinX);
        if (leftNameWords.length === 0 || rightStatWords.length < 3) continue;

        // Avoid Partnership rows if header was missed: Partnerships have blue links on BOTH left AND right!
        const rightBlueWords = row.words.filter(w => w.nxc > 0.62 && w.color?.tag === 'player_link_blue');
        if (rightBlueWords.length >= 1) continue;
        // Avoid rows with parenthesized partnership format like "32(24) 60(43)"
        if (/\d+\(\d+\)/.test(txt)) continue;

        // Extract name strictly from left name column (never mixes with right-side numbers!)
        // In Cricbuzz dark/light, prefer blue link tokens when present on the left
        const blueLeftWords = leftNameWords.filter(w => w.color?.tag === 'player_link_blue');
        const nameSourceWords = (blueLeftWords.length > 0 && (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light'))
            ? blueLeftWords
            : leftNameWords.filter(w => !/^\d+(\.\d+)?$/.test(w.text.trim()));
        const candidateName = cleanPlayerName(nameSourceWords.map(w => w.text).join(' '));
        if (!isValidPlayerName(candidateName)) continue;

        // Decide section when in 'preamble' (scrolled screenshot with no visible header)
        let rowSection = activeSection;
        if (rowSection === 'preamble') {
            // Check coordinate alignment against batting vs bowling column templates
            const batMappedTest = mapNumericWordsToColumns(rightStatWords, activeBatCols, 0.062);
            const bowlMappedTest = mapNumericWordsToColumns(rightStatWords, activeBowlCols, 0.062);
            const batColsHit = ['r', 'b', 'fours', 'sixes', 'sr'].filter(k => batMappedTest[k]).length;
            const bowlColsHit = ['o', 'm', 'r', 'w', 'er'].filter(k => bowlMappedTest[k]).length;

            // Strong bowling signal: decimal over in O col OR ER <= 25 with small integer O <= 20 & M <= 5 & W <= 10
            const oVal = bowlMappedTest.o?.val;
            const mVal = bowlMappedTest.m?.val;
            const wVal = bowlMappedTest.w?.val;
            const erVal = bowlMappedTest.er?.val;
            const srVal = batMappedTest.sr?.val;

            if (scanMode === 'bowl') {
                rowSection = 'bowling';
            } else if (scanMode === 'bat') {
                rowSection = 'batting';
            } else if (
                bowlColsHit >= 4 &&
                oVal !== undefined && oVal > 0 && oVal <= 20 &&
                (mVal === undefined || mVal <= 5) &&
                wVal !== undefined && wVal <= 10 &&
                erVal !== undefined && erVal <= 36 &&
                (srVal === undefined || srVal < 36)
            ) {
                rowSection = 'bowling';
            } else if (batColsHit >= 4) {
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
                // Check CREX left-margin orange vertical not-out bar!
                const hasCrexNotOutBar = Array.isArray(visualProfile?.crexNotOutBars) &&
                    visualProfile.crexNotOutBars.some(bar => Math.abs(bar.nyc - row.nyc) <= 0.025);

                const batEntry = {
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
                    name: candidateName,
                    o,
                    m,
                    r,
                    w,
                    ocrEr: er,
                    bowlType: 'pace',
                    nyc: row.nyc,
                    colorVerified: blueLeftWords.length > 0,
                    confidence: Math.round(
                        rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length)
                    )
                });
            }
        }
    }

    // Clean internal parser flags
    batters.forEach(b => { delete b._awaitingTail; });

    return {
        provider,
        theme: visualProfile?.theme || 'dark',
        aspectBucket,
        calibratedHeaders: headerCalibrationEvents,
        activeBatCols,
        activeBowlCols,
        matchResultText,
        teamTotals,
        totalMeta,
        extras,
        didNotBat,
        batters,
        bowlers,
        fow,
        powerplay,
        sessionPass
    };
}
