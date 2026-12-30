/**
 * PitchStats Pro V111 — Self-Healing Auto-Model Gemini Vision API Extractor (`ocr-gemini.js`)
 *
 * - Dynamically queries `/v1beta/models` for live `generateContent` models on this API key.
 * - Permanently excludes deprecated `gemini-2.0-*` models (never returns 2.0 404).
 * - Self-heals if Google returns a recommended replacement model inside a 404 error message.
 * - Stores API key & active working model ONLY in local browser storage (`localStorage`).
 */

import {
    PAGE_TYPES,
    cleanPlayerName,
    parsePlayerNameAndFlags,
    parseDismissalLineText,
    parseInningsTotalString,
    matchTeamToInnings
} from './ocr-layout.js?v=125';
import { parseCricketOverBall, getPhaseKeyForOverBall } from './ocr-fow-engine.js?v=125';

export const GEMINI_MODULE_VERSION = 'v125';
export const GEMINI_API_KEY_STORAGE = 'pitchstats_gemini_api_key_v1';
export const GEMINI_MODEL_CACHE_KEY = 'pitchstats_gemini_active_model_v2';

const FALLBACK_GEMINI_MODELS = [
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3.0-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite'
];

export function getCachedGeminiModel() {
    try {
        const m = String(localStorage.getItem(GEMINI_MODEL_CACHE_KEY) || '').trim();
        if (!m || /gemini-2\.0/i.test(m)) return '';
        return m;
    } catch (e) {
        return '';
    }
}

