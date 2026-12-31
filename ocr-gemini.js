/**
 * PitchStats Pro V127 — Turbo Fast API-Only Gemini Vision Extractor (`ocr-gemini.js`)
 *
 * Key speed fixes over V126 (eliminates 2-3 minute hangs):
 * - Prioritizes fast stable Flash / Flash-Lite models over slow preview/pro thinking models.
 * - Model-aware thinking disable (`thinkingBudget: 0` for 2.5, `thinkingLevel: 'minimal'` for 3+)
 *   AND caches the winning `generationConfig` preset per model so failed 400 retries never repeat.
 * - 6-hour live model-list cache + 3-minute cooldown for rate-limited/timed-out models.
 * - Hard timeouts: 6s discovery, 14s per attempt, 28s total wall-clock cap per screenshot.
 * - Smart hedged backup race at 6.5s: if primary stalls, backup races in parallel & winner aborts loser.
 * - Mode-aware compact JSON prompt (bat/bowl/fow/session only request needed fields).
 * - Crisp width-aware JPEG compression (<= 960px wide, <= 1600px tall, quality 0.78) + payloadKB stats.
 * - Live status callbacks (model name, retry, hedge) & full AbortSignal cancellation support.
 */

import {
    PAGE_TYPES,
    cleanPlayerName,
    parsePlayerNameAndFlags,
    parseDismissalLineText,
    parseInningsTotalString,
    matchTeamToInnings
} from './ocr-layout.js?v=127';
import { parseCricketOverBall, getPhaseKeyForOverBall } from './ocr-fow-engine.js?v=127';

export const GEMINI_MODULE_VERSION = 'v140';
export const GEMINI_API_KEY_STORAGE = 'pitchstats_gemini_api_key_v1';
export const GEMINI_MODEL_CACHE_KEY = 'pitchstats_gemini_active_model_v3';
export const GEMINI_CFG_CACHE_KEY = 'pitchstats_gemini_cfg_map_v3';
export const GEMINI_LIST_CACHE_KEY = 'pitchstats_gemini_model_list_v3';
export const GEMINI_COOLDOWN_KEY = 'pitchstats_gemini_cooldown_v3';

const MODEL_LIST_TTL_MS = 6 * 60 * 60 * 1000;   // 6 hours
const MODEL_COOLDOWN_MS = 3 * 60 * 1000;        // 3 minutes
const DISCOVERY_TIMEOUT_MS = 6000;              // 6s
const ATTEMPT_TIMEOUT_MS = 14000;               // 14s
const HEDGE_DELAY_MS = 6500;                    // 6.5s parallel backup trigger
const TOTAL_SCAN_CAP_MS = 28000;                // 28s hard wall-clock ceiling per SS

// Only real, fast Vision-capable fallback IDs (no speculative names that waste 404 round-trips)
const FALLBACK_GEMINI_MODELS = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-3-flash-preview'
];

function nowMs() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
}

function safeReadJson(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : fallback;
    } catch (e) {
        return fallback;
    }
}

function safeWriteJson(key, obj) {
    try {
        localStorage.setItem(key, JSON.stringify(obj));
    } catch (e) {}
}

export function clearGeminiCaches() {
    try {
        [
            'pitchstats_gemini_active_model_v1',
            'pitchstats_gemini_active_model_v2',
            GEMINI_MODEL_CACHE_KEY,
            GEMINI_CFG_CACHE_KEY,
            GEMINI_LIST_CACHE_KEY,
            GEMINI_COOLDOWN_KEY
        ].forEach(k => localStorage.removeItem(k));
    } catch (e) {}
}

export function getCachedGeminiModel() {
    try {
        const m = String(localStorage.getItem(GEMINI_MODEL_CACHE_KEY) || '').trim();
        if (!m || /gemini-(?:1\.|2\.0)/i.test(m)) return '';
        return m;
    } catch (e) {
        return '';
    }
}

