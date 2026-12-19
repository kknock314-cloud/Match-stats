/**
 * PitchStats Pro V97 — Page Classifier, Common Header + Trophy Parser,
 * Strict R1 Anti-Contamination, Coordinate Mapping & Stage Logging
 */

import { parseCrexSessionRow, parseCrexSessionInningsHeading } from './ocr-session-engine.js';
import { parseFallOfWicketRow, extractWicketsFromCommentary, parseCricketOverBall } from './ocr-fow-engine.js';

export const PAGE_TYPES = Object.freeze({
    SUMMARY_SESSION: 'summary_session',
    SCORECARD: 'scorecard',
    UNSUPPORTED: 'unsupported_page'
});

// Fractional column fallbacks (reference width 1080px); header-row anchors always take precedence!
export const CANONICAL_LAYOUT_PRIORS = {
    'crex-dark': {
        nameMaxX: 0.455,
        chevronMinX: 0.946,
        batCols: { r: 0.510, b: 0.603, fours: 0.700, sixes: 0.790, sr: 0.895 },
        bowlCols: { o: 0.501, m: 0.592, r: 0.683, w: 0.775, er: 0.895 },
        fowCols: { score: 0.702, over: 0.900 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    },
    'crex-light': {
        nameMaxX: 0.445,
        chevronMinX: 0.985,
        batCols: { r: 0.482, b: 0.580, fours: 0.676, sixes: 0.773, sr: 0.889 },
        bowlCols: { o: 0.482, m: 0.579, r: 0.675, w: 0.775, er: 0.885 },
        fowCols: { score: 0.656, over: 0.867 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    },
    'cricbuzz-dark': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.518, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    },
    'cricbuzz-light': {
        nameMaxX: 0.465,
        chevronMinX: 0.945,
        batCols: { r: 0.515, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    },
    'generic-dark': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.512, b: 0.610, fours: 0.700, sixes: 0.782, sr: 0.896 },
        bowlCols: { o: 0.508, m: 0.605, r: 0.700, w: 0.790, er: 0.896 },
        fowCols: { score: 0.704, over: 0.898 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    },
    'generic-light': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.510, b: 0.610, fours: 0.695, sixes: 0.776, sr: 0.895 },
        bowlCols: { o: 0.510, m: 0.610, r: 0.708, w: 0.800, er: 0.895 },
        fowCols: { score: 0.700, over: 0.890 },
        sessionCols: { min: 0.410, max: 0.560, open: 0.720, trend: 0.820, pass: 0.920 }
    }
};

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
    return cleanPlayerName(name).toLowerCase().replace(/[^a-z]/g, '').trim();
}

/**
 * Rule R1 — Strict non-player text guard.
 * Any line containing result/meta/section keywords or garbled result tokens NEVER becomes a batter/bowler row.
 */
export function isNonPlayerLine(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;
    const low = raw.toLowerCase();
    if (/\b(won\s+by|w[ao0]{1,2}n\b|tied|no\s+result|abandoned|dls|d\/l|duckworth|target|need|required|super\s+over|extras|total|did\s+not\s+bat|yet\s+to\s+bat|fall\s+of\s+wickets|partnerships?|poll\s+results|total\s+votes|discuss|catch\s+drops?|session\s+table|powerplay|match\s+drawn|opt\s+to\s+(bat|bowl)|elected\s+to|overs?\s+game\s+due\s+to\s+rain)\b/i.test(low)) {
        return true;
    }
    // Catch OCR-merged banner glitches like "Svdney Thunderwaon" / "Sydney Thunderwon"
    if (/[a-z]{4,}(?:waon|won)\b/i.test(low)) return true;
    // Catch poll percentage lines like "SYT : 34%"
    if (/\b[A-Z]{2,5}\s*:\s*\d{1,3}%/.test(raw)) return true;
    return false;
}

export const isMatchResultOrBannerLine = isNonPlayerLine;

/**
 * Parses amber/gold result banner strictly according to Section 3 spec:
 *   <team> won by N runs|wickets [(DLS METHOD)|(D/L)], tied, no result, abandoned.
 * Returns { winner, winnerCode, margin, margin_type, method, target, revisedTarget, reducedOvers, trophyVerified }
 */
