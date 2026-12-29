/**
 * PitchStats Pro V112 — Teacher-Student Self-Learning OCR Brain with Automatic Firebase Cloud Sync
 *
 * - Offline-First: Reads/writes instantly to `localStorage` (`pitchstats_ocr_brain_v1`).
 * - Automatic Cloud Sync: Whenever new players, typo rules, team codes, or phone column priors
 *   are learned (from Gemini Vision AI scans, manual user edits, or offline calibrations),
 *   automatically merges & uploads to Firestore (`ocrBrain/master`, with seamless fallback to
 *   `pitchReports/__ocr_brain_master__` if Firestore rules restrict new collections).
 * - Multi-Device Live Sync: Subscribes via `onSnapshot` so all your devices share one growing OCR Brain.
 */

export const OCR_BRAIN_STORAGE_KEY = 'pitchstats_ocr_brain_v1';
export const OCR_BRAIN_PRIMARY_COLLECTION = 'ocrBrain';
export const OCR_BRAIN_PRIMARY_DOC = 'master';
export const OCR_BRAIN_FALLBACK_COLLECTION = 'pitchReports';
export const OCR_BRAIN_FALLBACK_DOC = '__ocr_brain_master__';

const MAX_PLAYERS = 600;
const MAX_CORRECTIONS = 300;
const MAX_TEAMS = 120;

let memoryBrain = null;
let cloudBridge = null;
let cloudUnsub = null;
let uploadTimer = null;
let pendingCloudUpload = false;
let activeCloudTarget = { col: OCR_BRAIN_PRIMARY_COLLECTION, id: OCR_BRAIN_PRIMARY_DOC };
let syncStatus = {
    state: 'local', // 'local' | 'syncing' | 'synced' | 'offline' | 'auth_needed' | 'error'
    lastSyncedAt: 0,
    target: 'local',
    lastError: null
};

function defaultBrain() {
    return {
        version: 2,
        updatedAtMs: 0,
        resetAtMs: 0,
        players: {},        // aliasKey -> { name, team, hits, lastSeen }
        corrections: {},    // normWrongKey -> correctName
        teamAliases: {},    // codeLower -> fullNameLower
        layoutPriors: {},   // `${provider}::${aspectBucket}` -> { batCols, bowlCols, sessionCols, samples }
        stats: {
            teacherScans: 0,
            manualEditsLearned: 0,
            offlineFixesApplied: 0,
            layoutCalibrations: 0
        }
    };
}

function cleanNameSimple(raw) {
    return String(raw || '')
        .replace(/\(\s*(?:c\s*&\s*wk|c|wk|sub|imp)\s*\)/gi, '')
        .replace(/\b(impact|sub)\b/gi, '')
        .replace(/[→←↓↑•*<>«»✓✔†]+/g, '')
        .replace(/[^A-Za-z .'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normKey(raw) {
    return cleanNameSimple(raw).toLowerCase().replace(/[^a-z]/g, '').trim();
}

function aliasKey(raw) {
    const clean = cleanNameSimple(raw).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const parts = clean.split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0];
    return `${parts[0][0]}_${parts[parts.length - 1]}`;
}

function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    if (Math.abs(m - n) > 3) return Math.abs(m - n);
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= n; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        [prev, curr] = [curr, prev];
    }
    return prev[n];
}

function normalizeBrainShape(raw) {
    const base = defaultBrain();
    if (!raw || typeof raw !== 'object') return base;
    return {
        ...base,
        version: 2,
        updatedAtMs: Number(raw.updatedAtMs) || 0,
        resetAtMs: Number(raw.resetAtMs) || 0,
        players: raw.players && typeof raw.players === 'object' ? { ...raw.players } : {},
        corrections: raw.corrections && typeof raw.corrections === 'object' ? { ...raw.corrections } : {},
        teamAliases: raw.teamAliases && typeof raw.teamAliases === 'object' ? { ...raw.teamAliases } : {},
        layoutPriors: raw.layoutPriors && typeof raw.layoutPriors === 'object' ? { ...raw.layoutPriors } : {},
        stats: { ...base.stats, ...(raw.stats || {}) }
    };
}