export function setCachedGeminiModel(modelId) {
    const clean = String(modelId || '').replace(/^models\//i, '').trim();
    try {
        if (clean && !/gemini-(?:1\.|2\.0)/i.test(clean)) localStorage.setItem(GEMINI_MODEL_CACHE_KEY, clean);
        else localStorage.removeItem(GEMINI_MODEL_CACHE_KEY);
    } catch (e) {}
    return clean;
}

function getCachedCfgPreset(modelId) {
    const map = safeReadJson(GEMINI_CFG_CACHE_KEY, {});
    return typeof map[modelId] === 'string' ? map[modelId] : null;
}

function setCachedCfgPreset(modelId, presetName) {
    if (!modelId || !presetName) return;
    const map = safeReadJson(GEMINI_CFG_CACHE_KEY, {});
    map[modelId] = presetName;
    safeWriteJson(GEMINI_CFG_CACHE_KEY, map);
}

function isModelCoolingDown(modelId) {
    const map = safeReadJson(GEMINI_COOLDOWN_KEY, {});
    const until = Number(map[modelId]) || 0;
    return until > Date.now();
}

function parseRetryAfterMs(errMsg) {
    const m = String(errMsg || '').match(/retry\s+in\s+([0-9]+(?:\.[0-9]+)?)s/i);
    if (!m) return 0;
    const sec = parseFloat(m[1]);
    return Number.isFinite(sec) && sec > 0 ? Math.min(45000, Math.ceil(sec * 1000) + 400) : 0;
}

function markModelCooldown(modelId, durationMs = MODEL_COOLDOWN_MS) {
    if (!modelId) return;
    const map = safeReadJson(GEMINI_COOLDOWN_KEY, {});
    map[modelId] = Date.now() + durationMs;
    // Prune expired entries
    const now = Date.now();
    for (const k of Object.keys(map)) {
        if ((Number(map[k]) || 0) <= now) delete map[k];
    }
    safeWriteJson(GEMINI_COOLDOWN_KEY, map);
}

function clearModelCooldown(modelId) {
    if (!modelId) return;
    const map = safeReadJson(GEMINI_COOLDOWN_KEY, {});
    if (modelId in map) {
        delete map[modelId];
        safeWriteJson(GEMINI_COOLDOWN_KEY, map);
    }
}

/**
 * Ranks models strictly for FAST + ACCURATE scorecard JSON extraction:
 * Stable Flash > Stable Flash-Lite > Preview Flash > Pro (avoids slow thinking/preview traps).
 */
export function rankVisionModelScore(modelId) {
    const id = String(modelId || '').toLowerCase();
    if (/(embedding|embed|aqa|imagen|veo|tts|audio|live|native-audio|robotics|computer-use|deep-research|thinking|learnlm|gemma|bison|gecko|text-|vision-001|gemini-1\.|gemini-2\.0)/i.test(id)) {
        return -1;
    }
    if (!id.startsWith('gemini-')) return -1;

    const vm = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
    const major = vm ? Math.min(4, parseInt(vm[1], 10)) : 0;
    const minor = vm && vm[2] ? Math.min(9, parseInt(vm[2], 10)) : 0;
    const verScore = major * 12 + minor * 2;

    let speedScore = 10;
    if (id.includes('flash-lite') || id.includes('lite')) speedScore = 106;
    else if (id.includes('flash')) speedScore = 112;
    else if (id.includes('pro')) speedScore = 20;

    const isPreview = /(preview|exp|beta)/i.test(id);
    const stabilityBonus = isPreview ? 0 : 45;
    const aliasBonus = /-\d{2,4}$/.test(id) ? -10 : 5;
    return verScore + speedScore + stabilityBonus + aliasBonus;
}

function extractRecommendedModelFromError(errMsg) {
    const m = String(errMsg || '').match(/\bmodels\/(gemini-[a-z0-9._-]+)\b/i);
    if (!m) return null;
    const id = m[1].trim();
    if (/gemini-(?:1\.|2\.0)/i.test(id)) return null;
    return id;
}

function isGemini3Plus(modelId) {
    return /^gemini-(?:[3-9]|\d{2,})(?:\.|-|$)/i.test(String(modelId || ''));
}

function getGenConfigPresetOrder(modelId) {
    const cached = getCachedCfgPreset(modelId);
    const defaults = isGemini3Plus(modelId)
        ? ['think_minimal', 'no_think_budget', 'json_only', 'plain']
        : (/^gemini-2\.5/i.test(String(modelId || ''))
            ? ['no_think_budget', 'json_only', 'plain']
            : ['json_only', 'plain']);
    const out = [];
    if (cached && defaults.includes(cached)) out.push(cached);
    for (const p of defaults) {
        if (!out.includes(p)) out.push(p);
    }
    return out;
}

function buildGenConfig(presetName, maxOutputTokens = 4096) {
    if (presetName === 'no_think_budget') {
        return { temperature: 0.0, responseMimeType: 'application/json', maxOutputTokens, thinkingConfig: { thinkingBudget: 0 } };
    }
    if (presetName === 'think_minimal') {
        return { temperature: 0.0, responseMimeType: 'application/json', maxOutputTokens, thinkingConfig: { thinkingLevel: 'minimal' } };
    }
    if (presetName === 'json_only') {
        return { temperature: 0.0, responseMimeType: 'application/json', maxOutputTokens };
    }
    return { temperature: 0.0, maxOutputTokens };
}

export async function discoverAvailableGeminiModels(apiKey, options = {}) {
    const cleanKey = String(apiKey || getSavedGeminiApiKey() || '').trim();
    const forceRefresh = !!options.forceRefresh;
    const cached = getCachedGeminiModel();
    const ordered = [];
    const seen = new Set();
    const pushModel = (m) => {
        const clean = String(m || '').replace(/^models\//i, '').trim();
        if (clean && !/gemini-(?:1\.|2\.0)/i.test(clean) && !seen.has(clean)) {
            seen.add(clean);
            ordered.push(clean);
        }
    };

    if (cached) pushModel(cached);

    let discoveredLive = [];
    let listError = null;
    const listCache = safeReadJson(GEMINI_LIST_CACHE_KEY, null);
    const cacheFresh = !forceRefresh
        && listCache
        && Array.isArray(listCache.models)
        && listCache.models.length > 0
        && (Date.now() - (Number(listCache.ts) || 0)) < MODEL_LIST_TTL_MS;

    if (cacheFresh) {
        discoveredLive = listCache.models;
        for (const id of discoveredLive.slice(0, 8)) pushModel(id);
    } else if (cleanKey && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS) : null;
        const onExtAbort = () => { try { controller?.abort(); } catch (e) {} };
        if (options.signal) options.signal.addEventListener('abort', onExtAbort, { once: true });

        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}&pageSize=100`;
            const resp = await fetch(url, { method: 'GET', cache: 'no-store', ...(controller ? { signal: controller.signal } : {}) });
            if (timer) clearTimeout(timer);
            if (options.signal) options.signal.removeEventListener('abort', onExtAbort);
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
                if (discoveredLive.length > 0) {
                    safeWriteJson(GEMINI_LIST_CACHE_KEY, { ts: Date.now(), models: discoveredLive });
                }
                for (const id of discoveredLive.slice(0, 8)) pushModel(id);
            } else {
                const ej = await resp.json().catch(() => ({}));
                listError = `list(${resp.status}): ${ej?.error?.message || resp.statusText}`;
            }
        } catch (e) {
            if (timer) clearTimeout(timer);
            if (options.signal) options.signal.removeEventListener('abort', onExtAbort);
            listError = `list: ${e?.name === 'AbortError' ? 'timeout (>6s)' : (e?.message || e)}`;
        }
    }

    for (const fm of FALLBACK_GEMINI_MODELS) pushModel(fm);

    // Move cooling-down models behind healthy ones (never drop all candidates)
    const healthy = ordered.filter(m => !isModelCoolingDown(m));
    const cooling = ordered.filter(m => isModelCoolingDown(m));
    return { models: [...healthy, ...cooling], discoveredLive, listError };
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
        clearGeminiCaches();
    } catch (e) {}
    return clean;
}

export function clearSavedGeminiApiKey() {
    return setSavedGeminiApiKey('');
}

export function hasGeminiApiKey() {
    return getSavedGeminiApiKey().length >= 16;
}

function encodeImageSourceToJpeg(imgSource, w, h) {
    const scale = Math.min(1, 960 / Math.max(1, w), 1600 / Math.max(1, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imgSource, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    canvas.width = canvas.height = 0;
    const b64 = dataUrl.split(',')[1] || '';
    return b64;
}

/**
 * Compresses mobile screenshots into crisp, lightweight JPEG (<= 960px wide, <= 1600px tall, q=0.78)
 * so uploads take a fraction of a second even on slower mobile data while keeping digits razor-sharp.
 */
async function fileToBase64Payload(file) {
    const tEnc = nowMs();
    let originalWidth = 0;
    let originalHeight = 0;

    try {
        const bmp = await createImageBitmap(file);
        originalWidth = bmp.width;
        originalHeight = bmp.height;
        const b64 = encodeImageSourceToJpeg(bmp, bmp.width, bmp.height);
        bmp.close();
        if (b64.length > 100) {
            return {
                mimeType: 'image/jpeg',
                base64: b64,
                originalWidth,
                originalHeight,
                payloadKB: Math.round((b64.length * 0.75) / 1024),
                encodeMs: Math.round(nowMs() - tEnc)
            };
        }
    } catch (e) {}

    // Fallback: HTML Image element -> Canvas compression (prevents uploading raw 4-6 MB PNGs)
    try {
        const objUrl = URL.createObjectURL(file);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('Image decode failed'));
                el.src = objUrl;
            });
            originalWidth = img.naturalWidth || img.width || 0;
            originalHeight = img.naturalHeight || img.height || 0;
            if (originalWidth > 0 && originalHeight > 0) {
                const b64 = encodeImageSourceToJpeg(img, originalWidth, originalHeight);
                if (b64.length > 100) {
                    return {
                        mimeType: 'image/jpeg',
                        base64: b64,
                        originalWidth,
                        originalHeight,
                        payloadKB: Math.round((b64.length * 0.75) / 1024),
                        encodeMs: Math.round(nowMs() - tEnc)
                    };
                }
            }
        } finally {
            try { URL.revokeObjectURL(objUrl); } catch (e) {}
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
    return {
        mimeType: safeMime,
        base64,
        originalWidth,
        originalHeight,
        payloadKB: Math.round((base64.length * 0.75) / 1024),
        encodeMs: Math.round(nowMs() - tEnc)
    };
}

/**
 * Compact, mode-aware prompt — cuts input & output tokens on single-section scans
 * while strictly keeping expanded/collapsed header, Extras, dismissal & retired_out rules.
 */
export function buildCricketExtractionPrompt(options = {}) {
    const scanMode = options.scanMode || 'auto';
    const matchTeams = options.matchTeams || {};
    const teamHint = (matchTeams[1] || matchTeams[2])
        ? `Teams: inn1="${matchTeams[1] || '?'}", inn2="${matchTeams[2] || '?'}".`
        : '';

    const commonHdr = `CREX/Cricbuzz SS -> strict JSON only. ${teamHint}
HEADER RULE: Include visible team headers in inningsHeaders. Set isExpanded:true ONLY for the team with chevron UP (^) or table directly below it; expandedTeam=that team. Never mix collapsed team score with expanded team table.
Mark unsupported:true ONLY if zero scorecard/session/FOW data is visible.`;

    const batRule = `BATTERS: Exact top-to-bottom order; int r,b,fours,sixes, num sr. Keep verbatim dismissalText ("c X b Y","lbw b Y","b Y","c and b Y","run out (X)","Not out","Retired out","Retired hurt"). status: "not_out"|"retired_hurt"|"retired_out"|"run_out"|"out". Never add batters from Did not bat/FOW/Partnerships.
EXTRAS (CRITICAL): Always read Extras row right below last batter (ignore Catch Drops): int total,b,lb,w,nb,p + detail (e.g. "b 1, lb 1, w 8"). Check sum(batters.r)+extras.total==total.runs when all visible.
TOTAL: Read strictly from Total row or expanded header bar.`;

    const bowlRule = `BOWLERS: Exact order; num o, int m,r,w, num er.`;
    const fowRule = `FOW: Only from Fall of Wickets table; int wicket(1..10), int score, str over("18.2"), clean batsman.`;
    const sessRule = `SESSIONS: CREX session table rows per innings(1/2); int over,min,max,open,pass.`;

    if (scanMode === 'bat') {
        return `${commonHdr}\n${batRule}\nJSON schema: {"pageType":"scorecard"|"unsupported","unsupported":false,"expandedTeam":null,"inningsHeaders":[{"inningsNumber":1,"team":"","runs":0,"wkts":0,"overs":"20.0","isExpanded":true}],"total":{"runs":null,"wkts":null,"overs":null,"source":"total_row"},"extras":{"total":null,"b":0,"lb":0,"w":0,"nb":0,"p":0,"detail":""},"batters":[{"name":"","isCaptain":false,"isKeeper":false,"r":0,"b":0,"fours":0,"sixes":0,"sr":0,"status":"out","dismissalText":"","dismissedBy":""}],"didNotBat":[]}`;
    }
    if (scanMode === 'bowl') {
        return `${commonHdr}\n${bowlRule}\nJSON schema: {"pageType":"scorecard"|"unsupported","unsupported":false,"expandedTeam":null,"inningsHeaders":[{"inningsNumber":1,"team":"","runs":0,"wkts":0,"overs":"20.0","isExpanded":true}],"total":{"runs":null,"wkts":null,"overs":null,"source":"header"},"bowlers":[{"name":"","o":0,"m":0,"r":0,"w":0,"er":0}]}`;
    }
    if (scanMode === 'fow') {
        return `${commonHdr}\n${fowRule}\nJSON schema: {"pageType":"scorecard"|"unsupported","unsupported":false,"expandedTeam":null,"inningsHeaders":[{"inningsNumber":1,"team":"","runs":0,"wkts":0,"overs":"20.0","isExpanded":true}],"fow":[{"wicket":1,"score":0,"over":"0.1","batsman":""}]}`;
    }
    if (scanMode === 'session') {
        return `${commonHdr}\n${sessRule}\nJSON schema: {"pageType":"summary_session"|"unsupported","unsupported":false,"inningsHeaders":[{"inningsNumber":1,"team":"","runs":0,"wkts":0,"overs":"20.0","isExpanded":true}],"sessionTables":{"1":{"team":null,"rows":[{"over":6,"min":null,"max":null,"open":null,"pass":0}]},"2":{"team":null,"rows":[]}}}`;
    }
    return `${commonHdr}\n${batRule}\n${bowlRule}\n${fowRule}\n${sessRule}\nJSON schema (null/[] if section absent): {"pageType":"scorecard"|"summary_session"|"unsupported","unsupported":false,"unsupportedMessage":null,"matchResult":{"winner":null,"margin":null,"margin_type":null,"method":null},"expandedTeam":null,"inningsHeaders":[{"inningsNumber":1,"team":"","runs":0,"wkts":0,"overs":"20.0","isExpanded":true}],"total":{"runs":null,"wkts":null,"overs":null,"source":"total_row"},"extras":{"total":null,"b":0,"lb":0,"w":0,"nb":0,"p":0,"detail":""},"batters":[{"name":"","isCaptain":false,"isKeeper":false,"r":0,"b":0,"fours":0,"sixes":0,"sr":0,"status":"out","dismissalText":"","dismissedBy":""}],"bowlers":[{"name":"","o":0,"m":0,"r":0,"w":0,"er":0}],"fow":[{"wicket":1,"score":0,"over":"0.1","batsman":""}],"didNotBat":[],"sessionTables":{"1":{"team":null,"rows":[]},"2":{"team":null,"rows":[]}}}`;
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
 * Tests API key against fastest vision-capable Gemini models with thinking disabled,
 * measures real latency, and caches BOTH winning model & working genCfg preset.
 */
export async function testGeminiApiKey(rawKey) {
    const apiKey = String(rawKey || getSavedGeminiApiKey() || '').trim();
    if (!apiKey) return { ok: false, message: `[${GEMINI_MODULE_VERSION}] No API key entered` };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, message: `[${GEMINI_MODULE_VERSION}] Device is offline` };
    }

    clearGeminiCaches();
    const { models, discoveredLive, listError } = await discoverAvailableGeminiModels(apiKey, { forceRefresh: true });
    const queue = [...models.slice(0, 6)];
    const tried = new Set();
    const shortErrors = [];

    while (queue.length > 0 && tried.size < 6) {
        const model = queue.shift();
        if (!model || tried.has(model)) continue;
        tried.add(model);

        const presets = getGenConfigPresetOrder(model);
        for (const preset of presets) {
            const t0 = nowMs();
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const genCfg = buildGenConfig(preset, 32);
                const resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: 'Reply JSON: {"ok":true}' }] }],
                        generationConfig: genCfg
                    }),
                    ...(controller ? { signal: controller.signal } : {})
                });
                if (timer) clearTimeout(timer);

                if (resp.ok) {
                    const ms = Math.round(nowMs() - t0);
                    setCachedGeminiModel(model);
                    setCachedCfgPreset(model, preset);
                    clearModelCooldown(model);
                    return {
                        ok: true,
                        model,
                        preset,
                        latencyMs: ms,
                        discoveredLive,
                        message: `Working: ${model} (${(ms / 1000).toFixed(1)}s • ${preset} • ${GEMINI_MODULE_VERSION})`
                    };
                }

                const errJson = await resp.json().catch(() => ({}));
                const msg = errJson?.error?.message || `HTTP ${resp.status}`;
                if (resp.status === 401 || resp.status === 403 || /api[_\s]?key/i.test(msg)) {
                    return { ok: false, message: `[${GEMINI_MODULE_VERSION}] Key error (${resp.status}): ${msg}` };
                }
                const rec = extractRecommendedModelFromError(msg);
                if (rec && !tried.has(rec)) queue.unshift(rec);
                if (resp.status === 400) continue;
                shortErrors.push(`${model}(${resp.status})`);
                break;
            } catch (err) {
                if (timer) clearTimeout(timer);
                shortErrors.push(`${model}(${err?.name === 'AbortError' ? 'timeout' : 'net'})`);
                break;
            }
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

/**
 * Single-model execution with cached genCfg preset, fast 400 preset fallback,
 * per-attempt timeout, and external abort support.
 */
async function executeModelExtraction({ model, apiKey, promptText, imgPayload, options, maxOutputTokens, attemptTimeoutMs, externalSignal, deadlineMs }) {
    const presets = getGenConfigPresetOrder(model);
    let retries = 0;

    for (let pi = 0; pi < presets.length; pi++) {
        if (externalSignal?.aborted) {
            return { ok: false, aborted: true, model, status: 0, error: 'cancelled' };
        }
        const remaining = deadlineMs - nowMs();
        if (remaining < 1200) {
            return { ok: false, aborted: true, model, status: 0, error: 'deadline reached' };
        }

        const preset = presets[pi];
        const timeoutHere = Math.max(1500, Math.min(attemptTimeoutMs, remaining));
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timedOut = false;
        const timer = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutHere) : null;
        const onExtAbort = () => { try { controller?.abort(); } catch (e) {} };
        if (externalSignal) externalSignal.addEventListener('abort', onExtAbort, { once: true });

        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const body = {
                contents: [{
                    parts: [
                        { text: promptText },
                        { inlineData: { mimeType: imgPayload.mimeType, data: imgPayload.base64 } }
                    ]
                }],
                generationConfig: buildGenConfig(preset, maxOutputTokens)
            };

            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                ...(controller ? { signal: controller.signal } : {})
            });
            if (timer) clearTimeout(timer);
            if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);

            if (!resp.ok) {
                const errJson = await resp.json().catch(() => ({}));
                const msg = errJson?.error?.message || `HTTP ${resp.status}`;
                if (resp.status === 401 || resp.status === 403 || /api[_\s]?key/i.test(msg)) {
                    return { ok: false, fatalAuthError: `Gemini API key error (${resp.status}): ${msg}`, model, status: resp.status, error: msg };
                }
                const rec = extractRecommendedModelFromError(msg);
                if (resp.status === 400 && pi < presets.length - 1) {
                    retries++;
                    continue;
                }
                const retryAfterMs = resp.status === 429 ? parseRetryAfterMs(msg) : 0;
                if (resp.status === 429) {
                    markModelCooldown(model, retryAfterMs > 0 ? retryAfterMs : 35000);
                } else if (resp.status === 503 || resp.status === 504) {
                    markModelCooldown(model, 45000);
                }
                const shortMsg = resp.status === 429
                    ? `${model} (429 rate-limit${retryAfterMs ? `, retry ${(retryAfterMs/1000).toFixed(1)}s` : ''})`
                    : `${model} (${resp.status}): ${msg}`;
                return { ok: false, model, status: resp.status, isRateLimit: resp.status === 429, retryAfterMs, error: shortMsg, recommended: rec, retries };
            }

            const data = await resp.json();
            const partsArr = data?.candidates?.[0]?.content?.parts || [];
            const rawText = partsArr.filter(p => !p.thought).map(p => p.text || '').join('\n').trim()
                || partsArr.map(p => p.text || '').join('\n').trim();
            if (!rawText) {
                const blockReason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || 'empty response';
                return { ok: false, model, status: 200, error: `${model}: ${blockReason}`, retries };
            }

            const parsedJson = JSON.parse(stripJsonFences(rawText));
            const frame = convertGeminiPayloadToFrame(parsedJson, options);
            if (!frame) {
                return { ok: false, model, status: 200, error: `${model}: invalid JSON structure`, retries };
            }

            setCachedCfgPreset(model, preset);
            clearModelCooldown(model);
            return { ok: true, model, preset, frame, retries };
        } catch (reqErr) {
            if (timer) clearTimeout(timer);
            if (externalSignal) externalSignal.removeEventListener('abort', onExtAbort);
            if (externalSignal?.aborted && !timedOut) {
                return { ok: false, aborted: true, model, status: 0, error: 'cancelled', retries };
            }
            if (timedOut) {
                markModelCooldown(model);
                return { ok: false, timedOut: true, model, status: 0, error: `${model}: timeout (>${Math.round(timeoutHere / 1000)}s)`, retries };
            }
            return { ok: false, model, status: 0, error: `${model}: ${reqErr?.message || reqErr}`, retries };
        }
    }

    return { ok: false, model, status: 400, error: `${model}: no compatible config preset`, retries };
}

/**
 * Turbo Gemini Vision scan:
 * - Zero discovery latency when cached model is healthy.
 * - Parallel hedged backup race at 6.5s if primary stalls (winner cancels loser!).
 * - Strict 28s wall-clock cap so a screenshot can NEVER hang 2-3 minutes.
 */
export async function scanScreenshotWithGeminiApi(file, options = {}) {
    const apiKey = String(options.apiKey || getSavedGeminiApiKey() || '').trim();
    if (!apiKey) return { ok: false, fallbackReason: 'no_api_key' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, fallbackReason: 'Internet connection required — API-Only Mode.' };
    }

    const { onStatus = null, fileIndex = 0, totalFiles = 1, signal: userSignal = null, scanMode = 'auto' } = options;
    const t0 = nowMs();
    const deadlineMs = t0 + TOTAL_SCAN_CAP_MS;
    const prefix = totalFiles > 1 ? `SS ${fileIndex + 1}/${totalFiles}` : 'SS 1/1';
    const maxOutputTokens = scanMode === 'auto' ? 4096 : 2560;

    const emit = (msg) => {
        if (typeof onStatus === 'function') onStatus(msg);
    };

    try {
        emit(`${prefix} • Optimizing image...`);
        const imgPayload = await fileToBase64Payload(file);
        if (userSignal?.aborted) return { ok: false, cancelled: true, fallbackReason: 'Scan cancelled' };

        const promptText = buildCricketExtractionPrompt(options);
        const cachedModel = getCachedGeminiModel();
        let candidates = [];
        let discovered = false;

        // Fast path: reuse cached model + cached list immediately with ZERO network discovery delay
        const listCache = safeReadJson(GEMINI_LIST_CACHE_KEY, null);
        const cachedList = (listCache && Array.isArray(listCache.models)) ? listCache.models : [];
        const addCand = (m) => {
            const c = String(m || '').replace(/^models\//i, '').trim();
            if (c && !/gemini-(?:1\.|2\.0)/i.test(c) && !candidates.includes(c)) candidates.push(c);
        };
        if (cachedModel && !isModelCoolingDown(cachedModel)) addCand(cachedModel);
        for (const m of cachedList) { if (!isModelCoolingDown(m)) addCand(m); }
        for (const m of FALLBACK_GEMINI_MODELS) { if (!isModelCoolingDown(m)) addCand(m); }

        if (candidates.length === 0) {
            emit(`${prefix} • Finding fastest Gemini model...`);
            const disc = await discoverAvailableGeminiModels(apiKey, { signal: userSignal });
            discovered = true;
            candidates = disc.models.slice(0, 6);
        }

        const errors = [];
        let totalRetries = 0;
        let usedHedge = false;

        const finishSuccess = (winRes) => {
            setCachedGeminiModel(winRes.model);
            const dur = Math.round(nowMs() - t0);
            const frame = winRes.frame;
            frame.qualityReport = {
                originalWidth: imgPayload.originalWidth,
                originalHeight: imgPayload.originalHeight,
                scaleFactor: 1,
                passesUsed: 1,
                payloadKB: imgPayload.payloadKB,
                encodeMs: imgPayload.encodeMs,
                durationMs: dur,
                modelUsed: winRes.model,
                cfgPreset: winRes.preset,
                hedged: usedHedge,
                retries: totalRetries,
                strategyUsed: `gemini_api:${winRes.model}`,
                engine: 'gemini_api',
                downscaled: true
            };
            frame.visualProfile = {
                provider: `GEMINI (${winRes.model})`,
                theme: 'dark',
                activeInnings: frame.activeInnings
            };
            frame.stageLogs = [{
                stage: `gemini_vision_${winRes.model}`,
                durationMs: dur,
                payloadKB: imgPayload.payloadKB,
                encodeMs: imgPayload.encodeMs,
                preset: winRes.preset,
                hedged: usedHedge,
                retries: totalRetries,
                error: null
            }];
            return {
                ok: true,
                frame,
                modelUsed: winRes.model,
                durationMs: dur,
                payloadKB: imgPayload.payloadKB,
                hedged: usedHedge,
                retries: totalRetries
            };
        };

        // ---- STEP 1: Primary + Smart Hedged Backup Race (at 6.5s) ----
        const primaryModel = candidates[0];
        const backupModel = candidates.slice(1).find(m => !isModelCoolingDown(m)) || null;
        const tried = new Set();
        let hitRateLimit = false;
        let maxRetryAfterMs = 0;

        if (primaryModel && nowMs() < deadlineMs - 1500) {
            tried.add(primaryModel);
            emit(`${prefix} • ${primaryModel} (${imgPayload.payloadKB} KB)...`);

            const primaryCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const backupCtrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const onUserAbort = () => {
                try { primaryCtrl?.abort(); } catch (e) {}
                try { backupCtrl?.abort(); } catch (e) {}
            };
            if (userSignal) userSignal.addEventListener('abort', onUserAbort, { once: true });

            try {
                const raceOutcome = await new Promise((resolve) => {
                    let settled = false;
                    let pending = 1;
                    let hedgeTimer = null;
                    let backupStarted = false;

                    const done = (val) => {
                        if (settled) return;
                        settled = true;
                        if (hedgeTimer) clearTimeout(hedgeTimer);
                        resolve(val);
                    };

                    const handleRes = (res, otherCtrl) => {
                        totalRetries += (res.retries || 0);
                        if (res.ok) {
                            try { otherCtrl?.abort(); } catch (e) {}
                            done({ winner: res });
                            return;
                        }
                        if (res.fatalAuthError) {
                            try { otherCtrl?.abort(); } catch (e) {}
                            done({ fatalAuthError: res.fatalAuthError });
                            return;
                        }
                        if (res.isRateLimit) {
                            hitRateLimit = true;
                            if ((res.retryAfterMs || 0) > maxRetryAfterMs) maxRetryAfterMs = res.retryAfterMs;
                        }
                        if (res.error && res.error !== 'cancelled') errors.push(res.error);
                        if (res.recommended && !tried.has(res.recommended)) {
                            candidates.splice(1, 0, res.recommended);
                        }
                        pending--;
                        const nextFailover = candidates.find(m => !tried.has(m) && !isModelCoolingDown(m));
                        if (!backupStarted && !res.isRateLimit && nextFailover && !userSignal?.aborted && nowMs() < deadlineMs - 2000) {
                            launchBackup(true, nextFailover);
                            return;
                        }
                        if (pending <= 0) done({ winner: null });
                    };

                    const launchBackup = (isFailover = false, forcedModel = null) => {
                        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
                        const nextModel = forcedModel || ((backupModel && !tried.has(backupModel) && !isModelCoolingDown(backupModel))
                            ? backupModel
                            : candidates.find(m => !tried.has(m) && !isModelCoolingDown(m)));
                        if (backupStarted || settled || !nextModel) return;
                        backupStarted = true;
                        tried.add(nextModel);
                        pending++;
                        if (!isFailover) {
                            usedHedge = true;
                            emit(`${prefix} • Slow response, racing ${nextModel}...`);
                        } else {
                            emit(`${prefix} • Retrying with ${nextModel}...`);
                        }
                        executeModelExtraction({
                            model: nextModel, apiKey, promptText, imgPayload, options,
                            maxOutputTokens, attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
                            externalSignal: backupCtrl?.signal || userSignal,
                            deadlineMs
                        }).then(r => handleRes(r, primaryCtrl));
                    };

                    if (backupModel && !tried.has(backupModel)) {
                        hedgeTimer = setTimeout(() => launchBackup(false), HEDGE_DELAY_MS);
                    }

                    executeModelExtraction({
                        model: primaryModel, apiKey, promptText, imgPayload, options,
                        maxOutputTokens, attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
                        externalSignal: primaryCtrl?.signal || userSignal,
                        deadlineMs
                    }).then(r => handleRes(r, backupCtrl));
                });

                if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
                if (userSignal?.aborted) return { ok: false, cancelled: true, fallbackReason: 'Scan cancelled' };
                if (raceOutcome?.fatalAuthError) return { ok: false, fallbackReason: raceOutcome.fatalAuthError };
                if (raceOutcome?.winner?.ok) return finishSuccess(raceOutcome.winner);
            } finally {
                if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
            }
        }

        // ---- STEP 2: One quick live discovery + remaining fast candidates (within 28s hard cap) ----
        if (!discovered && !userSignal?.aborted && nowMs() < deadlineMs - 3000) {
            setCachedGeminiModel('');
            emit(`${prefix} • Refreshing model list...`);
            const disc = await discoverAvailableGeminiModels(apiKey, { forceRefresh: true, signal: userSignal });
            for (const m of disc.models.slice(0, 6)) {
                if (!candidates.includes(m)) candidates.push(m);
            }
        }

        for (const model of candidates) {
            if (userSignal?.aborted) return { ok: false, cancelled: true, fallbackReason: 'Scan cancelled' };
            if (tried.has(model) || tried.size >= 4) continue;
            if (isModelCoolingDown(model) && !hitRateLimit) continue;
            if (nowMs() >= deadlineMs - 2000) break;
            tried.add(model);
            emit(`${prefix} • Trying ${model}...`);
            const res = await executeModelExtraction({
                model, apiKey, promptText, imgPayload, options,
                maxOutputTokens, attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
                externalSignal: userSignal,
                deadlineMs
            });
            totalRetries += (res.retries || 0);
            if (res.ok) return finishSuccess(res);
            if (res.fatalAuthError) return { ok: false, fallbackReason: res.fatalAuthError };
            if (res.isRateLimit) {
                hitRateLimit = true;
                if ((res.retryAfterMs || 0) > maxRetryAfterMs) maxRetryAfterMs = res.retryAfterMs;
            }
            if (res.error && res.error !== 'cancelled') errors.push(res.error);
        }

        // Single polite free-tier RPM retry when Google specifies a short wait (<= 12s)
        if (hitRateLimit && maxRetryAfterMs > 0 && maxRetryAfterMs <= 12000 && !userSignal?.aborted) {
            const retryModel = primaryModel || candidates[0];
            if (retryModel) {
                emit(`${prefix} • Free-tier rate limit, retrying in ${(maxRetryAfterMs / 1000).toFixed(1)}s...`);
                await new Promise(r => setTimeout(r, maxRetryAfterMs));
                if (!userSignal?.aborted) {
                    clearModelCooldown(retryModel);
                    const res = await executeModelExtraction({
                        model: retryModel, apiKey, promptText, imgPayload, options,
                        maxOutputTokens, attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
                        externalSignal: userSignal,
                        deadlineMs: nowMs() + ATTEMPT_TIMEOUT_MS + 1000
                    });
                    totalRetries += (res.retries || 0) + 1;
                    if (res.ok) return finishSuccess(res);
                    if (res.fatalAuthError) return { ok: false, fallbackReason: res.fatalAuthError };
                    if (res.error && res.error !== 'cancelled') errors.unshift(res.error);
                }
            }
        }

        if (userSignal?.aborted) return { ok: false, cancelled: true, fallbackReason: 'Scan cancelled' };
        const durSec = ((nowMs() - t0) / 1000).toFixed(1);
        const uniqueErrs = [...new Set(errors)];
        const primaryErr = hitRateLimit
            ? `Free-tier RPM limit (5/min) hit${maxRetryAfterMs ? ` • retry ~${Math.ceil(maxRetryAfterMs/1000)}s` : ''} — ${uniqueErrs[0] || 'quota exceeded'}`
            : (uniqueErrs[0] || `Timed out after ${durSec}s`);
        return {
            ok: false,
            rateLimited: hitRateLimit,
            retryAfterMs: maxRetryAfterMs,
            durationMs: Math.round(nowMs() - t0),
            fallbackReason: `[${GEMINI_MODULE_VERSION}] ${primaryErr} (${durSec}s)`
        };
    } catch (err) {
        if (userSignal?.aborted) return { ok: false, cancelled: true, fallbackReason: 'Scan cancelled' };
        return { ok: false, fallbackReason: `[${GEMINI_MODULE_VERSION}] Gemini AI error (${err?.message || err})` };
    }
}

/**
 * PitchStats Pro V140 — Real Gemini AI Cricket Analyst Chat (`askGeminiCricketAnalyst`)
 * - Reuses the user's saved Gemini API key, cached fastest model, and thinking-off config.
 * - Grounded in real Local DB context when available, and accurately answers ANY cricket
 *   question (e.g., Virat Kohli, matchups, tactics, rules) when a player is not in Local DB.
 * - Never fabricates Local DB numbers.
 */
export async function askGeminiCricketAnalyst(question, dbContext = {}, options = {}) {
    const cleanQ = String(question || '').trim();
    if (!cleanQ) return { ok: false, reason: 'Empty question' };

    const apiKey = String(options.apiKey || getSavedGeminiApiKey() || '').trim();
    if (!apiKey) return { ok: false, reason: 'no_api_key' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, reason: 'Device offline' };
    }

    const t0 = nowMs();
    const timeoutMs = Number(options.timeoutMs) || 16000;
    const history = Array.isArray(options.history) ? options.history.slice(-4) : [];

    // Build candidate list from healthy cached models first (zero discovery delay)
    const candidates = [];
    const addCand = (m) => {
        const c = String(m || '').replace(/^models\//i, '').trim();
        if (c && !/gemini-(?:1\.|2\.0)/i.test(c) && !candidates.includes(c)) candidates.push(c);
    };
    const cachedModel = getCachedGeminiModel();
    const listCache = safeReadJson(GEMINI_LIST_CACHE_KEY, null);
    const cachedList = (listCache && Array.isArray(listCache.models)) ? listCache.models : [];
    if (cachedModel && !isModelCoolingDown(cachedModel)) addCand(cachedModel);
    for (const m of cachedList) { if (!isModelCoolingDown(m)) addCand(m); }
    for (const m of FALLBACK_GEMINI_MODELS) { if (!isModelCoolingDown(m)) addCand(m); }

    if (candidates.length === 0) {
        const disc = await discoverAvailableGeminiModels(apiKey);
        for (const m of disc.models.slice(0, 4)) addCand(m);
    }

    const historyTxt = history.length
        ? `\nRecent conversation:\n${history.map(h => `${h.role === 'user' ? 'User' : 'Analyst'}: ${h.text}`).join('\n')}`
        : '';

    const systemPrompt = `You are PitchStats Pro's expert Cricket Analyst AI.
Answer the user's cricket question directly, accurately, and concisely.

STRICT RULES:
1. Language: Match the user's language (if Romanized Hindi/Hinglish, reply in crisp Hinglish; if English, reply in Indian English).
2. Local DB Honesty: You are given JSON context from the user's saved PitchStats Pro database below.
   - If dbContext.localDbHasPlayer is true, cite those EXACT saved DB numbers for the user's database stats — never alter or invent DB numbers.
   - If the user asks about a player/team NOT in their saved DB (for example "Virat" / Virat Kohli when dbContext.localDbHasPlayer is false), clearly mention in bullet 1 that their saved PitchStats DB has no match record for that player yet, AND then give a genuinely helpful, accurate cricket analysis of that player/topic using your cricket knowledge!
   - NEVER ignore the user's question and NEVER dump generic ground baseline stats unless the user actually asked about the ground/match prediction.
3. Format: Return STRICT JSON only with this schema:
   {"title":"Short crisp title (max 52 chars)","bullets":["Bullet 1","Bullet 2","Bullet 3","Bullet 4"]}
   Provide 3 to 6 crisp, high-value analytical bullets (no markdown asterisks/bolding inside bullets).

User's PitchStats Local DB Context JSON:
${JSON.stringify(dbContext)}${historyTxt}

User Question: ${cleanQ}`;

    const errors = [];
    let hitRateLimit = false;

    for (const model of candidates.slice(0, 3)) {
        const presets = getGenConfigPresetOrder(model);
        for (let pi = 0; pi < presets.length; pi++) {
            const preset = presets[pi];
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            let timedOut = false;
            const timer = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;

            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: systemPrompt }] }],
                        generationConfig: buildGenConfig(preset, 800)
                    }),
                    ...(controller ? { signal: controller.signal } : {})
                });
                if (timer) clearTimeout(timer);

                if (!resp.ok) {
                    const errJson = await resp.json().catch(() => ({}));
                    const msg = errJson?.error?.message || `HTTP ${resp.status}`;
                    if (resp.status === 401 || resp.status === 403 || /api[_\s]?key/i.test(msg)) {
                        return { ok: false, reason: `Invalid API key (${resp.status})` };
                    }
                    if (resp.status === 400 && pi < presets.length - 1) continue;
                    if (resp.status === 429) {
                        hitRateLimit = true;
                        const waitMs = parseRetryAfterMs(msg);
                        markModelCooldown(model, waitMs > 0 ? waitMs : 35000);
                        errors.push(`${model} (429 rate-limit)`);
                    } else {
                        errors.push(`${model} (${resp.status})`);
                    }
                    break;
                }

                const data = await resp.json();
                const partsArr = data?.candidates?.[0]?.content?.parts || [];
                const rawText = partsArr.filter(p => !p.thought).map(p => p.text || '').join('\n').trim()
                    || partsArr.map(p => p.text || '').join('\n').trim();
                if (!rawText) {
                    errors.push(`${model}: empty response`);
                    break;
                }

                let parsed = null;
                try {
                    parsed = JSON.parse(stripJsonFences(rawText));
                } catch (parseErr) {
                    // Graceful plain-text fallback if model returned non-JSON text
                    const lines = rawText.split(/\n+/).map(l => l.replace(/^[\-\*•\d\.\)\s]+/, '').trim()).filter(Boolean);
                    if (lines.length > 0) {
                        parsed = { title: `AI Cricket Analyst • ${cleanQ.slice(0, 28)}`, bullets: lines.slice(0, 6) };
                    }
                }

                if (!parsed || !Array.isArray(parsed.bullets) || parsed.bullets.length === 0) {
                    errors.push(`${model}: malformed reply`);
                    break;
                }

                setCachedGeminiModel(model);
                setCachedCfgPreset(model, preset);
                clearModelCooldown(model);
                return {
                    ok: true,
                    title: String(parsed.title || 'AI Cricket Analyst').trim(),
                    bullets: parsed.bullets.map(b => String(b || '').trim()).filter(Boolean).slice(0, 7),
                    modelUsed: model,
                    durationMs: Math.round(nowMs() - t0)
                };
            } catch (err) {
                if (timer) clearTimeout(timer);
                if (timedOut) {
                    markModelCooldown(model, 45000);
                    errors.push(`${model} (timeout)`);
                } else {
                    errors.push(`${model} (${err?.message || 'network'})`);
                }
                break;
            }
        }
        if (hitRateLimit) break;
    }

    return {
        ok: false,
        rateLimited: hitRateLimit,
        reason: hitRateLimit
            ? 'Free-tier API limit (429) hit — 10-15s ruk kar dubara try karein'
            : (errors[0] || 'Gemini AI unreachable')
    };
}