export function setCachedGeminiModel(modelId) {
    const clean = String(modelId || '').replace(/^models\//i, '').trim();
    try {
        if (clean && !/gemini-2\.0/i.test(clean)) localStorage.setItem(GEMINI_MODEL_CACHE_KEY, clean);
        else localStorage.removeItem(GEMINI_MODEL_CACHE_KEY);
    } catch (e) {}
    return clean;
}

function rankVisionModelScore(modelId) {
    const id = String(modelId || '').toLowerCase();
    // Permanently exclude retired 1.0/1.5/2.0 & non-vision/non-JSON specialized models
    if (/(embedding|embed|aqa|imagen|veo|tts|audio|live|native-audio|robotics|computer-use|learnlm|gemma|bison|gecko|text-|vision-001|gemini-1\.|gemini-2\.0)/i.test(id)) {
        return -1;
    }
    if (!id.startsWith('gemini-')) return -1;

    const vm = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
    const major = vm ? parseInt(vm[1], 10) : 0;
    const minor = vm && vm[2] ? parseInt(vm[2], 10) : 0;
    const verScore = major * 100 + minor * 10;

    let score = verScore;
    if (id.includes('flash') && !id.includes('lite')) score += 60;
    else if (id.includes('flash-lite') || id.includes('lite')) score += 45;
    else if (id.includes('pro')) score += 25;
    else score += 10;

    if (!/(preview|exp|beta)/i.test(id)) score += 12;
    if (!/-\d{2,4}$/.test(id)) score += 5;
    return score;
}

function extractRecommendedModelFromError(errMsg) {
    const m = String(errMsg || '').match(/\bmodels\/(gemini-[a-z0-9._-]+)\b/i);
    if (!m) return null;
    const id = m[1].trim();
    if (/gemini-2\.0/i.test(id)) return null;
    return id;
}

export async function discoverAvailableGeminiModels(apiKey) {
    const cleanKey = String(apiKey || getSavedGeminiApiKey() || '').trim();
    const cached = getCachedGeminiModel();
    const ordered = [];
    const seen = new Set();
    const pushModel = (m) => {
        const clean = String(m || '').replace(/^models\//i, '').trim();
        if (clean && !/gemini-2\.0/i.test(clean) && !seen.has(clean)) {
            seen.add(clean);
            ordered.push(clean);
        }
    };

    if (cached) pushModel(cached);

    let discoveredLive = [];
    let listError = null;
    if (cleanKey && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}&pageSize=100`;
            const resp = await fetch(url, { method: 'GET', cache: 'no-store', ...(controller ? { signal: controller.signal } : {}) });
            if (timer) clearTimeout(timer);
            if (resp.ok) {
                const data = await resp.json();
                const rawList = Array.isArray(data?.models) ? data.models : [];
                const ranked = [];
                for (const m of rawList) {
                    const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
                    if (!methods.includes('generateContent')) continue;
                    const id = String(m?.name || '').replace(/^models\//i, '').trim();
                    const sc = rankVisionModelScore(id);
                    if (sc > 0) ranked.push({ id, sc });
                }
                ranked.sort((a, b) => b.sc - a.sc);
                discoveredLive = ranked.map(x => x.id);
                for (const id of discoveredLive.slice(0, 8)) pushModel(id);
            } else {
                const ej = await resp.json().catch(() => ({}));
                listError = `list(${resp.status}): ${ej?.error?.message || resp.statusText}`;
            }
        } catch (e) {
            if (timer) clearTimeout(timer);
            listError = `list: ${e?.message || e}`;
        }
    }

    for (const fm of FALLBACK_GEMINI_MODELS) pushModel(fm);
    return { models: ordered, discoveredLive, listError };
}

export function getSavedGeminiApiKey() {
    try {
        return String(localStorage.getItem(GEMINI_API_KEY_STORAGE) || '').trim();
    } catch (e) {
        return '';
    }
}

export function setSavedGeminiApiKey(rawKey) {
    const clean = String(rawKey || '').trim();
    try {
        if (clean) localStorage.setItem(GEMINI_API_KEY_STORAGE, clean);
        else localStorage.removeItem(GEMINI_API_KEY_STORAGE);
        localStorage.removeItem(GEMINI_MODEL_CACHE_KEY);
    } catch (e) {}
    return clean;
}

export function clearSavedGeminiApiKey() {
    return setSavedGeminiApiKey('');
}

export function hasGeminiApiKey() {
    return getSavedGeminiApiKey().length >= 16;
}

async function fileToBase64Payload(file) {
    let originalWidth = 0;
    let originalHeight = 0;
    // Always normalize screenshot into crisp, fast image/jpeg (<= 1920px) so mobile uploads never fail on HEIC/huge PNGs
    try {
        const bmp = await createImageBitmap(file);
        originalWidth = bmp.width;
        originalHeight = bmp.height;
        const maxSide = Math.max(bmp.width, bmp.height);
        const scale = maxSide > 1280 ? (1280 / maxSide) : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bmp.width * scale));
        canvas.height = Math.max(1, Math.round(bmp.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        canvas.width = canvas.height = 0;
        bmp.close();
        const b64 = dataUrl.split(',')[1];
        if (b64 && b64.length > 100) {
            return { mimeType: 'image/jpeg', base64: b64, originalWidth, originalHeight };
        }
    } catch (e) {}

    const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const res = String(reader.result || '');
            const idx = res.indexOf(',');
            resolve(idx >= 0 ? res.slice(idx + 1) : res);
        };
        reader.onerror = () => reject(new Error('Failed to read screenshot file'));
        reader.readAsDataURL(file);
    });

    const rawMime = String(file.type || '').toLowerCase();
    const safeMime = (rawMime === 'image/png' || rawMime === 'image/webp' || rawMime === 'image/jpeg') ? rawMime : 'image/jpeg';
    return { mimeType: safeMime, base64, originalWidth, originalHeight };
}

function buildCricketExtractionPrompt(options = {}) {
    const scanMode = options.scanMode || 'auto';
    const matchTeams = options.matchTeams || {};
    const teamHint = (matchTeams[1] || matchTeams[2])
        ? `Match teams: Innings 1 = "${matchTeams[1] || 'Unknown'}", Innings 2 = "${matchTeams[2] || 'Unknown'}".`
        : '';

    return `Extract cricket scorecard data from this CREX or Cricbuzz mobile screenshot into strict JSON.
${teamHint}
scanMode: "${scanMode}" ("auto"=all visible sections; "bat"=batting+extras+total+headers; "bowl"=bowling+headers; "fow"=fall of wickets+headers; "session"=CREX session tables+headers).

STRICT ANTI-CONFUSION RULES:
1. EXPANDED vs COLLAPSED TEAM HEADERS:
   - If two team header bars appear (e.g. "Sydney Sixers 169-7 (20.0) v" collapsed and "Brisbane Heat 142-6 (20.0) ^" expanded), include BOTH in "inningsHeaders".
   - Set "isExpanded": true ONLY on the team whose chevron points UP (^) or whose Batter/Bowler/FOW table is directly below it. Set "expandedTeam" to that exact team name.
   - NEVER assign the collapsed team's runs/wickets to the expanded team's batters.
2. EXTRAS ROW (CRITICAL — NEVER SKIP):
   - Always check directly below the last batter for the "Extras" row (e.g. "Extras 8 b 0, lb 3, w 5, nb 0, p 0" or "Extras 10 (b 1, lb 1, w 8)").
   - Return exact integer "total" AND exact integers for "b", "lb", "w", "nb", "p" plus "detail" (e.g. "b 1, lb 1, w 8"). Ignore "Catch Drops (N)".
   - Double-check: when all batters and Extras are visible, sum(batters.r) + extras.total MUST equal total.runs!
3. TOTAL ROW:
   - Read "total" strictly from the "Total" row (e.g. "176-7 (20.0)") or the expanded team's header bar. Never guess total.
4. BATTERS (EXACT ORDER, FULL DISMISSAL TEXT):
   - Extract EVERY visible batter row in exact top-to-bottom order with integer r, b, fours, sixes, numeric sr.
   - Keep full dismissal text verbatim: e.g. "c Lachlan Shaw b Joel Davies", "lbw b Jack Edwards", "b Daniel Sams", "c and b Spencer Johnson", "run out (Sutherland/Bairstow)", "Not out".
   - status: "not_out" if not out/batting, "retired_hurt" if retired hurt (not out), "retired_out" if retired out (out), "run_out" if run out, else "out".
   - NEVER create batters from "Did not bat", "Fall of Wickets", "Powerplay", or "Partnerships".
5. BOWLERS & FOW & SESSIONS:
   - Extract EVERY visible bowler row in exact order (o, m, r, w, er).
   - Extract EVERY visible Fall of Wickets row (wicket 1..10, score, over like "0.1" or "18.2", clean batsman name).
   - Extract CREX session table rows (over, min, max, open, pass) if visible.
6. UNSUPPORTED:
   - Only set "unsupported": true if there is zero scorecard/session/FOW data (e.g. commentary/squads/points table).

Return ONLY valid JSON (use null or [] when a section is not visible):
{
  "pageType": "scorecard" | "summary_session" | "unsupported",
  "unsupported": false,
  "unsupportedMessage": null,
  "matchResult": { "winner": null, "margin": null, "margin_type": null, "method": null },
  "expandedTeam": null,
  "inningsHeaders": [
    { "inningsNumber": 1, "team": "Team Name", "runs": 176, "wkts": 7, "overs": "20.0", "isExpanded": true }
  ],
  "total": { "runs": null, "wkts": null, "overs": null, "source": "total_row" },
  "extras": { "total": null, "b": 0, "lb": 0, "w": 0, "nb": 0, "p": 0, "detail": "" },
  "batters": [
    { "name": "David Warner", "isCaptain": false, "isKeeper": false, "r": 40, "b": 25, "fours": 5, "sixes": 2, "sr": 160.0, "status": "out", "dismissalText": "c Harry Manenti b Matt Hennig", "dismissedBy": "Matt Hennig" }
  ],
  "bowlers": [
    { "name": "Mustafizur Rahman", "o": 4, "m": 0, "r": 30, "w": 1, "er": 7.5 }
  ],
  "fow": [
    { "wicket": 1, "score": 25, "over": "3.2", "batsman": "Matthew Gilkes" }
  ],
  "didNotBat": [],
  "sessionTables": {
    "1": { "team": null, "rows": [] },
    "2": { "team": null, "rows": [] }
  }
}`;
}

function stripJsonFences(text) {
    const s = String(text || '').trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) return fence[1].trim();
    const firstBrace = s.indexOf('{');
    const lastBrace = s.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) return s.slice(firstBrace, lastBrace + 1);
    return s;
}

function toIntOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : null;
}

function toNumOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

/**
 * Pure mapper converting Gemini Vision JSON into the exact frame object consumed by `mergeAndValidateExtractions`.
 */
export function convertGeminiPayloadToFrame(rawJson, options = {}) {
    const scanMode = options.scanMode || 'auto';
    const allowBat = scanMode === 'auto' || scanMode === 'bat';
    const allowBowl = scanMode === 'auto' || scanMode === 'bowl';
    const allowSession = scanMode === 'auto' || scanMode === 'session';
    const allowFow = scanMode === 'auto' || scanMode === 'fow';
    const matchTeams = options.matchTeams || null;

    if (!rawJson || typeof rawJson !== 'object') return null;

    if (rawJson.unsupported || rawJson.pageType === 'unsupported') {
        return {
            provider: 'gemini-vision',
            theme: 'dark',
            scanMode,
            pageType: PAGE_TYPES.UNSUPPORTED,
            unsupported: true,
            message: rawJson.unsupportedMessage || 'Unsupported page — upload Scorecard, Summary/Session, or FOW screenshot.',
            batters: [], bowlers: [], fow: [],
            sessionTablesByInnings: { 1: [], 2: [] },
            inningsScoreHeader: {},
            matchResult: null,
            warnings: [],
            fowStageLog: { rawLinesInFowSection: [], parsedFowRows: [] }
        };
    }

    const inningsScoreHeader = {};
    let expandedHeader = null;
    const rawHeaders = Array.isArray(rawJson.inningsHeaders) ? rawJson.inningsHeaders : [];

    rawHeaders.forEach((h, idx) => {
        if (!h) return;
        const hTeam = cleanPlayerName(h.team || '');
        const runs = toIntOrNull(h.runs);
        const wkts = toIntOrNull(h.wkts);
        const ovParsed = h.overs != null ? parseCricketOverBall(String(h.overs), { allowBallSix: false }) : null;
        const ovStr = ovParsed?.over || (h.overs != null ? String(h.overs) : null);

        let mappedInn = matchTeamToInnings(hTeam, matchTeams);
        if (!mappedInn && (h.inningsNumber === 1 || h.inningsNumber === 2)) mappedInn = h.inningsNumber;
        if (!mappedInn && rawHeaders.length === 2) mappedInn = idx === 0 ? 1 : 2;

        if ((mappedInn === 1 || mappedInn === 2) && runs !== null) {
            inningsScoreHeader[mappedInn] = {
                type: 'INNINGS_SCORE',
                inningsNumber: mappedInn,
                team: hTeam || null,
                code: hTeam || null,
                totalRuns: runs,
                wickets: wkts,
                overs: ovStr
            };
        }
        if (h.isExpanded) {
            expandedHeader = { team: hTeam, runs, wkts, overs: ovStr ? parseFloat(ovStr) : null, oversStr: ovStr, mappedInn };
        }
    });

    const expandedTeamRaw = cleanPlayerName(rawJson.expandedTeam || expandedHeader?.team || '');
    let detectedInnings = null;
    if (expandedTeamRaw) {
        detectedInnings = matchTeamToInnings(expandedTeamRaw, matchTeams) || expandedHeader?.mappedInn || null;
    } else if (expandedHeader?.mappedInn) {
        detectedInnings = expandedHeader.mappedInn;
    }
    const finalInningsNo = detectedInnings || options.targetInnings || 1;

    // Total metadata (strictly from Total row or expanded innings header)
    let totalMeta = null;
    const rawTot = rawJson.total;
    if (rawTot && toIntOrNull(rawTot.runs) !== null) {
        const ovP = rawTot.overs != null ? parseCricketOverBall(String(rawTot.overs), { allowBallSix: false }) : null;
        const ovStr = ovP?.over || (rawTot.overs != null ? String(rawTot.overs) : expandedHeader?.oversStr || null);
        totalMeta = {
            team: expandedTeamRaw || inningsScoreHeader[finalInningsNo]?.team || null,
            runs: toIntOrNull(rawTot.runs),
            wkts: toIntOrNull(rawTot.wkts) ?? expandedHeader?.wkts ?? null,
            overs: ovStr ? parseFloat(ovStr) : (expandedHeader?.overs ?? null),
            oversStr: ovStr,
            source: rawTot.source === 'innings_header' ? 'innings_header' : 'total_row'
        };
    } else if (expandedHeader && expandedHeader.runs !== null) {
        totalMeta = {
            team: expandedHeader.team || null,
            runs: expandedHeader.runs,
            wkts: expandedHeader.wkts,
            overs: expandedHeader.overs,
            oversStr: expandedHeader.oversStr,
            source: 'innings_header'
        };
    } else if (inningsScoreHeader[finalInningsNo]?.totalRuns != null) {
        const sc = inningsScoreHeader[finalInningsNo];
        totalMeta = {
            team: sc.team,
            runs: sc.totalRuns,
            wkts: sc.wickets,
            overs: sc.overs ? parseFloat(sc.overs) : null,
            oversStr: sc.overs,
            source: 'innings_header'
        };
    }

    // Extras (handles object, numeric, or raw string like "10 (b 1, lb 1, w 8)")
    let extras = null;
    if (allowBat && rawJson.extras !== null && rawJson.extras !== undefined) {
        const ex = (typeof rawJson.extras === 'object') ? rawJson.extras : { total: rawJson.extras, detail: String(rawJson.extras) };
        const rawDetailStr = String(ex.detail || '');
        const grabPart = (val, rx) => {
            const n = toIntOrNull(val);
            if (n !== null && n > 0) return n;
            const m = rawDetailStr.match(rx);
            return m ? (parseInt(m[1], 10) || 0) : (n || 0);
        };
        const b = grabPart(ex.b, /(?:^|[,\s(])b\s*(\d+)/i);
        const lb = grabPart(ex.lb, /\blb\s*(\d+)/i);
        const w = grabPart(ex.w ?? ex.wd, /\b(?:w|wd)\s*(\d+)/i);
        const nb = grabPart(ex.nb, /\bnb\s*(\d+)/i);
        const p = grabPart(ex.p ?? ex.pen, /\b(?:p|pen)\s*(\d+)/i);
        const partsSum = b + lb + w + nb + p;
        let extTot = toIntOrNull(ex.total);
        if (extTot === null && typeof ex.total === 'string') {
            const mLead = ex.total.match(/(\d+)/);
            if (mLead) extTot = parseInt(mLead[1], 10);
        }
        if (extTot === null && partsSum > 0) extTot = partsSum;
        if (extTot === 0 && partsSum > 0) extTot = partsSum;
        if (extTot !== null && extTot >= 0 && extTot <= 150) {
            const parts = [];
            if (b > 0) parts.push(`b ${b}`);
            if (lb > 0) parts.push(`lb ${lb}`);
            if (w > 0) parts.push(`w ${w}`);
            if (nb > 0) parts.push(`nb ${nb}`);
            if (p > 0) parts.push(`p ${p}`);
            const detail = String(ex.detail || '').trim() || (parts.length ? parts.join(', ') : (extTot === 0 ? 'b 0, lb 0, w 0, nb 0, p 0' : ''));
            extras = {
                total: extTot,
                b, lb, w, nb, p,
                detail,
                source: 'gemini_vision',
                partsValid: partsSum === 0 || partsSum === extTot,
                partsSum
            };
        }
    }

    // Batters
    const batters = [];
    if (allowBat && Array.isArray(rawJson.batters)) {
        for (const rb of rawJson.batters) {
            if (!rb?.name) continue;
            const parsedNm = parsePlayerNameAndFlags(rb.name);
            const name = parsedNm.name;
            const r = toIntOrNull(rb.r);
            const b = toIntOrNull(rb.b);
            if (!name || r === null || b === null) continue;
            const fours = toIntOrNull(rb.fours) ?? 0;
            const sixes = toIntOrNull(rb.sixes) ?? 0;
            const sr = toNumOrNull(rb.sr);

            const rawDism = String(rb.dismissalText || '').trim();
            const parsedDism = rawDism ? parseDismissalLineText(rawDism) : null;
            const rawStatus = String(rb.status || '').toLowerCase().trim();

            let dismissalMode = parsedDism?.dismissalMode || 'out';
            let status = parsedDism?.status || 'out';
            if (rawStatus === 'not_out' || rawStatus === 'not out') { dismissalMode = 'not_out'; status = 'not_out'; }
            else if (rawStatus === 'retired_hurt' || rawStatus === 'retired hurt') { dismissalMode = 'retired_hurt'; status = 'retired_hurt'; }
            else if (rawStatus === 'retired_out' || rawStatus === 'retired out' || /\bretired\s*out\b/i.test(rawDism)) { dismissalMode = 'retired_out'; status = 'retired_out'; }
            else if (rawStatus === 'run_out' || rawStatus === 'run out') { dismissalMode = 'run_out'; status = 'out'; }

            const dismissedBy = cleanPlayerName(rb.dismissedBy || parsedDism?.bowler || '');
            const dismissalText = dismissalMode === 'not_out'
                ? 'Not out'
                : (dismissalMode === 'retired_out'
                    ? (rawDism || 'Retired out')
                    : (dismissalMode === 'retired_hurt'
                        ? (rawDism || 'Retired hurt')
                        : (rawDism || parsedDism?.dismissalText || (dismissedBy ? `b ${dismissedBy}` : ''))));

            batters.push({
                type: 'BATTING_ROW',
                name,
                isCaptain: Boolean(rb.isCaptain || parsedNm.isCaptain),
                isKeeper: Boolean(rb.isKeeper || parsedNm.isKeeper),
                r, b, fours, sixes,
                ocrSr: sr,
                dismissalMode,
                status,
                hasDismissalText: true,
                inConfirmedBatSection: true,
                dismissalText,
                dismissedBy,
                ...(dismissalMode === 'run_out' ? { runOut: true } : {}),
                ...(dismissalMode === 'retired_hurt' ? { retiredHurt: true } : {}),
                ...(dismissalMode === 'retired_out' ? { retiredOut: true } : {}),
                inningsNumber: finalInningsNo,
                battingTeamCode: expandedTeamRaw || null,
                confidence: 98
            });
        }
    }

    // Bowlers
    const bowlers = [];
    if (allowBowl && Array.isArray(rawJson.bowlers)) {
        for (const rbw of rawJson.bowlers) {
            if (!rbw?.name) continue;
            const name = cleanPlayerName(rbw.name);
            const o = toNumOrNull(rbw.o);
            const r = toIntOrNull(rbw.r);
            const w = toIntOrNull(rbw.w);
            if (!name || o === null || r === null || w === null) continue;
            bowlers.push({
                type: 'BOWLING_ROW',
                name,
                o,
                m: toIntOrNull(rbw.m) ?? 0,
                r,
                w,
                ocrEr: toNumOrNull(rbw.er),
                inningsNumber: finalInningsNo,
                confidence: 98
            });
        }
    }

    // Fall of Wickets
    const fow = [];
    if (allowFow && Array.isArray(rawJson.fow)) {
        for (const rf of rawJson.fow) {
            const wkt = toIntOrNull(rf?.wicket);
            const sc = toIntOrNull(rf?.score);
            const ovP = rf?.over != null ? parseCricketOverBall(String(rf.over), { allowBallSix: true }) : null;
            const batsman = cleanPlayerName(rf?.batsman || rf?.batter || '');
            if (wkt === null || wkt < 1 || wkt > 10 || !ovP || ovP.overNumber === null) continue;
            fow.push({
                type: 'WICKET_EVENT',
                wicket: wkt,
                score: sc,
                over: ovP.over,
                overNumber: ovP.overNumber,
                totalBalls: ovP.totalBalls,
                phase: getPhaseKeyForOverBall(ovP),
                batsman,
                source: 'gemini_fow',
                confidence: 98
            });
        }
    }

    // CREX Session Tables
    const sessionTablesByInnings = { 1: [], 2: [] };
    const sessionTeamLabels = { 1: null, 2: null };
    if (allowSession && rawJson.sessionTables && typeof rawJson.sessionTables === 'object') {
        for (const innNo of [1, 2]) {
            const blk = rawJson.sessionTables[String(innNo)] || rawJson.sessionTables[innNo];
            if (!blk) continue;
            if (blk.team) sessionTeamLabels[innNo] = cleanPlayerName(blk.team);
            const sRows = Array.isArray(blk.rows) ? blk.rows : (Array.isArray(blk) ? blk : []);
            for (const sr of sRows) {
                const ov = toIntOrNull(sr?.over);
                const pass = toIntOrNull(sr?.pass);
                if (ov === null || ov <= 0 || pass === null) continue;
                sessionTablesByInnings[innNo].push({
                    over: ov,
                    min: toIntOrNull(sr.min),
                    max: toIntOrNull(sr.max),
                    open: toIntOrNull(sr.open),
                    pass,
                    confidence: 98,
                    source: 'gemini_session'
                });
            }
        }
    }

    // Match Result Banner
    let matchResult = null;
    if (rawJson.matchResult && (rawJson.matchResult.winner || rawJson.matchResult.margin_type)) {
        matchResult = {
            winner: rawJson.matchResult.winner ? cleanPlayerName(rawJson.matchResult.winner) : null,
            margin: toIntOrNull(rawJson.matchResult.margin),
            margin_type: rawJson.matchResult.margin_type || null,
            method: rawJson.matchResult.method || null
        };
    }

    const totalSessFound = sessionTablesByInnings[1].length + sessionTablesByInnings[2].length;
    const pageType = (rawJson.pageType === 'summary_session' || totalSessFound > 0)
        ? PAGE_TYPES.SUMMARY_SESSION
        : PAGE_TYPES.SCORECARD;

    return {
        provider: 'gemini-vision',
        theme: 'dark',
        scanMode,
        pageType,
        unsupported: false,
        activeInnings: finalInningsNo,
        detectedInnings,
        expandedTeam: expandedTeamRaw || null,
        inningsScoreHeader,
        matchResult,
        matchResultText: matchResult?.winner ? `${matchResult.winner} won${matchResult.margin ? ` by ${matchResult.margin} ${matchResult.margin_type || ''}` : ''}`.trim() : '',
        totalMeta,
        extras,
        didNotBat: Array.isArray(rawJson.didNotBat) ? rawJson.didNotBat.map(cleanPlayerName).filter(Boolean) : [],
        batters,
        bowlers,
        fow,
        powerplay: [],
        sessionTablesByInnings,
        sessionTeamLabels,
        fowStageLog: { rawLinesInFowSection: [], parsedFowRows: fow.map(f => ({ wicket: f.wicket, score: f.score, over: f.over, phase: f.phase, batsman: f.batsman })) },
        warnings: []
    };
}

/**
 * Calls Google Gemini Vision API for a single screenshot with automatic model fallback and timeout.
 * Never throws — returns `{ ok: false, fallbackReason }` so caller seamlessly falls back to Offline Tesseract!
 */
export async function testGeminiApiKey(rawKey) {
    const apiKey = String(rawKey || getSavedGeminiApiKey() || '').trim();
    if (!apiKey) return { ok: false, message: `[${GEMINI_MODULE_VERSION}] No API key entered` };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, message: `[${GEMINI_MODULE_VERSION}] Device is offline` };
    }

    setCachedGeminiModel('');
    const { models, discoveredLive, listError } = await discoverAvailableGeminiModels(apiKey);
    const queue = [...models.slice(0, 6)];
    const tried = new Set();
    const shortErrors = [];

    while (queue.length > 0 && tried.size < 8) {
        const model = queue.shift();
        if (!model || tried.has(model)) continue;
        tried.add(model);

        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: 'Reply with OK' }] }],
                    generationConfig: { maxOutputTokens: 12, temperature: 0 }
                }),
                ...(controller ? { signal: controller.signal } : {})
            });
            if (timer) clearTimeout(timer);

            if (resp.ok) {
                setCachedGeminiModel(model);
                return { ok: true, model, discoveredLive, message: `API Key working (${model} • ${GEMINI_MODULE_VERSION})` };
            }

            const errJson = await resp.json().catch(() => ({}));
            const msg = errJson?.error?.message || `HTTP ${resp.status}`;
            shortErrors.push(`${model}(${resp.status})`);
            if (resp.status === 401 || resp.status === 403 || /api[_\s]?key/i.test(msg)) {
                return { ok: false, message: `[${GEMINI_MODULE_VERSION}] Key error (${resp.status}): ${msg}` };
            }
            const rec = extractRecommendedModelFromError(msg);
            if (rec && !tried.has(rec)) queue.unshift(rec);
        } catch (err) {
            if (timer) clearTimeout(timer);
            shortErrors.push(`${model}(${err?.name === 'AbortError' ? 'timeout' : 'net'})`);
        }
    }

    const liveNote = discoveredLive.length
        ? `Live: ${discoveredLive.slice(0, 4).join(', ')}`
        : (listError || 'no live models returned');
    return {
        ok: false,
        message: `[${GEMINI_MODULE_VERSION}] Tried: ${shortErrors.join(', ')} • ${liveNote}`
    };
}

export async function scanScreenshotWithGeminiApi(file, options = {}) {
    const apiKey = String(options.apiKey || getSavedGeminiApiKey() || '').trim();
    if (!apiKey) return { ok: false, fallbackReason: 'no_api_key' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, fallbackReason: 'Device offline — used Offline OCR' };
    }

    const { onStatus = null, fileIndex = 0, totalFiles = 1 } = options;
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    try {
        if (typeof onStatus === 'function') {
            onStatus(`SS ${fileIndex + 1}/${totalFiles} • Gemini AI Vision scanning...`);
        }

        const cachedModel = getCachedGeminiModel();
        let candidateModels = cachedModel ? [cachedModel] : [];
        let discoveredOnce = false;

        if (candidateModels.length === 0) {
            const disc = await discoverAvailableGeminiModels(apiKey);
            candidateModels = disc.models.slice(0, 6);
            discoveredOnce = true;
        }

        const imgPayload = await fileToBase64Payload(file);
        const promptText = buildCricketExtractionPrompt(options);
        const errors = [];
        const triedModels = new Set();

        const tryModelList = async (initialList) => {
            const queue = [...initialList];
            while (queue.length > 0 && triedModels.size < 8) {
                const model = queue.shift();
                if (!model || triedModels.has(model) || /gemini-2\.0/i.test(model)) continue;
                triedModels.add(model);

                const attempts = [
                    { temperature: 0.0, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } },
                    { temperature: 0.0, responseMimeType: 'application/json' },
                    { temperature: 0.0 }
                ];

                for (const genCfg of attempts) {
                    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
                    try {
                        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
                        const body = {
                            contents: [{
                                parts: [
                                    { text: promptText },
                                    { inlineData: { mimeType: imgPayload.mimeType, data: imgPayload.base64 } }
                                ]
                            }],
                            generationConfig: genCfg
                        };

                        const resp = await fetch(url, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(body),
                            ...(controller ? { signal: controller.signal } : {})
                        });
                        if (timer) clearTimeout(timer);

                        if (!resp.ok) {
                            const errJson = await resp.json().catch(() => ({}));
                            const msg = errJson?.error?.message || `HTTP ${resp.status}`;
                            errors.push(`${model} (${resp.status}): ${msg}`);
                            if (resp.status === 401 || resp.status === 403 || /api[_\s]?key/i.test(msg)) {
                                return { fatalAuthError: `Gemini API key error (${resp.status}): ${msg}` };
                            }
                            const rec = extractRecommendedModelFromError(msg);
                            if (rec && !triedModels.has(rec)) queue.unshift(rec);
                            if (resp.status === 400) continue;
                            break;
                        }

                        const data = await resp.json();
                        const partsArr = data?.candidates?.[0]?.content?.parts || [];
                        const rawText = partsArr.filter(p => !p.thought).map(p => p.text || '').join('\n').trim()
                            || partsArr.map(p => p.text || '').join('\n').trim();
                        if (!rawText) {
                            const blockReason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || 'empty response';
                            errors.push(`${model}: ${blockReason}`);
                            break;
                        }

                        const parsedJson = JSON.parse(stripJsonFences(rawText));
                        const frame = convertGeminiPayloadToFrame(parsedJson, options);
                        if (!frame) {
                            errors.push(`${model}: invalid JSON structure`);
                            break;
                        }

                        setCachedGeminiModel(model);
                        const dur = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
                        frame.qualityReport = {
                            originalWidth: imgPayload.originalWidth,
                            originalHeight: imgPayload.originalHeight,
                            scaleFactor: 1,
                            passesUsed: 1,
                            strategyUsed: `gemini_api:${model}`,
                            engine: 'gemini_api',
                            downscaled: false
                        };
                        frame.visualProfile = { provider: `GEMINI AI (${model})`, theme: 'dark', activeInnings: frame.activeInnings };
                        frame.stageLogs = [{ stage: `gemini_vision_${model}`, durationMs: dur, error: null }];
                        return { ok: true, frame, modelUsed: model };
                    } catch (reqErr) {
                        if (timer) clearTimeout(timer);
                        errors.push(`${model}: ${reqErr?.name === 'AbortError' ? 'timeout (>45s)' : (reqErr?.message || reqErr)}`);
                        break;
                    }
                }
            }
            return null;
        };

        let result = await tryModelList(candidateModels);
        if (result?.ok) return result;
        if (result?.fatalAuthError) return { ok: false, fallbackReason: result.fatalAuthError };

        if (!discoveredOnce) {
            setCachedGeminiModel('');
            const disc = await discoverAvailableGeminiModels(apiKey);
            const remaining = disc.models.filter(m => !triedModels.has(m)).slice(0, 5);
            if (remaining.length > 0) {
                result = await tryModelList(remaining);
                if (result?.ok) return result;
                if (result?.fatalAuthError) return { ok: false, fallbackReason: result.fatalAuthError };
            }
        }

        const primaryErr = errors[0] || 'No reachable Gemini model';
        return { ok: false, fallbackReason: `[${GEMINI_MODULE_VERSION}] Gemini AI failed (${primaryErr}) — switched to Offline OCR` };
    } catch (err) {
        return { ok: false, fallbackReason: `[${GEMINI_MODULE_VERSION}] Gemini AI error (${err?.message || err}) — switched to Offline OCR` };
    }
}
