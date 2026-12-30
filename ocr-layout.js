/**
 * PitchStats Pro V98 — Strict Mode-Isolated CREX/Cricbuzz Layout Extractor (Addendum v3)
 *
 * Implements:
 * - 5 scan modes: 'auto', 'bat', 'bowl', 'session', 'fow'.
 *   Each single-section mode runs ONLY its own extractor and returns a clear
 *   "No <section> found in this screenshot" message if its section is absent (never falls back!).
 * - Measured CREX column centres & value bands (reference 1080 x 2408 px).
 * - Dynamic sticky-zone & gesture-bar partial-row rejection (discards clipped rows).
 * - App bar title parsing ("SYT vs SYS, 6th T20" -> matchNumber, format).
 * - AI Recap, Poll Results, Discuss bubble, Catch Drops, and DID NOT BAT isolation.
 * - Captain/Keeper flag extraction from glued "(c)", "(wk)", "(c & wk)".
 * - Extras breakdown validation (total == w + nb + b + lb + p).
 */

import { parseCrexSessionRow, parseCrexSessionInningsHeading, SESSION_BANDS } from './ocr-session-engine.js?v=125';
import { parseFallOfWicketRow, parseCricketOverBall } from './ocr-fow-engine.js?v=125';
import { getLearnedTeamAliases, getLearnedLayoutPriors } from './ocr-learner.js?v=125';

export const PAGE_TYPES = Object.freeze({
    SUMMARY_SESSION: 'summary_session',
    SCORECARD: 'scorecard',
    UNSUPPORTED: 'unsupported_page'
});

export const SCAN_MODE_LABELS = Object.freeze({
    auto: 'Auto (Bat + Bowl)',
    bat: 'Bat Only',
    bowl: 'Bowl Only',
    session: 'Session Only',
    fow: 'Wicket (FOW) Only'
});

// Measured CREX column centres & value bands (Addendum v3, reference width 1080px)
export const CANONICAL_LAYOUT_PRIORS = {
    'crex-dark': {
        nameMaxX: 0.460,
        chevronMinX: 0.954,
        batCols: { r: 0.530, b: 0.620, fours: 0.710, sixes: 0.790, sr: 0.920 },
        batBands: { r: [0.46, 0.57], b: [0.57, 0.66], fours: [0.66, 0.75], sixes: [0.75, 0.86], sr: [0.86, 0.955] },
        bowlCols: { o: 0.520, m: 0.606, r: 0.691, w: 0.776, er: 0.911 },
        bowlBands: { o: [0.46, 0.56], m: [0.56, 0.65], r: [0.65, 0.73], w: [0.73, 0.85], er: [0.85, 0.955] },
        fowCols: { score: 0.751, over: 0.926 },
        sessionCols: { min: SESSION_BANDS.min[2], max: SESSION_BANDS.max[2], open: SESSION_BANDS.open[2], trend: SESSION_BANDS.chevron[2], pass: SESSION_BANDS.pass[2] }
    },
    'crex-light': {
        nameMaxX: 0.445,
        chevronMinX: 0.985,
        batCols: { r: 0.482, b: 0.580, fours: 0.676, sixes: 0.773, sr: 0.889 },
        bowlCols: { o: 0.482, m: 0.579, r: 0.675, w: 0.775, er: 0.885 },
        fowCols: { score: 0.656, over: 0.867 },
        sessionCols: { min: 0.408, max: 0.563, open: 0.719, trend: 0.820, pass: 0.922 }
    },
    'cricbuzz-dark': {
        nameMaxX: 0.465,
        chevronMinX: 0.950,
        batCols: { r: 0.518, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.408, max: 0.563, open: 0.719, trend: 0.820, pass: 0.922 }
    },
    'cricbuzz-light': {
        nameMaxX: 0.465,
        chevronMinX: 0.950,
        batCols: { r: 0.515, b: 0.618, fours: 0.700, sixes: 0.776, sr: 0.900 },
        bowlCols: { o: 0.515, m: 0.617, r: 0.714, w: 0.803, er: 0.900 },
        fowCols: { score: 0.710, over: 0.900 },
        sessionCols: { min: 0.408, max: 0.563, open: 0.719, trend: 0.820, pass: 0.922 }
    },
    'generic-dark': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.525, b: 0.618, fours: 0.705, sixes: 0.785, sr: 0.910 },
        bowlCols: { o: 0.515, m: 0.606, r: 0.695, w: 0.785, er: 0.908 },
        fowCols: { score: 0.740, over: 0.918 },
        sessionCols: { min: 0.408, max: 0.563, open: 0.719, trend: 0.820, pass: 0.922 }
    },
    'generic-light': {
        nameMaxX: 0.460,
        chevronMinX: 0.955,
        batCols: { r: 0.510, b: 0.610, fours: 0.695, sixes: 0.776, sr: 0.895 },
        bowlCols: { o: 0.510, m: 0.610, r: 0.708, w: 0.800, er: 0.895 },
        fowCols: { score: 0.700, over: 0.890 },
        sessionCols: { min: 0.408, max: 0.563, open: 0.719, trend: 0.820, pass: 0.922 }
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

/**
 * Strips captain/keeper tags glued to player names ("David Warner(c)", "Sam Billings(wk)", "MS Dhoni(c & wk)")
 * and returns clean name + boolean flags.
 */
export function parsePlayerNameAndFlags(raw) {
    const s = String(raw || '');
    const isCaptain = /\(\s*c(?:\s*&\s*wk)?\s*\)/i.test(s);
    const isKeeper = /\(\s*(?:c\s*&\s*)?wk\s*\)/i.test(s);
    const name = s
        .replace(/\(\s*(?:c\s*&\s*wk|c|wk|sub|imp)\s*\)/gi, '')
        .replace(/\b(impact|sub)\b/gi, '')
        .replace(/[→←↓↑•*<>«»✓✔]+/g, '')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+(?:il|li|i|l|v|y)$/i, '')
        .replace(/\s*-+\s*$/g, '')
        .trim();
    return { name, isCaptain, isKeeper };
}

export function cleanPlayerName(raw) {
    return parsePlayerNameAndFlags(raw).name;
}

export function normalizePlayerKey(name) {
    return cleanPlayerName(name).toLowerCase().replace(/[^a-z]/g, '').trim();
}

const KNOWN_TEAM_CODES = {
    sys: 'sydney sixers',
    syt: 'sydney thunder',
    brh: 'brisbane heat',
    ads: 'adelaide strikers',
    mls: 'melbourne stars',
    mlr: 'melbourne renegades',
    prs: 'perth scorchers',
    hbh: 'hobart hurricanes',
    gg: 'gulf giants',
    dc: 'dubai capitals',
    dv: 'desert vipers',
    adkr: 'abu dhabi knight riders',
    mie: 'mi emirates',
    sw: 'sharjah warriorz'
};