function pruneBrain(brain) {
    const pKeys = Object.keys(brain.players);
    if (pKeys.length > MAX_PLAYERS) {
        pKeys.sort((a, b) => (brain.players[b].hits || 0) - (brain.players[a].hits || 0) || (brain.players[b].lastSeen || 0) - (brain.players[a].lastSeen || 0));
        for (const k of pKeys.slice(MAX_PLAYERS)) delete brain.players[k];
    }
    const cKeys = Object.keys(brain.corrections);
    if (cKeys.length > MAX_CORRECTIONS) {
        for (const k of cKeys.slice(0, cKeys.length - MAX_CORRECTIONS)) delete brain.corrections[k];
    }
    const tKeys = Object.keys(brain.teamAliases);
    if (tKeys.length > MAX_TEAMS) {
        for (const k of tKeys.slice(0, tKeys.length - MAX_TEAMS)) delete brain.teamAliases[k];
    }
    return brain;
}

function brainSignature(b) {
    const n = normalizeBrainShape(b);
    return JSON.stringify({
        p: Object.keys(n.players).sort().map(k => [k, n.players[k]?.name, n.players[k]?.team]),
        c: Object.keys(n.corrections).sort().map(k => [k, n.corrections[k]]),
        t: Object.keys(n.teamAliases).sort().map(k => [k, n.teamAliases[k]]),
        l: Object.keys(n.layoutPriors).sort().map(k => [k, n.layoutPriors[k]?.samples || 0])
    });
}

/**
 * Two-way non-destructive merge of Local Brain + Cloud Brain.
 * Respects explicit Reset timestamps (`resetAtMs`) so a fresh reset isn't resurrected by stale devices.
 */
export function mergeOcrBrains(localRaw, cloudRaw) {
    const loc = normalizeBrainShape(localRaw);
    const cld = normalizeBrainShape(cloudRaw);

    // If one side was explicitly reset MORE recently than the other side was updated, honor the reset!
    if (cld.resetAtMs > 0 && cld.resetAtMs > (loc.updatedAtMs || 0)) {
        return cld;
    }
    if (loc.resetAtMs > 0 && loc.resetAtMs > (cld.updatedAtMs || 0)) {
        return loc;
    }

    const merged = defaultBrain();
    merged.resetAtMs = Math.max(loc.resetAtMs || 0, cld.resetAtMs || 0);
    merged.updatedAtMs = Math.max(loc.updatedAtMs || 0, cld.updatedAtMs || 0);

    // 1. Merge players (keep fuller name, non-empty team, max hits, latest lastSeen)
    const allPKeys = new Set([...Object.keys(cld.players), ...Object.keys(loc.players)]);
    for (const k of allPKeys) {
        const a = cld.players[k];
        const b = loc.players[k];
        if (a && !b) {
            merged.players[k] = { ...a };
        } else if (!a && b) {
            merged.players[k] = { ...b };
        } else if (a && b) {
            const nameA = String(a.name || '');
            const nameB = String(b.name || '');
            const bestName = (nameB.length > nameA.length && nameB.includes(' ')) ? nameB : (nameA || nameB);
            merged.players[k] = {
                name: bestName,
                team: b.team || a.team || '',
                hits: Math.max(Number(a.hits) || 0, Number(b.hits) || 0),
                lastSeen: Math.max(Number(a.lastSeen) || 0, Number(b.lastSeen) || 0)
            };
        }
    }

    // 2. Merge corrections (local edits take priority on conflict)
    merged.corrections = { ...cld.corrections, ...loc.corrections };

    // 3. Merge team aliases
    merged.teamAliases = { ...cld.teamAliases, ...loc.teamAliases };

    // 4. Merge layout priors (keep higher sample count per device/provider bucket)
    const allLKeys = new Set([...Object.keys(cld.layoutPriors), ...Object.keys(loc.layoutPriors)]);
    for (const k of allLKeys) {
        const a = cld.layoutPriors[k];
        const b = loc.layoutPriors[k];
        if (a && !b) merged.layoutPriors[k] = { ...a };
        else if (!a && b) merged.layoutPriors[k] = { ...b };
        else if (a && b) {
            merged.layoutPriors[k] = ((b.samples || 0) >= (a.samples || 0)) ? { ...a, ...b } : { ...b, ...a };
        }
    }

    // 5. Merge stats
    merged.stats = {
        teacherScans: Math.max(loc.stats.teacherScans || 0, cld.stats.teacherScans || 0),
        manualEditsLearned: Math.max(loc.stats.manualEditsLearned || 0, cld.stats.manualEditsLearned || 0),
        offlineFixesApplied: Math.max(loc.stats.offlineFixesApplied || 0, cld.stats.offlineFixesApplied || 0),
        layoutCalibrations: Math.max(loc.stats.layoutCalibrations || 0, cld.stats.layoutCalibrations || 0)
    };

    return pruneBrain(merged);
}