export function parseMatchResult(text, headerTeams = null, trophySide = null) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (!raw) return null;

    let winner = null;
    let margin = null;
    let margin_type = null;
    let method = null;
    let target = null;
    let revisedTarget = null;
    let reducedOvers = null;

    if (/\b(dls|d\/l|duckworth)/i.test(raw)) method = 'DLS';
    else if (/\bsuper\s*over\b/i.test(raw)) method = 'SUPER_OVER';

    const wonRuns = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,3})\s+runs?/i);
    const wonWkts = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,2})\s+wickets?/i);
    const tiedM = raw.match(/\b(match\s+tied|tied)\b/i);
    const noResM = raw.match(/\bno\s+result\b/i);
    const abandM = raw.match(/\babandoned\b/i);

    if (wonRuns) {
        winner = cleanPlayerName(wonRuns[1]);
        margin = parseInt(wonRuns[2], 10);
        margin_type = 'runs';
    } else if (wonWkts) {
        winner = cleanPlayerName(wonWkts[1]);
        margin = parseInt(wonWkts[2], 10);
        margin_type = 'wickets';
    } else if (tiedM) {
        margin_type = 'tied';
    } else if (noResM) {
        margin_type = 'no_result';
    } else if (abandM) {
        margin_type = 'abandoned';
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
    if (redOvM) reducedOvers = parseInt(redOvM[1], 10);

    if (!winner && !margin_type && !method && !target) return null;

    // Resolve winnerCode from header team codes & cross-check against gold trophy icon!
    let winnerCode = null;
    let trophyVerified = null;
    const matchCode = (teamName, code) => {
        if (!teamName || !code) return false;
        const tn = teamName.toLowerCase();
        const cd = code.toLowerCase();
        if (tn === cd) return true;
        const words = tn.split(/\s+/).filter(Boolean);
        const initials = words.map(w => w[0]).join('');
        if (initials === cd) return true;
        // Handle 3-letter codes like "SYT" for "Sydney Thunder" (Sy + T) or "SYS" for "Sydney Sixers" (Sy + S)
        if (words.length >= 2 && cd.length === 3 && words[0].startsWith(cd.slice(0, 2)) && words[1].startsWith(cd[2])) {
            return true;
        }
        return false;
    };

    if (headerTeams && winner) {
        const leftCode = headerTeams.left?.code || null;
        const rightCode = headerTeams.right?.code || null;
        if (matchCode(winner, leftCode)) {
            winnerCode = leftCode;
            if (trophySide) trophyVerified = (trophySide === 'left');
        } else if (matchCode(winner, rightCode)) {
            winnerCode = rightCode;
            if (trophySide) trophyVerified = (trophySide === 'right');
        }
    }
    if (!winnerCode && winner) {
        const knownMap = {
            'sydney thunder': 'SYT',
            'sydney sixers': 'SYS',
            'gulf giants': 'GG',
            'dubai capitals': 'DC'
        };
        winnerCode = knownMap[winner.toLowerCase()] || null;
    }

    return {
        type: 'MATCH_RESULT',
        winner,
        winnerCode,
        margin,
        margin_type,
        resultType: margin_type,
        method,
        target,
        revisedTarget,
        reducedOvers,
        trophySide,
        trophyVerified,
        rawText: raw
    };
}