export function teamsReferToSameSquad(nameA, nameB) {
    const a = cleanPlayerName(nameA).toLowerCase().trim();
    const b = cleanPlayerName(nameB).toLowerCase().trim();
    if (!a || !b) return false;
    if (a === b) return true;
    const learnedTeams = getLearnedTeamAliases();
    const expA = KNOWN_TEAM_CODES[a] || learnedTeams[a] || a;
    const expB = KNOWN_TEAM_CODES[b] || learnedTeams[b] || b;
    if (expA === expB || expA.includes(expB) || expB.includes(expA)) return true;

    const wordsA = expA.split(/\s+/).filter(Boolean);
    const wordsB = expB.split(/\s+/).filter(Boolean);
    const acro = (ws) => ws.map(w => w[0]).join('');
    const codeMatch = (fullWs, codeStr) => {
        if (codeStr.length < 2 || codeStr.length > 5 || fullWs.length < 2) return false;
        if (acro(fullWs) === codeStr) return true;
        if (codeStr.length === 3 && fullWs[0].startsWith(codeStr.slice(0, 2)) && fullWs[1].startsWith(codeStr[2])) return true;
        if (codeStr.length === 3 && fullWs[0].startsWith(codeStr[0]) && fullWs[1].startsWith(codeStr.slice(1))) return true;
        return false;
    };
    return codeMatch(wordsA, expB) || codeMatch(wordsB, expA);
}

export function matchTeamToInnings(teamName, matchTeams) {
    if (!teamName || !matchTeams) return null;
    if (matchTeams[1] && teamsReferToSameSquad(teamName, matchTeams[1])) return 1;
    if (matchTeams[2] && teamsReferToSameSquad(teamName, matchTeams[2])) return 2;
    return null;
}

export function isNonPlayerLine(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;
    const low = raw.toLowerCase();
    if (/\b(won\s+by|w[ao0]{1,2}n\b|tied|no\s+result|abandoned|dls|d\/l|duckworth|target|need|required|super\s+over|extras|total|did\s+not\s+bat|yet\s+to\s+bat|fall\s+of\s+wickets|partnerships?|poll\s+results|total\s+votes|discuss|catch\s+drops?|session\s+table|powerplay|match\s+drawn|opt\s+to\s+(bat|bowl)|elected\s+to|overs?\s+game\s+due\s+to\s+rain|ai\s+recap|watch\s+recap|match\s+over|see\s+all\s+key\s+momen)\b/i.test(low)) {
        return true;
    }
    if (/[a-z]{4,}(?:waon|won)\b/i.test(low)) return true;
    if (/\b[A-Z]{2,5}\s*:\s*\d{1,3}%/.test(raw)) return true;
    return false;
}

export const isMatchResultOrBannerLine = isNonPlayerLine;