function persistLocalOnly(brain) {
    memoryBrain = pruneBrain(normalizeBrainShape(brain));
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(OCR_BRAIN_STORAGE_KEY, JSON.stringify(memoryBrain));
        }
    } catch (e) {}
    return memoryBrain;
}

function notifyUi() {
    try {
        cloudBridge?.onBrainUpdated?.(getOcrBrainSummary());
    } catch (e) {}
}

export function loadOcrBrain() {
    if (memoryBrain) return memoryBrain;
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(OCR_BRAIN_STORAGE_KEY) : null;
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                memoryBrain = normalizeBrainShape(parsed);
                return memoryBrain;
            }
        }
    } catch (e) {}
    memoryBrain = defaultBrain();
    return memoryBrain;
}

/**
 * Uploads current OCR Brain to Firestore (`ocrBrain/master`, auto-fallback to `pitchReports/__ocr_brain_master__`).
 */
export async function syncOcrBrainToCloud(options = {}) {
    const brain = loadOcrBrain();
    if (!cloudBridge?.db || !cloudBridge?.doc || !cloudBridge?.setDoc) {
        syncStatus = { ...syncStatus, state: 'local', target: 'local' };
        notifyUi();
        return { ok: false, reason: 'no_cloud_bridge' };
    }
    if (typeof cloudBridge.getIsAdmin === 'function' && !cloudBridge.getIsAdmin()) {
        pendingCloudUpload = true;
        syncStatus = { ...syncStatus, state: 'auth_needed', lastError: null };
        notifyUi();
        return { ok: false, reason: 'auth_needed' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        pendingCloudUpload = true;
        syncStatus = { ...syncStatus, state: 'offline', lastError: null };
        notifyUi();
        return { ok: false, reason: 'offline' };
    }

    syncStatus = { ...syncStatus, state: 'syncing', lastError: null };
    notifyUi();

    const payload = {
        ...brain,
        isSystemOcrBrain: true,
        updatedAtMs: brain.updatedAtMs || Date.now(),
        updatedAt: cloudBridge.serverTimestamp ? cloudBridge.serverTimestamp() : new Date()
    };

    const tryWrite = async (col, id) => {
        const ref = cloudBridge.doc(cloudBridge.db, col, id);
        await cloudBridge.setDoc(ref, payload, { merge: !options.replace });
        activeCloudTarget = { col, id };
    };

    try {
        await tryWrite(activeCloudTarget.col, activeCloudTarget.id);
        pendingCloudUpload = false;
        syncStatus = { state: 'synced', lastSyncedAt: Date.now(), target: `${activeCloudTarget.col}/${activeCloudTarget.id}`, lastError: null };
        notifyUi();
        return { ok: true, target: syncStatus.target };
    } catch (err) {
        const code = String(err?.code || err?.message || '').toLowerCase();
        // If primary `ocrBrain` collection is blocked by custom Firestore rules, seamlessly fall back to `pitchReports`!
        if (activeCloudTarget.col === OCR_BRAIN_PRIMARY_COLLECTION && (code.includes('permission') || code.includes('denied'))) {
            try {
                await tryWrite(OCR_BRAIN_FALLBACK_COLLECTION, OCR_BRAIN_FALLBACK_DOC);
                pendingCloudUpload = false;
                syncStatus = { state: 'synced', lastSyncedAt: Date.now(), target: `${OCR_BRAIN_FALLBACK_COLLECTION}/${OCR_BRAIN_FALLBACK_DOC}`, lastError: null };
                subscribeCloudDoc(OCR_BRAIN_FALLBACK_COLLECTION, OCR_BRAIN_FALLBACK_DOC);
                notifyUi();
                return { ok: true, target: syncStatus.target, usedFallback: true };
            } catch (fbErr) {
                pendingCloudUpload = true;
                syncStatus = { ...syncStatus, state: 'error', lastError: fbErr?.message || String(fbErr) };
                notifyUi();
                return { ok: false, reason: syncStatus.lastError };
            }
        }
        pendingCloudUpload = true;
        syncStatus = { ...syncStatus, state: 'error', lastError: err?.message || String(err) };
        notifyUi();
        return { ok: false, reason: syncStatus.lastError };
    }
}

function scheduleCloudUpload(options = {}) {
    pendingCloudUpload = true;
    if (!cloudBridge) return;
    if (uploadTimer) clearTimeout(uploadTimer);
    uploadTimer = setTimeout(() => {
        uploadTimer = null;
        syncOcrBrainToCloud(options).catch(() => {});
    }, options.immediate ? 50 : 700);
}

function subscribeCloudDoc(col, id) {
    if (typeof cloudUnsub === 'function') {
        try { cloudUnsub(); } catch (e) {}
        cloudUnsub = null;
    }
    if (!cloudBridge?.db || !cloudBridge?.doc || !cloudBridge?.onSnapshot) return;

    try {
        const ref = cloudBridge.doc(cloudBridge.db, col, id);
        cloudUnsub = cloudBridge.onSnapshot(ref, (snap) => {
            const localNow = loadOcrBrain();
            if (!snap || !snap.exists || !snap.exists()) {
                // Cloud doc doesn't exist yet -> if local has learned data & admin logged in, upload automatically!
                const hasLocalData = Object.keys(localNow.players).length > 0 ||
                    Object.keys(localNow.corrections).length > 0 ||
                    Object.keys(localNow.teamAliases).length > 0 ||
                    Object.keys(localNow.layoutPriors).length > 0;
                if (hasLocalData) {
                    scheduleCloudUpload({ immediate: true });
                } else {
                    syncStatus = { ...syncStatus, state: cloudBridge.getIsAdmin?.() ? 'synced' : 'auth_needed', target: `${col}/${id}` };
                    notifyUi();
                }
                return;
            }

            const cloudData = snap.data() || {};
            const merged = mergeOcrBrains(localNow, cloudData);
            const cloudSig = brainSignature(cloudData);
            const mergedSig = brainSignature(merged);

            persistLocalOnly(merged);
            activeCloudTarget = { col, id };

            if (mergedSig !== cloudSig && cloudBridge.getIsAdmin?.()) {
                // Local device had newer offline learnings -> push merged brain back up to Firebase!
                scheduleCloudUpload({ immediate: true });
            } else {
                pendingCloudUpload = false;
                syncStatus = { state: 'synced', lastSyncedAt: Date.now(), target: `${col}/${id}`, lastError: null };
                notifyUi();
            }
        }, (err) => {
            const code = String(err?.code || err?.message || '').toLowerCase();
            if (col === OCR_BRAIN_PRIMARY_COLLECTION && (code.includes('permission') || code.includes('denied'))) {
                activeCloudTarget = { col: OCR_BRAIN_FALLBACK_COLLECTION, id: OCR_BRAIN_FALLBACK_DOC };
                subscribeCloudDoc(OCR_BRAIN_FALLBACK_COLLECTION, OCR_BRAIN_FALLBACK_DOC);
            } else {
                syncStatus = { ...syncStatus, state: 'local', lastError: err?.message || null };
                notifyUi();
            }
        });
    } catch (e) {}
}

/**
 * Connects the local OCR Brain to Firebase Firestore for automatic two-way cloud sync.
 */
export function initOcrBrainCloudSync({ db, doc, setDoc, onSnapshot, serverTimestamp, getIsAdmin, onBrainUpdated }) {
    cloudBridge = { db, doc, setDoc, onSnapshot, serverTimestamp, getIsAdmin, onBrainUpdated };
    loadOcrBrain();
    subscribeCloudDoc(activeCloudTarget.col, activeCloudTarget.id);

    if (typeof window !== 'undefined' && !window.__ocrBrainOnlineListenerBound) {
        window.__ocrBrainOnlineListenerBound = true;
        window.addEventListener('online', () => {
            if (pendingCloudUpload) scheduleCloudUpload({ immediate: true });
        });
    }
    notifyUi();
}

/**
 * Call from `onAuthStateChanged` whenever admin login status changes.
 * Automatically flushes any offline learnings to Firebase on login!
 */
export function notifyOcrBrainAuth(isAdmin) {
    if (!cloudBridge) return;
    if (isAdmin) {
        const b = loadOcrBrain();
        const hasData = Object.keys(b.players).length > 0 || Object.keys(b.corrections).length > 0 || Object.keys(b.teamAliases).length > 0;
        if (pendingCloudUpload || (hasData && syncStatus.state !== 'synced')) {
            scheduleCloudUpload({ immediate: true });
        } else {
            notifyUi();
        }
    } else {
        if (syncStatus.state !== 'synced') {
            syncStatus = { ...syncStatus, state: 'auth_needed' };
        }
        notifyUi();
    }
}

export function saveOcrBrain(brain = memoryBrain, options = {}) {
    if (!brain) return;
    brain.updatedAtMs = Date.now();
    persistLocalOnly(brain);
    if (options.skipCloud !== true) {
        scheduleCloudUpload({ replace: !!options.replace });
    }
    notifyUi();
}

export function resetOcrBrain() {
    const fresh = defaultBrain();
    fresh.resetAtMs = Date.now();
    fresh.updatedAtMs = fresh.resetAtMs;
    persistLocalOnly(fresh);
    scheduleCloudUpload({ immediate: true, replace: true });
    notifyUi();
    return fresh;
}

export function getOcrBrainSyncState() {
    return { ...syncStatus, pendingCloudUpload };
}

export function getOcrBrainSummary() {
    const b = loadOcrBrain();
    return {
        playersCount: Object.keys(b.players).length,
        correctionsCount: Object.keys(b.corrections).length,
        teamsCount: Object.keys(b.teamAliases).length,
        layoutsCount: Object.keys(b.layoutPriors).length,
        teacherScans: b.stats.teacherScans || 0,
        manualEditsLearned: b.stats.manualEditsLearned || 0,
        offlineFixesApplied: b.stats.offlineFixesApplied || 0,
        cloudState: syncStatus.state,
        cloudTarget: syncStatus.target,
        pendingCloudUpload
    };
}

export function getLearnedTeamAliases() {
    return loadOcrBrain().teamAliases || {};
}

export function getLearnedLayoutPriors(provider, aspectBucket = 'standard') {
    if (!provider) return null;
    const b = loadOcrBrain();
    const key = `${provider}::${aspectBucket || 'standard'}`;
    const entry = b.layoutPriors?.[key];
    if (!entry || (entry.samples || 0) < 1) return null;
    return entry;
}

function recordPlayer(brain, rawName, teamName = '') {
    const clean = cleanNameSimple(rawName);
    if (!clean || clean.length < 3 || clean.length > 36) return false;
    const ak = aliasKey(clean);
    if (!ak || ak.length < 3) return false;
    const prev = brain.players[ak];
    const preferNewName = !prev || (clean.length > prev.name.length && clean.includes(' '));
    brain.players[ak] = {
        name: preferNewName ? clean : prev.name,
        team: teamName ? cleanNameSimple(teamName) : (prev?.team || ''),
        hits: (prev?.hits || 0) + 1,
        lastSeen: Date.now()
    };
    return !prev;
}

function recordTeamMapping(brain, shortOrRawA, fullOrRawB) {
    const a = cleanNameSimple(shortOrRawA).toLowerCase();
    const b = cleanNameSimple(fullOrRawB).toLowerCase();
    if (!a || !b || a === b) return false;
    const [code, full] = a.length <= b.length ? [a, b] : [b, a];
    if (code.length < 2 || code.length > 8 || full.length <= code.length) return false;
    if (brain.teamAliases[code] === full) return false;
    brain.teamAliases[code] = full;
    return true;
}

export function learnFromGeminiFrame(frame, matchTeams = null) {
    if (!frame || frame.unsupported) return { newPlayers: 0, newTeams: 0 };
    const brain = loadOcrBrain();
    let newPlayers = 0;
    let newTeams = 0;

    const innNo = frame.detectedInnings || frame.activeInnings || 1;
    const batTeam = frame.expandedTeam || matchTeams?.[innNo] || '';
    const oppTeam = matchTeams?.[innNo === 1 ? 2 : 1] || '';

    for (const b of (frame.batters || [])) {
        if (recordPlayer(brain, b.name, batTeam)) newPlayers++;
        if (b.dismissedBy && recordPlayer(brain, b.dismissedBy, oppTeam)) newPlayers++;
    }
    for (const bw of (frame.bowlers || [])) {
        if (recordPlayer(brain, bw.name, oppTeam)) newPlayers++;
    }
    for (const f of (frame.fow || [])) {
        if (recordPlayer(brain, f.batsman, batTeam)) newPlayers++;
    }
    for (const dnb of (frame.didNotBat || [])) {
        if (recordPlayer(brain, dnb, batTeam)) newPlayers++;
    }

    for (const n of [1, 2]) {
        const hdrTeam = frame.inningsScoreHeader?.[n]?.team;
        const matchTm = matchTeams?.[n];
        if (hdrTeam && matchTm && recordTeamMapping(brain, matchTm, hdrTeam)) newTeams++;
    }
    if (frame.expandedTeam && matchTeams?.[innNo]) {
        if (recordTeamMapping(brain, matchTeams[innNo], frame.expandedTeam)) newTeams++;
    }

    brain.stats.teacherScans = (brain.stats.teacherScans || 0) + 1;
    saveOcrBrain(brain);
    return { newPlayers, newTeams };
}

export function learnFromUserSave(scannedSnapshot, savedData, matchTeams = null) {
    const brain = loadOcrBrain();
    let rulesLearned = 0;
    let playersLearned = 0;

    const compareLists = (origList, finalList, teamName) => {
        const origArr = Array.isArray(origList) ? origList : [];
        const finalArr = Array.isArray(finalList) ? finalList : [];

        for (const p of finalArr) {
            if (p?.name && recordPlayer(brain, p.name, teamName)) playersLearned++;
            if (p?.dismissedBy && recordPlayer(brain, p.dismissedBy, '')) playersLearned++;
        }

        const minLen = Math.min(origArr.length, finalArr.length);
        for (let i = 0; i < minLen; i++) {
            const origName = cleanNameSimple(origArr[i]?.name || '');
            const finalName = cleanNameSimple(finalArr[i]?.name || '');
            if (!origName || !finalName) continue;
            const ok = normKey(origName);
            const fk = normKey(finalName);
            if (!ok || !fk || ok === fk) continue;

            const dist = levenshtein(ok, fk);
            const maxAllowed = Math.max(2, Math.floor(Math.max(ok.length, fk.length) * 0.35));
            const sameAlias = aliasKey(origName) === aliasKey(finalName);
            if (dist <= maxAllowed || sameAlias) {
                if (brain.corrections[ok] !== finalName) {
                    brain.corrections[ok] = finalName;
                    rulesLearned++;
                }
            }
        }
    };

    compareLists(scannedSnapshot?.inn1?.batters, savedData?.inn1?.batters, matchTeams?.[1] || '');
    compareLists(scannedSnapshot?.inn1?.bowlers, savedData?.inn1?.bowlers, matchTeams?.[2] || '');
    compareLists(scannedSnapshot?.inn2?.batters, savedData?.inn2?.batters, matchTeams?.[2] || '');
    compareLists(scannedSnapshot?.inn2?.bowlers, savedData?.inn2?.bowlers, matchTeams?.[1] || '');

    if (rulesLearned > 0) {
        brain.stats.manualEditsLearned = (brain.stats.manualEditsLearned || 0) + rulesLearned;
    }
    saveOcrBrain(brain);
    return { rulesLearned, playersLearned };
}

export function learnLayoutPriors(provider, aspectBucket, cols = {}) {
    if (!provider || !cols) return;
    const brain = loadOcrBrain();
    const key = `${provider}::${aspectBucket || 'standard'}`;
    const prev = brain.layoutPriors[key] || { batCols: {}, bowlCols: {}, sessionCols: {}, samples: 0 };
    const n = Math.min(prev.samples || 0, 12);
    const blend = (oldObj, newObj) => {
        if (!newObj || typeof newObj !== 'object') return oldObj || {};
        const merged = { ...(oldObj || {}) };
        for (const [k, v] of Object.entries(newObj)) {
            if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v >= 1) continue;
            merged[k] = merged[k] != null ? Number(((merged[k] * n + v) / (n + 1)).toFixed(4)) : Number(v.toFixed(4));
        }
        return merged;
    };

    brain.layoutPriors[key] = {
        batCols: cols.batCols ? blend(prev.batCols, cols.batCols) : prev.batCols,
        bowlCols: cols.bowlCols ? blend(prev.bowlCols, cols.bowlCols) : prev.bowlCols,
        sessionCols: cols.sessionCols ? blend(prev.sessionCols, cols.sessionCols) : prev.sessionCols,
        samples: (prev.samples || 0) + 1
    };
    brain.stats.layoutCalibrations = (brain.stats.layoutCalibrations || 0) + 1;
    saveOcrBrain(brain);
}

