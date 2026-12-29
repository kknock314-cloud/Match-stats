/**
 * PitchStats Pro V108 — Teacher-Student Local Self-Learning OCR Engine (`ocr-learner.js`)
 *
 * - "Teacher" = Gemini Vision AI scans + User manual edits on Save + Offline header calibrations.
 * - "Student" = Offline Tesseract OCR (`ocr-layout.js` + `ocr-engine.js`).
 * - Stores compact, capped knowledge purely in local device storage (`localStorage`):
 *     1) Player Dictionary (canonical spellings + team affinities + aliases)
 *     2) Explicit OCR Typo -> Correct Name rules (e.g. "Ben Dwarshuls" -> "Ben Dwarshuis")
 *     3) Learned Team Code <-> Full Name mappings for any league
 *     4) Device-specific Column Geometry Priors (batCols, bowlCols, sessionCols)
 */

export const OCR_BRAIN_STORAGE_KEY = 'pitchstats_ocr_brain_v1';
const MAX_PLAYERS = 600;
const MAX_CORRECTIONS = 300;
const MAX_TEAMS = 120;

let memoryBrain = null;

function defaultBrain() {
    return {
        version: 1,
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

export function loadOcrBrain() {
    if (memoryBrain) return memoryBrain;
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(OCR_BRAIN_STORAGE_KEY) : null;
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                memoryBrain = {
                    ...defaultBrain(),
                    ...parsed,
                    players: parsed.players && typeof parsed.players === 'object' ? parsed.players : {},
                    corrections: parsed.corrections && typeof parsed.corrections === 'object' ? parsed.corrections : {},
                    teamAliases: parsed.teamAliases && typeof parsed.teamAliases === 'object' ? parsed.teamAliases : {},
                    layoutPriors: parsed.layoutPriors && typeof parsed.layoutPriors === 'object' ? parsed.layoutPriors : {},
                    stats: { ...defaultBrain().stats, ...(parsed.stats || {}) }
                };
                return memoryBrain;
            }
        }
    } catch (e) {}
    memoryBrain = defaultBrain();
    return memoryBrain;
}

export function saveOcrBrain(brain = memoryBrain) {
    if (!brain) return;
    // Prune oldest entries if over caps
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
    memoryBrain = brain;
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(OCR_BRAIN_STORAGE_KEY, JSON.stringify(brain));
        }
    } catch (e) {}
}

export function resetOcrBrain() {
    memoryBrain = defaultBrain();
    try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(OCR_BRAIN_STORAGE_KEY);
    } catch (e) {}
    return memoryBrain;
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
        offlineFixesApplied: b.stats.offlineFixesApplied || 0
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
    // Store shorter code -> longer full name
    const [code, full] = a.length <= b.length ? [a, b] : [b, a];
    if (code.length < 2 || code.length > 8 || full.length <= code.length) return false;
    if (brain.teamAliases[code] === full) return false;
    brain.teamAliases[code] = full;
    return true;
}

/**
 * TEACHER 1: Learn automatically from every successful Gemini Vision AI scan!
 */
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

    // Learn team code <-> full team name mappings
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

/**
 * TEACHER 2: Learn from user manual corrections & verified saved scorecards!
 * Compares originally scanned names against final saved names to capture exact typo -> fix rules.
 */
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

        // Positional diff: if user edited a scanned player's spelling in-place, remember the correction!
        const minLen = Math.min(origArr.length, finalArr.length);
        for (let i = 0; i < minLen; i++) {
            const origName = cleanNameSimple(origArr[i]?.name || '');
            const finalName = cleanNameSimple(finalArr[i]?.name || '');
            if (!origName || !finalName) continue;
            const ok = normKey(origName);
            const fk = normKey(finalName);
            if (!ok || !fk || ok === fk) continue;

            // Only learn typo rule if names are plausibly the same player (not a completely replaced row)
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

/**
 * TEACHER 3: Learn device-specific calibrated column geometry from successful offline header detections.
 */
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

/**
 * STUDENT: Resolve a raw offline-OCR player name using learned corrections + learned dictionary + Player Registry.
 * Never alters already-valid known names; snaps OCR typos (edit distance <= 2) to the exact learned spelling.
 */
export function resolveWithLearnedBrain(rawName, extraKnownNames = []) {
    const clean = cleanNameSimple(rawName);
    if (!clean || clean.length < 3) return { name: clean, corrected: false };

    const brain = loadOcrBrain();
    const nk = normKey(clean);
    if (!nk) return { name: clean, corrected: false };

    // 1. Direct explicit typo -> fix rule learned from user edits
    if (brain.corrections[nk]) {
        return { name: brain.corrections[nk], corrected: brain.corrections[nk] !== clean, reason: 'explicit_rule' };
    }

    // Build combined candidate list (learned players + master Player Registry)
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

    // If raw OCR name already exactly matches a known player, keep it untouched!
    if (exactNormSet.has(nk)) return { name: clean, corrected: false };

    // 2. Fuzzy Levenshtein snap for OCR character typos (e.g. "Ben Dwarshuls" -> "Ben Dwarshuis", "Labuschagnc" -> "Labuschagne")
    const rawParts = clean.toLowerCase().split(/\s+/).filter(Boolean);
    const rawFirstInit = rawParts[0]?.[0] || '';
    const rawSurname = rawParts[rawParts.length - 1] || '';

    let best = null;
    let bestScore = Infinity;

    for (const cand of knownEntries) {
        // Full-string edit distance <= 2 for names >= 6 chars
        if (nk.length >= 6 && Math.abs(nk.length - cand.norm.length) <= 2) {
            const d = levenshtein(nk, cand.norm);
            if (d <= 2 && d < bestScore) {
                best = cand;
                bestScore = d;
            }
        }
        // Or same first initial + surname edit distance <= 2 (for surnames >= 5 chars)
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

/**
 * STUDENT: Applies learned dictionary & typo fixes across an offline OCR frame (batters, bowlers, FOW, dismissals).
 */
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