export function parseMatchResult(text, headerTeams = null, trophySide = null) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (!raw) return null;

    let winner = null, margin = null, margin_type = null, method = null;
    let target = null, revisedTarget = null, reducedOvers = null;

    if (/\b(dls|d\/l|duckworth)/i.test(raw)) method = 'DLS';
    else if (/\bsuper\s*over\b/i.test(raw)) method = 'SUPER_OVER';

    const wonRuns = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,3})\s+runs?/i);
    const wonWkts = raw.match(/([A-Za-z][A-Za-z .'-]{1,36}?)\s+w[ao0]{1,2}n\s+by\s+(\d{1,2})\s+wickets?/i);
    const tiedM = raw.match(/\b(match\s+tied|tied)\b/i);
    const noResM = raw.match(/\bno\s+result\b/i);
    const abandM = raw.match(/\babandoned\b/i);

    if (wonRuns) { winner = cleanPlayerName(wonRuns[1]); margin = parseInt(wonRuns[2], 10); margin_type = 'runs'; }
    else if (wonWkts) { winner = cleanPlayerName(wonWkts[1]); margin = parseInt(wonWkts[2], 10); margin_type = 'wickets'; }
    else if (tiedM) margin_type = 'tied';
    else if (noResM) margin_type = 'no_result';
    else if (abandM) margin_type = 'abandoned';

    const revTargetM = raw.match(/\brevised\s+target\s*[:=]?\s*(\d{2,3})\b/i);
    const targetM = raw.match(/\btarget\s*[:=]?\s*(\d{2,3})\b/i);
    if (revTargetM) { revisedTarget = parseInt(revTargetM[1], 10); target = revisedTarget; }
    else if (targetM) { target = parseInt(targetM[1], 10); if (method === 'DLS') revisedTarget = target; }

    const redOvM = raw.match(/\b(\d{1,2})\s*overs?\s*(?:game|match|innings|per\s+side)/i);
    if (redOvM) reducedOvers = parseInt(redOvM[1], 10);

    if (!winner && !margin_type && !method && !target) return null;

    let winnerCode = null, trophyVerified = null;
    const matchCode = (teamName, code) => {
        if (!teamName || !code) return false;
        const tn = teamName.toLowerCase(), cd = code.toLowerCase();
        if (tn === cd) return true;
        const words = tn.split(/\s+/).filter(Boolean);
        if (words.map(w => w[0]).join('') === cd) return true;
        if (words.length >= 2 && cd.length === 3 && words[0].startsWith(cd.slice(0, 2)) && words[1].startsWith(cd[2])) return true;
        return false;
    };

    if (headerTeams && winner) {
        const lCode = headerTeams.left?.code || null;
        const rCode = headerTeams.right?.code || null;
        if (matchCode(winner, lCode)) { winnerCode = lCode; if (trophySide) trophyVerified = (trophySide === 'left'); }
        else if (matchCode(winner, rCode)) { winnerCode = rCode; if (trophySide) trophyVerified = (trophySide === 'right'); }
    }
    if (!winnerCode && winner) {
        const knownMap = { 'sydney thunder': 'SYT', 'sydney sixers': 'SYS', 'gulf giants': 'GG', 'dubai capitals': 'DC' };
        winnerCode = knownMap[winner.toLowerCase()] || null;
    }

    return {
        type: 'MATCH_RESULT',
        winner, winnerCode, margin, margin_type, resultType: margin_type,
        method, target, revisedTarget, reducedOvers, trophySide, trophyVerified, rawText: raw
    };
}

export function isValidPlayerName(name) {
    const s = cleanPlayerName(name);
    if (s.length < 2 || s.length > 36) return false;
    if (isNonPlayerLine(s)) return false;
    if (/^(batter|batters|batting|bowler|bowlers|bowling|scorecard|summary|commentary|info|live|squads|overs|highlights|mandatory|cricbuzz fan poll|who will win|move to top|not out|retired hurt|retired out|run out|runout|view all|session|graphs|points|points table|batter 1|batter 2|sr)$/i.test(s)) {
        return false;
    }
    if (/^[A-Z]{2,5}$/.test(s)) return false;
    return /^[A-Za-z][A-Za-z .'-]{1,35}$/.test(s);
}

export function clusterWordsIntoRows(words = [], visualProfile = {}) {
    if (!Array.isArray(words) || words.length === 0) return [];

    const pill = visualProfile?.floatingPillBox || null;
    const discuss = visualProfile?.discussBubbleBox || null;
    const aiRecap = visualProfile?.aiRecapBox || null;
    const gestureTopY = visualProfile?.gestureTopY || 0.968;

    const filtered = words.filter(w => {
        if (!w || !String(w.text || '').trim()) return false;
        if (w.nyc < 0.044 || w.nyc > gestureTopY) return false;
        if (pill && w.nxc >= pill.nx0 && w.nxc <= pill.nx1 && w.nyc >= pill.ny0 && w.nyc <= pill.ny1) return false;
        if (discuss && w.nxc >= discuss.nx0 && w.nxc <= discuss.nx1 && w.nyc >= discuss.ny0 && w.nyc <= discuss.ny1) return false;
        if (aiRecap && w.nyc >= aiRecap.ny0 && w.nyc <= aiRecap.ny1) return false;
        if (w.color?.tag === 'arrow_accent') return false;
        if (w.nxc > 0.950 && /^[vVyY<>^~\\\/\-_•*]{1,2}$/.test(String(w.text).trim())) return false;
        return true;
    });

    if (filtered.length === 0) return [];

    const heights = filtered.map(w => Math.max(0.006, (w.ny1 - w.ny0))).sort((a, b) => a - b);
    const medH = heights[heights.length >> 1] || 0.015;
    const yTol = Math.max(0.0085, Math.min(0.016, medH * 0.62));

    const sorted = [...filtered].sort((a, b) => a.nyc - b.nyc || a.nx0 - b.nx0);
    const rows = [];

    for (const word of sorted) {
        let bestRow = null, bestDist = Infinity;
        for (let i = rows.length - 1; i >= Math.max(0, rows.length - 4); i--) {
            const d = Math.abs(word.nyc - rows[i].nyc);
            if (d <= yTol && d < bestDist) { bestDist = d; bestRow = rows[i]; }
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

export function classifyPageType(rows = [], visualProfile = {}) {
    const fullText = rows.map(r => r.text).join('\n');
    const low = fullText.toLowerCase();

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
                    if (d < bestDist && d <= 0.14) { bestDist = d; activeTab = wt; }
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
 * Extracts App Bar title ("SYT vs SYS, 6th T20" -> matchNumber: 6, format: 'T20'),
 * Common Scoreboard Header (left & mirrored right teams), and Scorecard Innings Switcher Pills.
 */
export function extractCommonHeader(rows = [], visualProfile = {}) {
    const headerTeams = { left: null, right: null };
    const pillButtons = { 1: null, 2: null };
    let appBarMeta = { matchNumber: null, format: null, title: null };
    let pillRowBottomY = null;

    for (const row of rows) {
        if (row.nyc > 0.42) break;
        const txt = row.text;

        // App bar title (visible at scroll top, y < 0.11): "SYT vs SYS, 6th T20"
        if (row.nyc < 0.11 && /\bvs?\b/i.test(txt)) {
            const mNum = txt.match(/\b(\d{1,3})(?:st|nd|rd|th)?\s*(T20I?|T10|ODI|Test)\b/i);
            if (mNum) {
                appBarMeta = {
                    matchNumber: parseInt(mNum[1], 10),
                    format: mNum[2].toUpperCase().startsWith('T20') ? 'T20' : mNum[2].toUpperCase(),
                    title: txt
                };
            }
        }

        // Scorecard innings switcher pills: "SYT 163-6 (17.0)" & "SYS 163-7 (17.0)"
        const pills = [...txt.matchAll(/\b([A-Za-z]{2,5})\s+(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-5])\s*\)/g)];
        if (pills.length >= 2 && row.nyc >= 0.23) {
            pillRowBottomY = Math.max(pillRowBottomY || 0, row.ny1 + 0.018);
            [0, 1].forEach(idx => {
                const m = pills[idx];
                const ov = parseCricketOverBall(m[4], { allowBallSix: false });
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

        // Header team codes (y=0.095..0.225)
        if (row.nyc >= 0.095 && row.nyc <= 0.225) {
            const leftCodes = row.words.filter(w => w.nxc >= 0.12 && w.nxc <= 0.42 && /^[A-Z]{2,5}$/.test(w.text.trim()));
            const rightCodes = row.words.filter(w => w.nxc >= 0.58 && w.nxc <= 0.88 && /^[A-Z]{2,5}$/.test(w.text.trim()));
            if (leftCodes.length > 0 && !headerTeams.left?.code) headerTeams.left = { ...(headerTeams.left || {}), code: leftCodes[0].text.trim() };
            if (rightCodes.length > 0 && !headerTeams.right?.code) headerTeams.right = { ...(headerTeams.right || {}), code: rightCodes[rightCodes.length - 1].text.trim() };
        }

        // Mirrored header score row: Left "164-10 (20.0)", Right "(18.2) 114-10"
        const leftM = txt.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})\s*\(\s*(\d{1,2}\.[0-5])\s*\)/);
        const rightMirroredM = txt.match(/\(\s*(\d{1,2}\.[0-5])\s*\)\s*(\d{1,3})\s*[-\/]\s*(\d{1,2})/);
        if (leftM && rightMirroredM && row.nyc < 0.27) {
            const ovL = parseCricketOverBall(leftM[3], { allowBallSix: false });
            const ovR = parseCricketOverBall(rightMirroredM[1], { allowBallSix: false });
            headerTeams.left = { ...(headerTeams.left || {}), side: 'left', totalRuns: parseInt(leftM[1], 10), wickets: parseInt(leftM[2], 10), overs: ovL ? ovL.over : leftM[3] };
            headerTeams.right = { ...(headerTeams.right || {}), side: 'right', totalRuns: parseInt(rightMirroredM[2], 10), wickets: parseInt(rightMirroredM[3], 10), overs: ovR ? ovR.over : rightMirroredM[1] };
        }
    }

    if (pillButtons[1] && !headerTeams.left?.code) headerTeams.left = { ...(headerTeams.left || {}), code: pillButtons[1].code };
    if (pillButtons[2] && !headerTeams.right?.code) headerTeams.right = { ...(headerTeams.right || {}), code: pillButtons[2].code };

    return { headerTeams, pillButtons, appBarMeta, pillRowBottomY };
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

export function mapNumericWordsToColumns(rowWords, colCenters, colBands = null, maxTolerance = 0.065) {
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
            nxc: w.nxc, nx0: w.nx0, nx1: w.nx1,
            conf: w.conf ?? 80,
            color: w.color
        });
    }

    for (const tok of numericWords) {
        let bestCol = null, bestDist = Infinity;
        if (colBands) {
            for (const ck of colKeys) {
                const band = colBands[ck];
                if (band && tok.nxc >= band[0] && tok.nxc <= band[1]) {
                    const d = Math.abs(tok.nxc - colCenters[ck]);
                    if (d < bestDist) { bestDist = d; bestCol = ck; }
                }
            }
        }
        if (!bestCol) {
            for (const ck of colKeys) {
                const d = Math.abs(tok.nxc - colCenters[ck]);
                if (d < bestDist && d <= maxTolerance) { bestDist = d; bestCol = ck; }
            }
        }
        if (bestCol && (!assigned[bestCol] || bestDist < assigned[bestCol].dist)) {
            assigned[bestCol] = { ...tok, dist: bestDist };
        }
    }
    return assigned;
}

/**
 * Parses innings score/total strings in both "-" and "/" formats:
 *   "142-6 (20.0)", "142/6 (20)", "142 - 6 (20.0 ov)", "142-6", or all-out "142 (19.3)" -> 10 wkts.
 */
export function parseInningsTotalString(txt) {
    const clean = String(txt || '')
        .replace(/[oO](?=\d|\s*\))/g, '0')
        .replace(/[–—]/g, '-')
        .trim();
    const m = clean.match(/(\d{1,3})\s*[-\/]\s*(\d{1,2})(?:\s*\(\s*(\d{1,2}(?:\.[0-5])?)(?:\s*(?:ov|overs?))?\s*\))?/i);
    if (m) {
        const runs = parseInt(m[1], 10);
        const wkts = parseInt(m[2], 10);
        if (runs >= 0 && runs <= 999 && wkts >= 0 && wkts <= 10) {
            const ovRaw = m[3] ? (m[3].includes('.') ? m[3] : `${m[3]}.0`) : null;
            const ovObj = ovRaw ? parseCricketOverBall(ovRaw, { allowBallSix: false }) : null;
            return {
                runs,
                wkts,
                overs: ovObj ? parseFloat(ovObj.over) : null,
                oversStr: ovObj ? ovObj.over : null
            };
        }
    }
    const allOut = clean.match(/\b(\d{1,3})\s*\(\s*(\d{1,2}(?:\.[0-5])?)(?:\s*(?:ov|overs?))?\s*\)/i);
    if (allOut) {
        const runs = parseInt(allOut[1], 10);
        const ovRaw = allOut[2].includes('.') ? allOut[2] : `${allOut[2]}.0`;
        const ovObj = parseCricketOverBall(ovRaw, { allowBallSix: false });
        if (runs >= 0 && runs <= 999) {
            return {
                runs,
                wkts: 10,
                overs: ovObj ? parseFloat(ovObj.over) : null,
                oversStr: ovObj ? ovObj.over : null
            };
        }
    }
    return null;
}

/**
 * Normalizes OCR-garbled dismissal lines so catches ("c X b Y"), lbw ("lbw b Y"),
 * bowled ("b Y"), stumped ("st X b Y"), and run outs preserve full text instead of falling back to "OUT".
 */
export function normalizeDismissalOcrText(rawText) {
    let s = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Fix OCR-garbled leading catch token ("© ", "¢ ", "( ", "< ", "c.", "e ", "o ")
    s = s.replace(/^(?:[©¢(<]|c\.)\s*(?=[A-Z][a-z]+.*?\bb\s+[A-Z])/i, 'c ');
    s = s.replace(/^[eo]\s+(?=[A-Z][a-z]{2,}.*?\bb\s+[A-Z])/, 'c ');
    // Fix dropped space after 'c': "cLachlan Shaw b Joel Davies"
    s = s.replace(/^c(?=[A-Z][a-z]{2,}.*?\bb\s+[A-Z])/, 'c ');
    // Fix dropped leading 'c' before "<Fielder> b <Bowler>"
    if (/^[A-Z][A-Za-z .'-]{2,32}\s+b\s+[A-Z][A-Za-z .'-]{2,32}$/.test(s) && !/^(lbw|st|run\s*out|hit\s*wicket)\b/i.test(s)) {
        s = `c ${s}`;
    }
    // Fix OCR "1bw" / "Ibw" -> "lbw"
    s = s.replace(/^[1Il|]bw\b/i, 'lbw');
    return s;
}

export function parseDismissalLineText(rawText) {
    const raw = normalizeDismissalOcrText(rawText);
    const low = raw.toLowerCase();
    if (!low) return null;

    if (/\bnot\s*out\b/i.test(low) || /^batting$/i.test(low)) {
        return { dismissalMode: 'not_out', status: 'not_out', bowler: '', dismissalText: 'Not out' };
    }
    if (/\bretired\s*hurt\b/i.test(low)) {
        return { dismissalMode: 'retired_hurt', status: 'retired_hurt', bowler: '', dismissalText: 'retired hurt' };
    }
    if (/\bretired\s*out\b/i.test(low)) {
        return { dismissalMode: 'retired_out', status: 'retired_out', retiredOut: true, bowler: '', dismissalText: 'retired out' };
    }
    if (/\brun\s*out\b/i.test(low) || /\brunout\b/i.test(low)) {
        return { dismissalMode: 'run_out', status: 'out', runOut: true, bowler: '', dismissalText: raw };
    }
    const cbMatch = raw.match(/\bc\s*(?:&|and)\s*b\s+([A-Za-z .'-]{2,35})/i);
    if (cbMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cbMatch[1]), dismissalText: raw };
    const cMatch = raw.match(/\bc\s+[A-Za-z†+() .'-]{1,42}?\s+b\s+([A-Za-z .'-]{2,35})/i);
    if (cMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(cMatch[1]), dismissalText: raw };
    const bMatch = raw.match(/(?:^|\b)(?:lbw\s+)?(?:st\s+[A-Za-z†+() .'-]{1,42}?\s+)?b\s+([A-Za-z .'-]{2,35})/i);
    if (bMatch) return { dismissalMode: 'out', status: 'out', bowler: cleanPlayerName(bMatch[1]), dismissalText: raw };
    if (/^(hit\s*wicket|handled|obstructing)/i.test(low)) {
        return { dismissalMode: 'out', status: 'out', bowler: '', dismissalText: raw };
    }
    return null;
}

export function isLikelyDismissalRow(row, provider = 'crex-dark') {
    const normTxt = normalizeDismissalOcrText(row.text);
    const low = normTxt.toLowerCase();
    if (!low) return false;
    if (/^(not\s*out|batting|retired\s*hurt|retired\s*out|run\s*out|runout|lbw\b|b\s+|c\s+|st\s+|hit\s*wicket)/i.test(low)) {
        return true;
    }
    const hasRightStats = row.words.some(w => w.nxc > 0.48 && /^\d+(\.\d+)?$/.test(cleanNumericToken(w.text)));
    if (!hasRightStats) {
        const leftWords = row.words.filter(w => w.nxc < 0.56);
        const amberCnt = leftWords.filter(w => w.color?.tag === 'dismissal_amber').length;
        const blueCnt = leftWords.filter(w => w.color?.tag === 'player_link_blue').length;
        if (provider === 'crex-light' && amberCnt > 0) return true;
        // High-contrast grey dismissal text on Cricbuzz dark is often tagged stat_primary (not dismissal_muted)!
        if (blueCnt === 0 && /\bb\s+[A-Za-z]{2,}/i.test(normTxt)) return true;
    }
    return false;
}

/**
 * Parses CREX/Cricbuzz Extras line while strictly ignoring "Catch Drops (2)" on the right!
 * Validates total == sum(w + nb + b + lb + p).
 */
export function parseExtrasRow(rawText) {
    // Strip "Catch Drops (N)" on the right before parsing extras parts
    const clean = String(rawText || '')
        .replace(/catch\s+drops?\s*\(\s*\d+\s*\)/gi, '')
        .replace(/[|]/g, '1')
        .replace(/\s+/g, ' ')
        .trim();
    if (!/extras/i.test(clean)) return null;

    // Slice everything after the word "Extras"
    const afterExtrasRaw = clean.replace(/^.*?extras[:\s\-.]*/i, '').trim();
    if (!afterExtrasRaw) return null;

    // Normalize common OCR confusions inside breakdown parts: "1b 3" / "Ib 3" -> "lb 3", "b o" -> "b 0", "8b 0" -> "8 b 0"
    const normRest = afterExtrasRaw
        .replace(/([0-9oO]{1,3})(?=(?:lb|nb|wd|pen|[bwp])\s*[0-9oO])/gi, '$1 ')
        .replace(/(?:^|[,\s(])(?:1|I)b\s*([0-9oO]+)/g, ' lb $1')
        .replace(/\b(b|lb|w|wd|nb|p|pen)\s*[oO]\b/gi, '$1 0')
        .replace(/\b(b|lb|w|wd|nb|p|pen)\s*[lI]\b/gi, '$1 1')
        .replace(/\b(b|lb|w|wd|nb|p|pen)\s*[sS]\b/gi, '$1 5');

    // Parse breakdown parts FIRST so even if bold total "8" was OCR'd as "B" or dropped, partsSum (e.g. lb 3 + w 5 = 8) still succeeds!
    const bM = normRest.match(/(?:(?:^|[,\s(])b\s*(\d+)|(\d+)\s*b\b)/i);
    const lbM = normRest.match(/(?:\blb\s*(\d+)|(\d+)\s*lb\b)/i);
    const wM = normRest.match(/(?:\b(?:w|wd)\s*(\d+)|(\d+)\s*(?:w|wd)\b)/i);
    const nbM = normRest.match(/(?:\bnb\s*(\d+)|(\d+)\s*nb\b)/i);
    const pM = normRest.match(/(?:\b(?:p|pen)\s*(\d+)|(\d+)\s*(?:p|pen)\b)/i);

    const b = parseInt(bM?.[1] || bM?.[2] || '0', 10) || 0;
    const lb = parseInt(lbM?.[1] || lbM?.[2] || '0', 10) || 0;
    const w = parseInt(wM?.[1] || wM?.[2] || '0', 10) || 0;
    const nb = parseInt(nbM?.[1] || nbM?.[2] || '0', 10) || 0;
    const p = parseInt(pM?.[1] || pM?.[2] || '0', 10) || 0;
    const partsSum = b + lb + w + nb + p;
    const hasParts = Boolean(bM || lbM || wM || nbM || pM);

    // Extract leading total number right after "Extras" (handles "8 b 0", "13 b 1", "(8)", or OCR "B"/"&" for "8")
    let extTotal = null;
    const leadNumM = normRest.match(/^\(?\s*([0-9oO]{1,3})(?:\s|\(|$)/);
    if (leadNumM) {
        const parsed = parseInt(leadNumM[1].replace(/[oO]/g, '0'), 10);
        if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 120) extTotal = parsed;
    } else if (/^[B&8]\s+(?:b|lb|w|wd|nb|p)/i.test(normRest)) {
        extTotal = 8;
    }

    // If breakdown parts exist and leading total was missing OR garbled while partsSum is sane, trust partsSum!
    if (hasParts && (extTotal === null || (extTotal !== partsSum && partsSum >= 0 && partsSum <= 120))) {
        if (extTotal === null) extTotal = partsSum;
    }
    if (extTotal === null || extTotal < 0 || extTotal > 120) return null;

    const nonZeroParts = [];
    if (b > 0) nonZeroParts.push(`b ${b}`);
    if (lb > 0) nonZeroParts.push(`lb ${lb}`);
    if (w > 0) nonZeroParts.push(`w ${w}`);
    if (nb > 0) nonZeroParts.push(`nb ${nb}`);
    if (p > 0) nonZeroParts.push(`p ${p}`);
    const detail = nonZeroParts.length > 0 ? nonZeroParts.join(', ') : (hasParts ? 'b 0, lb 0, w 0, nb 0, p 0' : '');

    return {
        total: extTotal,
        b, lb, w, nb, p,
        detail,
        source: 'ocr_extras_row',
        partsValid: !hasParts || partsSum === extTotal,
        partsSum
    };
}

/**
 * Deterministic single-frame parser with STRICT scan-mode isolation (Addendum v3 Section 1).
 */
export function extractStructuredScorecardFromLayout(words, visualProfile, options = {}) {
    const scanMode = options.scanMode || 'auto'; // 'auto' | 'bat' | 'bowl' | 'session' | 'fow'
    const allowBat = scanMode === 'auto' || scanMode === 'bat';
    const allowBowl = scanMode === 'auto' || scanMode === 'bowl';
    const allowSession = scanMode === 'auto' || scanMode === 'session';
    const allowFow = scanMode === 'auto' || scanMode === 'fow';

    const provider = visualProfile?.provider || 'crex-dark';
    const prior = CANONICAL_LAYOUT_PRIORS[provider] || CANONICAL_LAYOUT_PRIORS['generic-dark'];

    const rows = clusterWordsIntoRows(words, visualProfile);
    const pageInfo = classifyPageType(rows, visualProfile);

    if (pageInfo.unsupported) {
        return {
            provider,
            theme: visualProfile?.theme || 'dark',
            scanMode,
            pageType: PAGE_TYPES.UNSUPPORTED,
            unsupported: true,
            message: pageInfo.message,
            activeTab: pageInfo.activeTab,
            batters: [], bowlers: [], fow: [],
            sessionTablesByInnings: { 1: [], 2: [] },
            inningsScoreHeader: {},
            matchResult: null,
            warnings: [pageInfo.message],
            fowStageLog: { rawLinesInFowSection: [], parsedFowRows: [] }
        };
    }

    const { headerTeams, pillButtons, appBarMeta, pillRowBottomY } = extractCommonHeader(rows, visualProfile);

    // Dynamic sticky zone bottom edge on Scorecard pages (discard rows clipped under sticky pills or bottom bar!)
    const stickyBottomY = pageInfo.pageType === PAGE_TYPES.SCORECARD
        ? (visualProfile?.stickyBottomY || pillRowBottomY || null)
        : null;
    const gestureTopY = visualProfile?.gestureTopY || 0.968;

    const batters = [];
    const bowlers = [];
    const fow = [];
    const powerplay = [];
    const didNotBat = [];
    const sessionTablesByInnings = { 1: [], 2: [] };
    const sessionTeamLabels = { 1: null, 2: null };
    const fowStageLog = { rawLinesInFowSection: [], parsedFowRows: [] };
    const clippedRowsDiscarded = [];
    const sectionWarnings = [];

    let extras = null;
    let totalMeta = null;
    let matchResult = null;
    let matchResultText = '';
    let fowSectionBox = null;
    let extrasRowBox = null;

    let activeSection = pageInfo.pageType === PAGE_TYPES.SUMMARY_SESSION ? 'session_table' : 'preamble';
    let currentSessionInnings = 1;
    const learnedCols = getLearnedLayoutPriors(provider, visualProfile?.aspectBucket || 'standard');
    let activeBatCols = { ...prior.batCols, ...(learnedCols?.batCols || {}) };
    let activeBowlCols = { ...prior.bowlCols, ...(learnedCols?.bowlCols || {}) };
    let activeFowCols = { ...prior.fowCols };
    let activeSessionCols = { ...prior.sessionCols, ...(learnedCols?.sessionCols || {}) };
    let pendingBatter = null;
    let headerCalibrationEvents = 0;

    const matchTeams = options.matchTeams || null;
    const probeChevronDir = typeof options.probeChevronDir === 'function' ? options.probeChevronDir : null;
    const teamHeaderBars = [];
    let firstTableRowY = null;
    let totalRowMeta = null;

    let detectedActiveInnings = visualProfile?.activeInnings || null;

    const inningsScoreHeader = {};
    if (pillButtons[1]) inningsScoreHeader[1] = { ...pillButtons[1], team: pillButtons[1].code };
    if (pillButtons[2]) inningsScoreHeader[2] = { ...pillButtons[2], team: pillButtons[2].code };

    if (detectedActiveInnings && inningsScoreHeader[detectedActiveInnings]) {
        const sc = inningsScoreHeader[detectedActiveInnings];
        totalMeta = { runs: sc.totalRuns, wkts: sc.wickets, overs: parseFloat(sc.overs), oversStr: sc.overs, team: sc.team, source: 'innings_header' };
    }

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        const txt = row.text;
        const low = txt.toLowerCase();

        // 1. Skip app bar, top nav tabs, and sticky innings switcher pills (already read in extractCommonHeader)
        if (row.nyc < 0.16 && /\b(info|live|scorecard|squads|overs|commentary|summary|graphs|points|vs)\b/i.test(low)) continue;
        if (row.nyc >= 0.23 && row.nyc <= 0.39 && row.words.some(w => w.color?.tag === 'innings_pill_active')) continue;

        // 2. Always parse result banner cleanly (read-only in single-section modes!)
        if (isNonPlayerLine(txt) && !/^(extras|total|fall\s+of\s+wickets|partnerships?|did\s+not\s+bat|yet\s+to\s+bat|session\s+table|powerplay|poll\s+results|total\s+votes)\b/i.test(low)) {
            const parsedRes = parseMatchResult(txt, headerTeams, visualProfile?.trophySide || null);
            if (parsedRes) {
                matchResult = matchResult
                    ? { ...matchResult, ...Object.fromEntries(Object.entries(parsedRes).filter(([, v]) => v !== null)) }
                    : parsedRes;
            }
            if (row.nyc < 0.32) matchResultText = matchResultText ? `${matchResultText} ${txt}` : txt;
            continue;
        }

        // 3. Sticky-zone & gesture-bar partial-row guard on Scorecard pages (Section 3)
        if (stickyBottomY !== null && row.ny0 < stickyBottomY) {
            if (row.ny1 > stickyBottomY - 0.005) {
                clippedRowsDiscarded.push({ reason: 'intersects_sticky_pills', ny0: Number(row.ny0.toFixed(3)), text: txt });
            }
            continue;
        }
        if (row.ny1 > gestureTopY) {
            clippedRowsDiscarded.push({ reason: 'intersects_gesture_bar', ny1: Number(row.ny1.toFixed(3)), text: txt });
            continue;
        }

        // 4. CREX Session Table innings heading ("SYT - 1st Inn", "SYS - 2nd Inn")
        const sessHead = parseCrexSessionInningsHeading(txt);
        if (sessHead) {
            currentSessionInnings = sessHead.inningsNumber;
            sessionTeamLabels[sessHead.inningsNumber] = sessHead.teamCode;
            activeSection = 'session_table';
            if (headerTeams.left?.code === sessHead.teamCode && headerTeams.left.totalRuns != null) {
                inningsScoreHeader[sessHead.inningsNumber] = { type: 'INNINGS_SCORE', inningsNumber: sessHead.inningsNumber, team: headerTeams.left.code, code: headerTeams.left.code, totalRuns: headerTeams.left.totalRuns, wickets: headerTeams.left.wickets, overs: headerTeams.left.overs };
            } else if (headerTeams.right?.code === sessHead.teamCode && headerTeams.right.totalRuns != null) {
                inningsScoreHeader[sessHead.inningsNumber] = { type: 'INNINGS_SCORE', inningsNumber: sessHead.inningsNumber, team: headerTeams.right.code, code: headerTeams.right.code, totalRuns: headerTeams.right.totalRuns, wickets: headerTeams.right.wickets, overs: headerTeams.right.overs };
            }
            continue;
        }

        // 5. Cricbuzz / CREX team innings header bar: collect ALL headers and track collapsed ('down') vs expanded ('up')
        if (!/^total\b/i.test(low) && !/^extras\b/i.test(low)) {
            const tmNameM = txt.match(/^([A-Za-z][A-Za-z .'-]{2,32}?)\s+(?=\d{1,3}\s*[-\/]\s*\d{1,2})/);
            const parsedHdr = tmNameM ? parseInningsTotalString(txt.slice(tmNameM[0].length)) : null;
            if (tmNameM && parsedHdr && !isNonPlayerLine(tmNameM[1]) && row.nyc < 0.45) {
                const hdrTeam = cleanPlayerName(tmNameM[1]);
                let chevronDir = probeChevronDir ? probeChevronDir(row.nyc) : null;
                if (!chevronDir) {
                    if (/[\^▴▲]\s*$/.test(txt)) chevronDir = 'up';
                    else if (/[vV▾▼]\s*$/.test(txt)) chevronDir = 'down';
                }
                const mappedInn = matchTeamToInnings(hdrTeam, matchTeams);
                const barObj = {
                    team: hdrTeam,
                    runs: parsedHdr.runs,
                    wkts: parsedHdr.wkts,
                    overs: parsedHdr.overs,
                    oversStr: parsedHdr.oversStr,
                    nyc: row.nyc,
                    chevronDir,
                    mappedInn,
                    source: 'innings_header'
                };
                teamHeaderBars.push(barObj);
                if (mappedInn === 1 || mappedInn === 2) {
                    inningsScoreHeader[mappedInn] = {
                        type: 'INNINGS_SCORE',
                        inningsNumber: mappedInn,
                        team: hdrTeam,
                        code: hdrTeam,
                        totalRuns: parsedHdr.runs,
                        wickets: parsedHdr.wkts,
                        overs: parsedHdr.oversStr || (parsedHdr.overs != null ? String(parsedHdr.overs) : null)
                    };
                }
                continue;
            }
        }

        // 6. Section & Column Headers
        const hdr = detectHeaderColumnAnchors(row);
        if (hdr) {
            pendingBatter = null;
            if (hdr.kind === 'session_table') {
                activeSection = 'session_table';
                if (Object.keys(hdr.cols).length >= 2) { activeSessionCols = { ...activeSessionCols, ...hdr.cols }; headerCalibrationEvents++; }
                continue;
            }
            if (hdr.kind === 'batting') {
                if (firstTableRowY === null) firstTableRowY = row.nyc;
                activeSection = 'batting';
                if (Object.keys(hdr.cols).length >= 3) { activeBatCols = { ...activeBatCols, ...hdr.cols }; headerCalibrationEvents++; }
                continue;
            }
            if (hdr.kind === 'bowling') {
                if (firstTableRowY === null) firstTableRowY = row.nyc;
                activeSection = 'bowling';
                if (Object.keys(hdr.cols).length >= 3) { activeBowlCols = { ...activeBowlCols, ...hdr.cols }; headerCalibrationEvents++; }
                continue;
            }
            if (hdr.kind === 'fow') {
                if (firstTableRowY === null) firstTableRowY = row.nyc;
                activeSection = 'fow';
                if (!fowSectionBox) fowSectionBox = { ny0: row.ny0, ny1: gestureTopY };
                if (Object.keys(hdr.cols).length >= 2) { activeFowCols = { ...activeFowCols, ...hdr.cols }; headerCalibrationEvents++; }
                continue;
            }
            if ((hdr.kind === 'partnerships' || hdr.kind === 'powerplay') && fowSectionBox) {
                fowSectionBox.ny1 = Math.min(fowSectionBox.ny1, row.ny0);
            }
            activeSection = hdr.kind;
            continue;
        }

        // 7. Extras Row (only captured when batting is allowed!)
        if (/^extras\b/i.test(low)) {
            pendingBatter = null;
            if (allowBat) {
                extrasRowBox = { ny0: Math.max(0.05, row.ny0 - 0.012), ny1: Math.min(gestureTopY, row.ny1 + 0.012) };
                const parsedExt = parseExtrasRow(txt);
                if (parsedExt) {
                    extras = parsedExt;
                    if (!parsedExt.partsValid) {
                        sectionWarnings.push(`Extras breakdown mismatch: total ${parsedExt.total} != sum(parts) ${parsedExt.partsSum}`);
                    }
                }
            }
            continue;
        }

        // 8. Total Row (authoritative source — handles "142-6 (20.0)", "142/6 (20)", "142-6", all-out "142 (19.3)")
        if (/^total\b/i.test(low)) {
            pendingBatter = null;
            if (firstTableRowY === null) firstTableRowY = row.nyc;
            const parsedTot = parseInningsTotalString(txt);
            if (parsedTot) {
                totalRowMeta = {
                    runs: parsedTot.runs,
                    wkts: parsedTot.wkts,
                    overs: parsedTot.overs ?? null,
                    oversStr: parsedTot.oversStr ?? null,
                    source: 'total_row'
                };
            }
            continue;
        }

        // 9. Isolated Non-Scorecard Sections (Partnerships, Poll Results, DID NOT BAT 2-col grid)
        if (activeSection === 'fan_poll' || activeSection === 'partnerships') continue;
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

        // 10. Session Table Rows — STRICTLY gated by allowSession!
        if (activeSection === 'session_table' || (pageInfo.pageType === PAGE_TYPES.SUMMARY_SESSION && /^\d{1,2}\s*overs?\b/i.test(low))) {
            if (allowSession) {
                const sessRow = parseCrexSessionRow(row, activeSessionCols);
                if (sessRow) {
                    if (currentSessionInnings === 1 && sessionTablesByInnings[1].some(r => r.over >= sessRow.over)) {
                        currentSessionInnings = 2;
                    }
                    sessionTablesByInnings[currentSessionInnings].push(sessRow);
                    activeSection = 'session_table';
                    continue;
                }
            }
            if (activeSection === 'session_table') continue;
        }

        // 11. Fall of Wickets Rows — STRICTLY gated by allowFow!
        if (activeSection === 'fow' || (allowFow && activeSection === 'preamble')) {
            if (allowFow) {
                if (activeSection === 'fow') {
                    fowStageLog.rawLinesInFowSection.push({ nyc: Number(row.nyc.toFixed(3)), text: txt });
                }
                const fowEv = parseFallOfWicketRow(row, { provider, inConfirmedFowSection: activeSection === 'fow' });
                if (fowEv) {
                    fow.push(fowEv);
                    fowStageLog.parsedFowRows.push({ wicket: fowEv.wicket, score: fowEv.score, over: fowEv.over, overNumber: fowEv.overNumber, phase: fowEv.phase, batsman: fowEv.batsman });
                    if (!fowSectionBox) fowSectionBox = { ny0: Math.max(stickyBottomY || 0.28, row.ny0 - 0.04), ny1: gestureTopY };
                    activeSection = 'fow';
                    continue;
                }
            }
            if (activeSection === 'fow') continue;
        }

        // 12. Dismissal Sub-Line Under Active Batter — STRICTLY gated by allowBat!
        if (allowBat && (activeSection === 'batting' || activeSection === 'preamble') && pendingBatter) {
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
                    if (info.dismissalMode === 'retired_out') pendingBatter.retiredOut = true;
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

        // 13. Batting / Bowling Row Extraction — STRICTLY gated by allowBat / allowBowl!
        if (!allowBat && !allowBowl) continue;
        if (activeSection === 'fow' || activeSection === 'partnerships' || activeSection === 'powerplay' || activeSection === 'did_not_bat' || activeSection === 'fan_poll') continue;
        if (isNonPlayerLine(txt)) continue;
        // Never allow Fall of Wickets or Partnerships rows to create batters (even if header scrolled off-screen!)
        if (/\d+\s*\(\s*\d+\s*\)/.test(txt)) continue;
        if (parseFallOfWicketRow(row, { provider }) !== null) continue;

        const leftNameWords = row.words.filter(w => w.nxc < prior.nameMaxX);
        const rightStatWords = row.words.filter(w => w.nxc >= 0.44 && w.nxc <= prior.chevronMinX && !(w.nxc > 0.90 && /^[vVyY^<>▴▾▲▼]+$/.test(String(w.text || '').trim())));
        if (leftNameWords.length === 0 || rightStatWords.length < 3) continue;

        const rightBlueWords = row.words.filter(w => w.nxc > 0.62 && w.color?.tag === 'player_link_blue');
        if (rightBlueWords.length >= 1) continue;

        const blueLeftWords = leftNameWords.filter(w => w.color?.tag === 'player_link_blue');
        const nameSourceWords = (blueLeftWords.length > 0 && (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light'))
            ? blueLeftWords
            : leftNameWords.filter(w => !/^\d+(\.\d+)?$/.test(w.text.trim()));
        const rawNameJoin = nameSourceWords.map(w => w.text).join(' ');
        const { name: candidateName, isCaptain, isKeeper } = parsePlayerNameAndFlags(rawNameJoin);
        if (!isValidPlayerName(candidateName)) continue;

        let rowSection = activeSection;
        if (rowSection === 'preamble') {
            const batTest = mapNumericWordsToColumns(rightStatWords, activeBatCols, prior.batBands || null, 0.065);
            const bowlTest = mapNumericWordsToColumns(rightStatWords, activeBowlCols, prior.bowlBands || null, 0.065);
            const batHits = ['r', 'b', 'fours', 'sixes', 'sr'].filter(k => batTest[k]).length;
            const bowlHits = ['o', 'm', 'r', 'w', 'er'].filter(k => bowlTest[k]).length;

            const oRawStr = bowlTest.o?.cleaned || '';
            const oVal = bowlTest.o?.val;
            const mVal = bowlTest.m?.val;
            const wVal = bowlTest.w?.val;
            const erVal = bowlTest.er?.val;
            const srVal = batTest.sr?.val;

            // Detect genuine bowling row vs batting row by structure (NEVER force a batting row into bowling or vice-versa!)
            const looksBowling = bowlHits >= 4 && (
                /^\d{1,2}\.[0-5]$/.test(oRawStr) ||
                (oVal !== undefined && oVal > 0 && oVal <= 20 && (mVal === undefined || mVal <= 5) && wVal !== undefined && wVal <= 10 && erVal !== undefined && erVal <= 36 && (srVal === undefined || srVal < 36))
            );
            const looksBatting = !looksBowling && batHits >= 4;

            if (looksBowling && allowBowl) rowSection = 'bowling';
            else if (looksBatting && allowBat) rowSection = 'batting';
            else continue;
        }

        if (rowSection === 'batting' && allowBat) {
            const cols = mapNumericWordsToColumns(rightStatWords, activeBatCols, prior.batBands || null, 0.065);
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
                    isCaptain,
                    isKeeper,
                    r, b, fours, sixes,
                    ocrSr: sr,
                    dismissalMode: hasCrexNotOutBar ? 'not_out' : 'out',
                    status: hasCrexNotOutBar ? 'not_out' : 'out',
                    hasDismissalText: hasCrexNotOutBar,
                    inConfirmedBatSection: activeSection === 'batting',
                    dismissalText: hasCrexNotOutBar ? 'Not out' : '',
                    dismissedBy: '',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings || options.targetInnings || 1,
                    battingTeamCode: null,
                    confidence: Math.round(rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length))
                };
                batters.push(batEntry);
                pendingBatter = batEntry;
            }
        } else if (rowSection === 'bowling' && allowBowl) {
            const cols = mapNumericWordsToColumns(rightStatWords, activeBowlCols, prior.bowlBands || null, 0.065);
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
                    isCaptain,
                    isKeeper,
                    o, rawO, m, r, w,
                    ocrEr: er,
                    bowlType: 'pace',
                    nyc: row.nyc,
                    inningsNumber: detectedActiveInnings || options.targetInnings || 1,
                    bowlingTeamCode: null,
                    confidence: Math.round(rightStatWords.reduce((acc, w) => acc + (w.conf ?? 80), 0) / Math.max(1, rightStatWords.length))
                });
            }
        }
    }

    if (headerTeams.left?.totalRuns != null && !inningsScoreHeader[1] && !inningsScoreHeader[2]) {
        inningsScoreHeader[1] = { type: 'INNINGS_SCORE', inningsNumber: 1, team: headerTeams.left.code, code: headerTeams.left.code, totalRuns: headerTeams.left.totalRuns, wickets: headerTeams.left.wickets, overs: headerTeams.left.overs };
        if (headerTeams.right?.totalRuns != null) {
            inningsScoreHeader[2] = { type: 'INNINGS_SCORE', inningsNumber: 2, team: headerTeams.right.code, code: headerTeams.right.code, totalRuns: headerTeams.right.totalRuns, wickets: headerTeams.right.wickets, overs: headerTeams.right.overs };
        }
    }

    let expandedHeader = null;
    if (teamHeaderBars.length > 0) {
        const tableCutoffY = firstTableRowY ?? 0.99;
        const barsAboveTable = teamHeaderBars.filter(b => b.nyc < tableCutoffY);
        const candidates = barsAboveTable.length > 0 ? barsAboveTable : teamHeaderBars;

        const upBars = candidates.filter(b => b.chevronDir === 'up');
        if (upBars.length === 1) {
            expandedHeader = upBars[0];
        } else if (totalRowMeta) {
            const totMatch = candidates.find(b => b.runs === totalRowMeta.runs && b.wkts === totalRowMeta.wkts);
            if (totMatch) expandedHeader = totMatch;
        }
        if (!expandedHeader) {
            const nonDown = candidates.filter(b => b.chevronDir !== 'down');
            const pool = nonDown.length > 0 ? nonDown : candidates;
            expandedHeader = pool[pool.length - 1];
        }

        if (teamHeaderBars.length >= 2) {
            if (!teamHeaderBars[0].mappedInn) teamHeaderBars[0].mappedInn = 1;
            if (!teamHeaderBars[1].mappedInn) teamHeaderBars[1].mappedInn = 2;
            for (const b of teamHeaderBars) {
                if ((b.mappedInn === 1 || b.mappedInn === 2) && !inningsScoreHeader[b.mappedInn]) {
                    inningsScoreHeader[b.mappedInn] = {
                        type: 'INNINGS_SCORE',
                        inningsNumber: b.mappedInn,
                        team: b.team,
                        code: b.team,
                        totalRuns: b.runs,
                        wickets: b.wkts,
                        overs: b.oversStr || (b.overs != null ? String(b.overs) : null)
                    };
                }
            }
        }
    }

    if (expandedHeader) {
        const expInn = expandedHeader.mappedInn || matchTeamToInnings(expandedHeader.team, matchTeams);
        if (expInn === 1 || expInn === 2) {
            detectedActiveInnings = expInn;
        }
        totalMeta = {
            team: expandedHeader.team,
            runs: totalRowMeta?.runs ?? expandedHeader.runs,
            wkts: totalRowMeta?.wkts ?? expandedHeader.wkts,
            overs: totalRowMeta?.overs ?? expandedHeader.overs,
            oversStr: totalRowMeta?.oversStr ?? expandedHeader.oversStr,
            source: totalRowMeta ? 'total_row' : 'innings_header'
        };
        if (totalRowMeta && (totalRowMeta.runs !== expandedHeader.runs || totalRowMeta.wkts !== expandedHeader.wkts)) {
            sectionWarnings.push(`Expanded header (${expandedHeader.team} ${expandedHeader.runs}-${expandedHeader.wkts}) differs from Total row (${totalRowMeta.runs}-${totalRowMeta.wkts})`);
        }
    } else if (totalRowMeta) {
        totalMeta = {
            ...(totalMeta || {}),
            ...totalRowMeta,
            source: 'total_row'
        };
    }

    const finalInningsNo = detectedActiveInnings || options.targetInnings || 1;
    const expandedTeamName = expandedHeader?.team || inningsScoreHeader[finalInningsNo]?.team || null;
    const selectedTeamCode = inningsScoreHeader[finalInningsNo]?.code || expandedTeamName || null;
    const bowlingTeamCode = finalInningsNo === 1
        ? (inningsScoreHeader[2]?.code || matchTeams?.[2] || null)
        : (finalInningsNo === 2 ? (inningsScoreHeader[1]?.code || matchTeams?.[1] || null) : null);

    batters.forEach(b => {
        delete b._awaitingTail;
        b.inningsNumber = finalInningsNo;
        if (expandedTeamName) b.battingTeamCode = expandedTeamName;
    });
    bowlers.forEach(bw => {
        bw.inningsNumber = finalInningsNo;
        if (bowlingTeamCode) bw.bowlingTeamCode = bowlingTeamCode;
    });

    // Strict Single-Section Not-Found Detection (Section 1: never fall back to another extractor!)
    const totalSessFound = sessionTablesByInnings[1].length + sessionTablesByInnings[2].length;
    let sectionNotFound = false;
    let sectionNotFoundMessage = null;
    if (scanMode === 'bat' && batters.length === 0) {
        sectionNotFound = true;
        sectionNotFoundMessage = 'No batting section found in this screenshot';
    } else if (scanMode === 'bowl' && bowlers.length === 0) {
        sectionNotFound = true;
        sectionNotFoundMessage = 'No bowling section found in this screenshot';
    } else if (scanMode === 'session' && totalSessFound === 0) {
        sectionNotFound = true;
        sectionNotFoundMessage = 'No session table found in this screenshot';
    } else if (scanMode === 'fow' && fow.length === 0) {
        sectionNotFound = true;
        sectionNotFoundMessage = 'No FOW found in this screenshot';
    }

    return {
        provider,
        theme: visualProfile?.theme || 'dark',
        scanMode,
        pageType: pageInfo.pageType,
        unsupported: false,
        sectionNotFound,
        sectionNotFoundMessage,
        activeTab: pageInfo.activeTab,
        activeInnings: finalInningsNo,
        detectedInnings: detectedActiveInnings,
        expandedTeam: expandedTeamName,
        teamHeaderBars,
        appBarMeta,
        headerTeams,
        inningsScoreHeader,
        selectedTeamCode,
        bowlingTeamCode,
        stickyBottomY,
        fowSectionBox,
        extrasRowBox,
        clippedRowsDiscarded,
        calibratedHeaders: headerCalibrationEvents,
        activeBatCols, activeBowlCols, activeSessionCols,
        matchResult, matchResultText,
        totalMeta: totalMeta ? (({ _matchedTarget, ...rest }) => rest)(totalMeta) : null, extras, didNotBat,
        batters, bowlers, fow, powerplay,
        sessionTablesByInnings, sessionTeamLabels,
        fowStageLog,
        warnings: sectionWarnings
    };
}