export function resolveWithLearnedBrain(rawName, extraKnownNames = []) {
    const clean = cleanNameSimple(rawName);
    if (!clean || clean.length < 3) return { name: clean, corrected: false };

    const brain = loadOcrBrain();
    const nk = normKey(clean);
    if (!nk) return { name: clean, corrected: false };

    if (brain.corrections[nk]) {
        return { name: brain.corrections[nk], corrected: brain.corrections[nk] !== clean, reason: 'explicit_rule' };
    }

    const knownEntries = [];
    const exactNormSet = new Set();
    const addCand = (nm) => {
        const c = cleanNameSimple(nm);
        if (!c || c.length < 3) return;
        const k = normKey(c);
        if (!k || exactNormSet.has(k)) return;
        exactNormSet.add(k);
        const parts = c.toLowerCase().split(/\s+/).filter(Boolean);
        knownEntries.push({
            name: c,
            norm: k,
            alias: aliasKey(c),
            firstInit: parts[0]?.[0] || '',
            surname: parts[parts.length - 1] || ''
        });
    };

    for (const p of Object.values(brain.players)) addCand(p?.name);
    for (const nm of (extraKnownNames || [])) addCand(nm);

    if (exactNormSet.has(nk)) return { name: clean, corrected: false };

    const rawParts = clean.toLowerCase().split(/\s+/).filter(Boolean);
    const rawFirstInit = rawParts[0]?.[0] || '';
    const rawSurname = rawParts[rawParts.length - 1] || '';

    let best = null;
    let bestScore = Infinity;

    for (const cand of knownEntries) {
        if (nk.length >= 6 && Math.abs(nk.length - cand.norm.length) <= 2) {
            const d = levenshtein(nk, cand.norm);
            if (d <= 2 && d < bestScore) {
                best = cand;
                bestScore = d;
            }
        }
        if (rawParts.length >= 2 && rawFirstInit && rawFirstInit === cand.firstInit && rawSurname.length >= 5 && cand.surname.length >= 5) {
            const sd = levenshtein(rawSurname, cand.surname);
            if (sd >= 1 && sd <= 2 && (sd + 0.2) < bestScore) {
                best = cand;
                bestScore = sd + 0.2;
            }
        }
    }

    if (best) {
        return { name: best.name, corrected: best.name !== clean, reason: 'learned_fuzzy_dict' };
    }
    return { name: clean, corrected: false };
}