export function isValidPlayerName(name) {
    const s = cleanPlayerName(name);
    if (s.length < 2 || s.length > 36) return false;
    if (isNonPlayerLine(s)) return false;
    if (/^(batter|batters|batting|bowler|bowlers|bowling|scorecard|summary|commentary|info|live|squads|overs|highlights|mandatory|cricbuzz fan poll|who will win|move to top|not out|retired hurt|run out|runout|view all|session|graphs|points|points table|batter 1|batter 2)$/i.test(s)) {
        return false;
    }
    if (/^[A-Z]{2,5}$/.test(s)) return false;
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

export function clusterWordsIntoRows(words = [], visualProfile = {}) {
    if (!Array.isArray(words) || words.length === 0) return [];

    const pill = visualProfile?.floatingPillBox || null;
    const discuss = visualProfile?.discussBubbleBox || null;
    const filtered = words.filter(w => {
        if (!w || !String(w.text || '').trim()) return false;
        // Always ignore Android status bar (y < 0.044) & bottom home gesture bar (y > 0.972)
        if (w.nyc < 0.044 || w.nyc > 0.972) return false;
        if (pill && w.nxc >= pill.nx0 && w.nxc <= pill.nx1 && w.nyc >= pill.ny0 && w.nyc <= pill.ny1) return false;
        if (discuss && w.nxc >= discuss.nx0 && w.nxc <= discuss.nx1 && w.nyc >= discuss.ny0 && w.nyc <= discuss.ny1) return false;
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
            rows.push({ nyc: word.nyc, ny0: word.ny0, ny1: word.ny1, words: [word] });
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
 * Section 2 — Strict page classification by text anchors (and active red-underlined tab):
 *   - summary_session: "Summary" tab active AND "Session Table" heading exists
 *   - scorecard:       "Scorecard" tab active OR has batting/bowling rows, "FALL OF WICKETS", or "PARTNERSHIPS"
 *   - unsupported_page: Commentary, Graphs, Points, or unrecognized non-scorecard screen
 */
export function classifyPageType(rows = [], visualProfile = {}) {
    const fullText = rows.map(r => r.text).join('\n');
    const low = fullText.toLowerCase();

    // Detect which top nav tab aligns with the red underline (when visible)
    let activeTab = null;
    const redU = visualProfile?.activeTabUnderline || null;
    const navRows = rows.filter(r => r.nyc >= 0.05 && r.nyc <= 0.16);
    if (redU && navRows.length > 0) {
        let bestDist = Infinity;
        for (const nr of navRows) {
            for (const w of nr.words) {
                const wt = w.text.toLowerCase().replace(/[^a-z]/g, '');
                if (/^(summary|scorecard|commentary|graphs|points|live|info|squads|overs)$/.test(wt)) {
                    const d = Math.abs(w.nxc - redU.nxc);
                    if (d < bestDist && d <= 0.14) {
                        bestDist = d;
                        activeTab = wt;
                    }
                }
            }
        }
    }

    const hasSessionTableHeading = /\bsession\s+table\b/i.test(low) || (/\bsession\b/i.test(low) && /\bmin\b/i.test(low) && /\bmax\b/i.test(low) && /\bpass\b/i.test(low));
    const hasSessionRows = rows.some(r => /^\d{1,2}\s*overs?\b/i.test(r.text));
    const hasScorecardAnchors =
        (/\bbatter\b/i.test(low) && (/\br\b/i.test(low) || /\bsr\b/i.test(low))) ||
        (/\bbowler\b/i.test(low) && (/\bo\b|\b0\b/i.test(low) || /\beco\b|\ber\b|\becon\b/i.test(low))) ||
        /\bfall\s+of\s+wickets\b/i.test(low) ||
        /\bpartnerships?\b/i.test(low) ||
        rows.some(r => parseFallOfWicketRow(r, { provider: visualProfile?.provider }));

    if (hasSessionTableHeading || (activeTab === 'summary' && hasSessionRows)) {
        return { pageType: PAGE_TYPES.SUMMARY_SESSION, activeTab: activeTab || 'summary', unsupported: false };
    }
    if (hasScorecardAnchors || activeTab === 'scorecard') {
        return { pageType: PAGE_TYPES.SCORECARD, activeTab: activeTab || 'scorecard', unsupported: false };
    }
    if (activeTab && ['commentary', 'graphs', 'points', 'squads', 'info', 'overs'].includes(activeTab)) {
        return {
            pageType: PAGE_TYPES.UNSUPPORTED,
            activeTab,
            unsupported: true,
            message: `Unsupported CREX page ("${activeTab}") — upload Summary (Session Table) or Scorecard screenshots.`
        };
    }
    // Check text-only unsupported pages (e.g. Graphs/Points/Commentary without red underline detected)
    if (/\b(points\s+table|worm\s+graph|manhattan|run\s+rate\s+graph|ball\s+by\s+ball)\b/i.test(low) && !hasScorecardAnchors && !hasSessionTableHeading) {
        return {
            pageType: PAGE_TYPES.UNSUPPORTED,
            activeTab: activeTab || 'other',
            unsupported: true,
            message: 'Unsupported page — upload CREX Summary (Session Table) or Scorecard screenshots.'
        };
    }

    return { pageType: PAGE_TYPES.SCORECARD, activeTab, unsupported: false };
}

/**
 * Extracts CREX Common Header (left team + right mirrored team) AND Scorecard innings pill buttons.
 * Header is the authoritative source of truth for runs, wickets, overs (Rule R2).
 * Left/right is NOT assumed to be batting order!
 */
export function extractCommonHeader(rows = [], visualProfile = {}) {
    const headerTeams = { left: null, right: null };
    const pillButtons = { 1: null, 2: null }; // Scorecard pills: 1st pill = 1st Inn, 2nd pill = 2nd Inn

    for (const row of rows) {
        if (row.nyc > 0.42) break;
        const txt = row.text;

        // 1. Scorecard innings switcher pills: "SYT 163-6 (17.0)" & "SYS 163-7 (17.0)"
        const pills = [...txt.matchAll(/\b([A-Za-z]{2,5})\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/g)];
        if (pills.length >= 2 && row.nyc >= 0.23) {
            [0, 1].forEach(idx => {
                const m = pills[idx];
                const ov = parseCricketOverBall(m[4]);
                pillButtons[idx + 1] = {
                    type: 'INNINGS_SCORE',
                    inningsNumber: idx + 1,
                    code: m[1].toUpperCase(),
                    totalRuns: parseInt(m[2], 10),
                    wickets: parseInt(m[3], 10),
                    overs: ov ? ov.over : m[4]
                };
            });
            continue;
        }

        // 2. Common header team codes row (e.g. "SYT   SYS" or "GG   DC" in y=0.10..0.20)
        if (row.nyc >= 0.095 && row.nyc <= 0.215) {
            const leftCodes = row.words.filter(w => w.nxc >= 0.12 && w.nxc <= 0.42 && /^[A-Z]{2,5}$/.test(w.text.trim()));
            const rightCodes = row.words.filter(w => w.nxc >= 0.58 && w.nxc <= 0.88 && /^[A-Z]{2,5}$/.test(w.text.trim()));
            if (leftCodes.length > 0 && !headerTeams.left?.code) {
                headerTeams.left = { ...(headerTeams.left || {}), code: leftCodes[0].text.trim() };
            }
            if (rightCodes.length > 0 && !headerTeams.right?.code) {
                headerTeams.right = { ...(headerTeams.right || {}), code: rightCodes[rightCodes.length - 1].text.trim() };
            }
        }

        // 3. Mirrored common header score row:
        //    Left:  "164-10 (20.0)" -> runs-wkts then (overs)
        //    Right: "(18.2) 114-10" -> (overs) BEFORE runs-wkts!
        const leftM = txt.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/);
        const rightMirroredM = txt.match(/\(\s*(\d{1,2}\.[0-6])\s*\)\s*(\d{1,3})\s*[-\/]\s*(\d{1,2})/);
        if (leftM && rightMirroredM && row.nyc < 0.26) {
            const ovL = parseCricketOverBall(leftM[3]);
            const ovR = parseCricketOverBall(rightMirroredM[1]);
            headerTeams.left = {
                ...(headerTeams.left || {}),
                side: 'left',
                totalRuns: parseInt(leftM[1], 10),
                wickets: parseInt(leftM[2], 10),
                overs: ovL ? ovL.over : leftM[3]
            };
            headerTeams.right = {
                ...(headerTeams.right || {}),
                side: 'right',
                totalRuns: parseInt(rightMirroredM[2], 10),
                wickets: parseInt(rightMirroredM[3], 10),
                overs: ovR ? ovR.over : rightMirroredM[1]
            };
        }
    }

    // Backfill codes from pills if header code row had logo occlusion
    if (pillButtons[1] && !headerTeams.left?.code) {
        headerTeams.left = { ...(headerTeams.left || {}), code: pillButtons[1].code };
    }
    if (pillButtons[2] && !headerTeams.right?.code) {
        headerTeams.right = { ...(headerTeams.right || {}), code: pillButtons[2].code };
    }

    return { headerTeams, pillButtons };
}

export function detectHeaderColumnAnchors(row) {
    const low = row.text.toLowerCase();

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
    if (/^session\s+table\b/i.test(low)) return { kind: 'session_table', cols: {} };

    if (/\bbatter\b/i.test(low) && (/\br\b/i.test(low) || /\bsr\b/i.test(low)) && !/\bbatter\s+1\b/i.test(low) && !/\bscore\b/i.test(low)) {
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
    if (/^(cricbuzz\s+fan\s+poll|poll\s+results|who\s+will\s+win|total\s+votes)/i.test(low)) return { kind: 'fan_poll', cols: {} };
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
            raw: w.text.trim(),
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
    if (cbMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cbMatch[1]), dismissalText: raw };
    const cMatch = raw.match(/\bc\s+[A-Za-z .'-]{1,35}?\s+b\s+([A-Za-z .'-]{2,35})/i);
    if (cMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cMatch[1]), dismissalText: raw };
    const bMatch = raw.match(/(?:^|\b)(?:lbw\s+)?(?:st\s+[A-Za-z .'-]{1,35}?\s+)?b\s+([A-Za-z .'-]{2,35})/i);
    if (bMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(bMatch[1]), dismissalText: raw };
    if (/^(hit\s*wicket|handled|obstructing)/i.test(low)) {
        return { dismissalMode: 'out', status: 'out', bowler: '', dismissalText: raw };
    }
    return null;
}

export function isLikelyDismissalRow(row, provider = 'crex-dark') {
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
 * Deterministic single-frame parser (no mutable cross-run state drift!).
 */
export function extractStructuredScorecardFromLayout(words, visualProfile, options = {}) {
    const scanMode = options.scanMode || 'auto';
    const provider = visualProfile?.provider || 'crex-dark';
    const prior = CANONICAL_LAYOUT_PRIORS[provider] || CANONICAL_LAYOUT_PRIORS['generic-dark'];

    const rows = clusterWordsIntoRows(words, visualProfile);
    const pageInfo = classifyPageType(rows, visualProfile);

    // Unsupported page (Commentary, Graphs, Points): return clean non-crashing payload!
    if (pageInfo.unsupported) {
        return {
            provider,
            theme: visualProfile?.theme || 'dark',
            pageType: PAGE_TYPES.UNSUPPORTED,
            unsupported: true,
            message: pageInfo.message,
            activeTab: pageInfo.activeTab,
            batters: [],
            bowlers: [],
            fow: [],
            sessionTablesByInnings: { 1: [], 2: [] },
            inningsScoreHeader: {},
            matchResult: null,
            warnings: [pageInfo.message],
            fowStageLog: { rawLinesInFowSection: [], parsedFowRows: [] }
        };
    }

    const { headerTeams, pillButtons } = extractCommonHeader(rows, visualProfile);

    const batters = [];
    const bowlers = [];
    const fow = [];
    const powerplay = [];
    const didNotBat = [];
    const sessionTablesByInnings = { 1: [], 2: [] };
    const sessionTeamLabels = { 1: null, 2: null };
    const fowStageLog = { rawLinesInFowSection: [], parsedFowRows: [] };

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';

    let activeSection = pageInfo.pageType === PAGE_TYPES.SUMMARY_SESSION
        ? 'session_table'
        : (scanMode === 'bowl' ? 'bowling' : 'preamble');
    let currentSessionInnings = 1;
    let activeBatCols = { ...prior.batCols };
    let activeBowlCols = { ...prior.bowlCols };
    let activeFowCols = { ...prior.fowCols };
    let activeSessionCols = { ...prior.sessionCols };
    let pendingBatter = null;
    let headerCalibrationEvents = 0;

    // Selected innings pill on Scorecard decides which innings rows belong to
    const detectedActiveInnings = visualProfile?.activeInnings || options.targetInnings || null;

    // Seed authoritative header totals by matching team code or pill index
    const inningsScoreHeader = {};
    if (pillButtons[1]) inningsScoreHeader[1] = { ...pillButtons[1], team: pillButtons[1].code };
    if (pillButtons[2]) inningsScoreHeader[2] = { ...pillButtons[2], team: pillButtons[2].code };

    if (detectedActiveInnings && inningsScoreHeader[detectedActiveInnings]) {
        const sc = inningsScoreHeader[detectedActiveInnings];
        totalMeta = { runs: sc.totalRuns, wkts: sc.wickets, overs: parseFloat(sc.overs), oversStr: sc.overs, team: sc.team };
    }

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        const txt = row.text;
        const low = txt.toLowerCase();

        // 1. Skip app top navigation tabs
        if (row.nyc < 0.16 && /\b(info|live|scorecard|squads|overs|commentary|summary|graphs|points)\b/i.test(low)) {
            continue;
        }

        // 2. Skip CREX innings switcher pill row
        if (row.nyc >= 0.23 && row.nyc <= 0.39 && row.words.some(w => w.color?.tag === 'innings_pill_active')) {
            continue;
        }

        // 3. Dedicated MATCH_RESULT & non-player banner separation (Rule R1!)
        if (isNonPlayerLine(txt) && !/^(extras|total|fall\s+of\s+wickets|partnerships?|did\s+not\s+bat|yet\s+to\s+bat|session\s+table|powerplay|poll\s+results|total\s+votes)\b/i.test(low)) {
            const parsedRes = parseMatchResult(txt, headerTeams, visualProfile?.trophySide || null);
            if (parsedRes) {
                matchResult = matchResult
                    ? { ...matchResult, ...Object.fromEntries(Object.entries(parsedRes).filter(([, v]) => v !== null)) }
                    : parsedRes;
            }
            if (row.nyc < 0.32) {
                matchResultText = matchResultText ? `${matchResultText} ${txt}` : txt;
            }
            continue;
        }

        // 4. Tolerant CREX Session Table innings heading: "^([A-Z]{2,5})\s*-\s*(1st|2nd|Ist|lst)\s*Inn"
        const sessHead = parseCrexSessionInningsHeading(txt);
        if (sessHead) {
            currentSessionInnings = sessHead.inningsNumber;
            sessionTeamLabels[sessHead.inningsNumber] = sessHead.teamCode;
            activeSection = 'session_table';
            // Map header team score (left or right) to the EXACT batting order innings via team code!
            if (headerTeams.left?.code === sessHead.teamCode && headerTeams.left.totalRuns != null) {
                inningsScoreHeader[sessHead.inningsNumber] = {
                    type: 'INNINGS_SCORE',
                    inningsNumber: sessHead.inningsNumber,
                    team: headerTeams.left.code,
                    code: headerTeams.left.code,
                    totalRuns: headerTeams.left.totalRuns,
                    wickets: headerTeams.left.wickets,
                    overs: headerTeams.left.overs
                };
            } else if (headerTeams.right?.code === sessHead.teamCode && headerTeams.right.totalRuns != null) {
                inningsScoreHeader[sessHead.inningsNumber] = {
                    type: 'INNINGS_SCORE',
                    inningsNumber: sessHead.inningsNumber,
                    team: headerTeams.right.code,
                    code: headerTeams.right.code,
                    totalRuns: headerTeams.right.totalRuns,
                    wickets: headerTeams.right.wickets,
                    overs: headerTeams.right.overs
                };
            }
            continue;
        }

        // 5. Cricbuzz team innings header bar (e.g. "Sydney Thunder 163-6 (17.0)")
        const tmMatch = txt.match(/^([A-Za-z][A-Za-z .'-]{2,32}?)\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-6])\s*\)/i);
        if (tmMatch && !/^total\b/i.test(low) && !isNonPlayerLine(tmMatch[1])) {
            const ovObj = parseCricketOverBall(tmMatch[4]);
            const tEntry = {
                team: cleanPlayerName(tmMatch[1]),
                runs: parseInt(tmMatch[2], 10),
                wkts: parseInt(tmMatch[3], 10),
                overs: parseFloat(ovObj?.over || tmMatch[4]),
                oversStr: ovObj?.over || tmMatch[4]
            };
            if (!totalMeta || row.nyc > 0.18) totalMeta = tEntry;
            continue;
        }

        // 6. Table & Section Headers (dynamically calibrate column X-centers from header row text!)
        const hdr = detectHeaderColumnAnchors(row);
        if (hdr) {
            pendingBatter = null;
            if (hdr.kind === 'session_table') {
                activeSection = 'session_table';
                if (Object.keys(hdr.cols).length >= 2) {
                    activeSessionCols = { ...activeSessionCols, ...hdr.cols };
                    headerCalibrationEvents++;
                }
                continue;
            }
            if (hdr.kind === 'batting') {
                activeSection = 'batting';
                if (Object.keys(hdr.cols).length >= 3) {
                    activeBatCols = { ...activeBatCols, ...hdr.cols };
                    headerCalibrationEvents++;
                }
                continue;
            }
            if (hdr.kind === 'bowling') {
                activeSection = 'bowling';
                if (Object.keys(hdr.cols).length >= 3) {
                    activeBowlCols = { ...activeBowlCols, ...hdr.cols };
                    headerCalibrationEvents++;
                }
                continue;
            }
            if (hdr.kind === 'fow') {
                activeSection = 'fow';
                if (Object.keys(hdr.cols).length >= 2) {
                    activeFowCols = { ...activeFowCols, ...hdr.cols };
                    headerCalibrationEvents++;
                }
                continue;
            }
            activeSection = hdr.kind; // partnerships, fan_poll, did_not_bat, powerplay
            continue;
        }

        // 7. Extras Row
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

        // 9. Strictly isolated non-data sections (Stop FOW at PARTNERSHIPS; stop Session at Poll Results!)
        if (activeSection === 'fan_poll' || activeSection === 'partnerships') {
            continue;
        }
        if (activeSection === 'did_not_bat') {
            if (/^sr[:\s]/i.test(low)) continue;
            didNotBat.push(...txt.split(',').map(cleanPlayerName).filter(isValidPlayerName));
            continue;
        }
        if (activeSection === 'powerplay') {
            const pm = txt.match(/\b(mandatory|batting|bowling|powerplay)\b.*?(\d{1,2}\.\d\s*[-–]\s*\d{1,2}\.\d)\s+(\d{1,3})\b/i);
            if (pm) powerplay.push({ type: pm[1], oversRange: pm[2].replace(/\s+/g, ''), runs: parseInt(pm[3], 10) });
            continue;
        }

        // 10. Session Table Rows
        if (activeSection === 'session_table' || (pageInfo.pageType === PAGE_TYPES.SUMMARY_SESSION && /^\d{1,2}\s*overs?\b/i.test(low))) {
            const sessRow = parseCrexSessionRow(row, activeSessionCols);
            if (sessRow) {
                if (currentSessionInnings === 1 && sessionTablesByInnings[1].some(r => r.over >= sessRow.over)) {
                    currentSessionInnings = 2;
                }
                sessionTablesByInnings[currentSessionInnings].push(sessRow);
                activeSection = 'session_table';
                continue;
            }
            if (activeSection === 'session_table') continue;
        }

        // 11. Fall of Wickets Rows (NEVER run header regex on FOW rows; log every raw candidate!)
        if (activeSection === 'fow' || activeSection === 'preamble') {
            if (activeSection === 'fow') {
                fowStageLog.rawLinesInFowSection.push({ nyc: Number(row.nyc.toFixed(3)), text: txt });
            }
            const fowEv = parseFallOfWicketRow(row, { provider });
            if (fowEv) {
                fow.push(fowEv);
                fowStageLog.parsedFowRows.push({ wicket: fowEv.wicket, score: fowEv.score, over: fowEv.over, overNumber: fowEv.overNumber, phase: fowEv.phase, batsman: fowEv.batsman });
                activeSection = 'fow';
                continue;
            }
            if (activeSection === 'fow') continue;
        }

        // 12. Dismissal Sub-Line Under Active Batter
        if ((activeSection === 'batting' || activeSection === 'preamble') && pendingBatter) {
            const isDism = isLikelyDismissalRow(row, provider);
            const isWrappedTail = pendingBatter._awaitingTail &&
                !row.words.some(w => w.nxc > 0.45 && /^\d+(\.\d+)?$/.test(cleanNumericToken(w.text))) &&
                row.words.every(w => w.nxc < 0.48) &&
                /^[A-Za-z .')\/-]{2,28}$/.test(txt);

            if (isDism || isWrappedTail) {
                const combined = isWrappedTail ? `${pendingBatter.dismissalText || ''} ${txt}`.trim() : txt;
                const info = parseDismissalLineText(combined);
                if (info) {
                    pendingBatter.dismissalMode = info.dismissalMode;
                    pendingBatter.status = info.status;
                    pendingBatter.hasDismissalText = true;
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
        if (isNonPlayerLine(txt)) continue;

        const leftNameWords = row.words.filter(w => w.nxc < prior.nameMaxX);
        const rightStatWords = row.words.filter(w => w.nxc >= 0.44 && w.nxc <= prior.chevronMinX);
        if (leftNameWords.length === 0 || rightStatWords.length < 3) continue;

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

            // Strong CREX bowling cue: decimal O (e.g. "2.0", "1.0") in O column OR ER <= 36 with M <= 5 & W <= 10
            const oRawStr = bowlTest.o?.cleaned || '';
            const oVal = bowlTest.o?.val;
            const mVal = bowlTest.m?.val;
            const wVal = bowlTest.w?.val;
            const erVal = bowlTest.er?.val;
            const srVal = batTest.sr?.val;

            if (scanMode === 'bowl') rowSection = 'bowling';
            else if (scanMode === 'bat') rowSection = 'batting';
            else if (
                bowlHits >= 4 &&
                (
                    /^\d{1,2}\.[0-5]$/.test(oRawStr) ||
                    (oVal !== undefined && oVal > 0 && oVal <= 20 && (mVal === undefined || mVal <= 5) && wVal !== undefined && wVal <= 10 && erVal !== undefined && erVal <= 36 && (srVal === undefined || srVal < 36))
                )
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
                    hasDismissalText: hasCrexNotOutBar,
                    inConfirmedBatSection: activeSection === 'batting',
                    dismissalText: hasCrexNotOutBar ? 'not out' : '',
                    dismissedBy: '',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings,
                    confidence: Math.round(rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length))
                };
                batters.push(batEntry);
                pendingBatter = batEntry;
            }
        } else if (rowSection === 'bowling' && scanMode !== 'bat') {
            const cols = mapNumericWordsToColumns(rightStatWords, activeBowlCols, 0.062);
            const o = cols.o ? cols.o.val : null;
            const rawO = cols.o ? cols.o.cleaned : '';
            const m = cols.m ? Math.round(cols.m.val) : 0;
            const r = cols.r ? Math.round(cols.r.val) : null;
            const w = cols.w ? Math.round(cols.w.val) : null;
            const er = cols.er ? cols.er.val : null;

            if (o !== null && r !== null && w !== null && o >= 0 && w <= 10) {
                bowlers.push({
                    type: 'BOWLING_ROW',
                    name: candidateName,
                    o,
                    rawO,
                    m,
                    r,
                    w,
                    ocrEr: er,
                    bowlType: 'pace',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings,
                    confidence: Math.round(rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length))
                });
            }
        }
    }

    // Fallback: if headerTeams exist on a summary page without pill buttons, populate inningsScoreHeader by code
    if (headerTeams.left?.totalRuns != null && !inningsScoreHeader[1] && !inningsScoreHeader[2]) {
        inningsScoreHeader[1] = { type: 'INNINGS_SCORE', inningsNumber: 1, team: headerTeams.left.code, code: headerTeams.left.code, totalRuns: headerTeams.left.totalRuns, wickets: headerTeams.left.wickets, overs: headerTeams.left.overs };
        if (headerTeams.right?.totalRuns != null) {
            inningsScoreHeader[2] = { type: 'INNINGS_SCORE', inningsNumber: 2, team: headerTeams.right.code, code: headerTeams.right.code, totalRuns: headerTeams.right.totalRuns, wickets: headerTeams.right.wickets, overs: headerTeams.right.overs };
        }
    }

    batters.forEach(b => { delete b._awaitingTail; });

    return {
        provider,
        theme: visualProfile?.theme || 'dark',
        pageType: pageInfo.pageType,
        unsupported: false,
        activeTab: pageInfo.activeTab,
        activeInnings: detectedActiveInnings,
        headerTeams,
        inningsScoreHeader,
        calibratedHeaders: headerCalibrationEvents,
        activeBatCols,
        activeBowlCols,
        activeSessionCols,
        matchResult,
        matchResultText,
        totalMeta,
        extras,
        didNotBat,
        batters,
        bowlers,
        fow,
        powerplay,
        sessionTablesByInnings,
        sessionTeamLabels,
        fowStageLog
    };
}