export function applyLearnedCorrectionsToFrame(frame, extraKnownNames = []) {
    if (!frame || frame.unsupported) return { appliedCount: 0, fixes: [] };
    const fixes = [];

    const fixField = (obj, field, label) => {
        if (!obj || !obj[field]) return;
        const orig = obj[field];
        const res = resolveWithLearnedBrain(orig, extraKnownNames);
        if (res.corrected && res.name) {
            obj[field] = res.name;
            fixes.push(`Learned OCR fix (${label}): "${orig}" → "${res.name}"`);
        }
    };

    for (const b of (frame.batters || [])) {
        fixField(b, 'name', 'batter');
        const origBowler = b.dismissedBy;
        fixField(b, 'dismissedBy', 'dismissal bowler');
        if (origBowler && b.dismissedBy && origBowler !== b.dismissedBy && b.dismissalText && b.dismissalText.includes(origBowler)) {
            b.dismissalText = b.dismissalText.replace(origBowler, b.dismissedBy);
        }
    }
    for (const bw of (frame.bowlers || [])) {
        fixField(bw, 'name', 'bowler');
    }
    for (const f of (frame.fow || [])) {
        fixField(f, 'batsman', 'FOW');
    }

    if (fixes.length > 0) {
        const brain = loadOcrBrain();
        brain.stats.offlineFixesApplied = (brain.stats.offlineFixesApplied || 0) + fixes.length;
        saveOcrBrain(brain);
    }
    return { appliedCount: fixes.length, fixes };
}
