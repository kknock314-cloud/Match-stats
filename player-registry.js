/**
 * PitchStats Pro V99 — Permanent Numerical Main Player ID & Global Profile Sync Engine
 *
 * Core Guarantees:
 * 1. Strictly Numerical Permanent Player ID (`1001`, `1002`, `1003`, ... integer, digits-only, immutable).
 * 2. Always stored in Firestore `players` collection (doc ID = String(playerId)) + localStorage offline cache.
 * 3. Automatic Profile Detection:
 *    - Matches any player across OCR scans, manual entry, dismissals, and match cards by:
 *      (a) exact numeric `playerId`,
 *      (b) exact normalized name or profile aliases (e.g. "Sean Anthony Abbott" / "S A Abbott" / "Sean Abbott"),
 *      (c) canonical surname + first initial (`s_abbott`).
 *    - Auto-applies canonical Name, Faster/Spinner `bowlType`, Role, Batting/Bowling style from profile!
 * 4. Global Sync Everywhere:
 *    - Live resolution (`resolvePlayerEntry`) reflects any profile edit instantly across Preview, Stats, Cards & AI.
 *    - Saving a profile also batch-propagates updates (`name`, `bowlType`, `dismissedBy`, `dismissals`,
 *      and recalculated `pacers`/`spinners` wicket totals) to EVERY match doc in Firestore that references that `playerId`!
 */

const PLAYERS_CACHE_KEY = 'pitchstats_players_registry_v1';
const BASE_NUMERIC_ID = 1001;

export const PLAYER_ROLES = [
    'Batter',
    'Wicket-Keeper',
    'Fast Bowler',
    'Spin Bowler',
    'Fast All-Rounder',
    'Spin All-Rounder'
];

export function normalizeNameKey(raw) {
    return String(raw || '')
        .replace(/\(\s*(?:c\s*&\s*wk|c|wk|sub|imp)\s*\)/gi, '')
        .toLowerCase()
        .replace(/[^a-z]/g, '')
        .trim();
}

export function cleanDisplayName(raw) {
    return String(raw || '')
        .replace(/\(\s*(?:c\s*&\s*wk|c|wk|sub|imp)\s*\)/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function canonicalAliasKey(raw) {
    const clean = cleanDisplayName(raw).toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const parts = clean.split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0];
    return `${parts[0][0]}_${parts[parts.length - 1]}`;
}

export function isValidNumericPlayerId(id) {
    if (id === null || id === undefined || id === '') return false;
    const s = String(id).trim();
    return /^\d+$/.test(s) && Number(s) > 0;
}

export function inferBowlTypeFromRole(role, fallback = 'pace') {
    const low = String(role || '').toLowerCase();
    if (low.includes('spin')) return 'spin';
    if (low.includes('fast') || low.includes('pace')) return 'pace';
    return fallback === 'spin' ? 'spin' : 'pace';
}

export function createPlayerRegistry({
    containerEl,
    db,
    collection,
    doc,
    setDoc,
    updateDoc,
    onSnapshot,
    serverTimestamp,
    getIsAdmin,
    getAllMatches,
    showToast,
    onPlayersChanged
}) {
    let players = [];
    const byId = new Map();
    const byNormKey = new Map();
    const byAliasKey = new Map();
    let searchQuery = '';
    let roleFilter = 'All';

    // Load offline localStorage cache immediately
    try {
        const raw = localStorage.getItem(PLAYERS_CACHE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) players = arr;
        }
    } catch (e) {}

    function persistCache() {
        try {
            localStorage.setItem(PLAYERS_CACHE_KEY, JSON.stringify(players));
        } catch (e) {}
    }

    function rebuildIndexes() {
        byId.clear();
        byNormKey.clear();
        byAliasKey.clear();

        players.sort((a, b) => Number(a.playerId) - Number(b.playerId));

        for (const p of players) {
            const numId = Number(p.playerId);
            if (!Number.isFinite(numId) || numId <= 0) continue;
            p.playerId = numId;
            byId.set(numId, p);

            const mainNorm = normalizeNameKey(p.name);
            if (mainNorm) byNormKey.set(mainNorm, p);

            const mainAlias = canonicalAliasKey(p.name);
            if (mainAlias && mainAlias.includes('_') && !byAliasKey.has(mainAlias)) {
                byAliasKey.set(mainAlias, p);
            }

            const aliases = Array.isArray(p.aliases) ? p.aliases : [];
            for (const al of aliases) {
                const an = normalizeNameKey(al);
                if (an && !byNormKey.has(an)) byNormKey.set(an, p);
                const ak = canonicalAliasKey(al);
                if (ak && ak.includes('_') && !byAliasKey.has(ak)) byAliasKey.set(ak, p);
            }
        }
    }

    rebuildIndexes();

    function getNextNumericId() {
        let maxId = BASE_NUMERIC_ID - 1;
        for (const p of players) {
            const n = Number(p.playerId);
            if (Number.isFinite(n) && n > maxId) maxId = n;
        }
        return maxId + 1;
    }

    function getById(playerId) {
        if (!isValidNumericPlayerId(playerId)) return null;
        return byId.get(Number(playerId)) || null;
    }

    /**
     * Automatically detects an existing permanent Player Profile by numeric ID, exact normalized name,
     * stored alias, or canonical surname+initial key ("S A Abbott" -> "Sean Abbott").
     */
    function findPlayer(nameOrEntry) {
        if (!nameOrEntry) return null;
        if (typeof nameOrEntry === 'object') {
            if (isValidNumericPlayerId(nameOrEntry.playerId)) {
                const hit = byId.get(Number(nameOrEntry.playerId));
                if (hit) return hit;
            }
            return findPlayer(nameOrEntry.name || '');
        }

        const rawStr = String(nameOrEntry).trim();
        if (!rawStr) return null;

        if (isValidNumericPlayerId(rawStr)) {
            const hit = byId.get(Number(rawStr));
            if (hit) return hit;
        }

        const norm = normalizeNameKey(rawStr);
        if (norm && byNormKey.has(norm)) return byNormKey.get(norm);

        const ak = canonicalAliasKey(rawStr);
        if (ak && ak.includes('_') && byAliasKey.has(ak)) return byAliasKey.get(ak);

        // Unique surname fallback only when surname length >= 5 and unique across registry
        const parts = cleanDisplayName(rawStr).toLowerCase().split(/\s+/).filter(Boolean);
        if (parts.length === 1 && parts[0].length >= 5) {
            const surname = parts[0];
            const matches = players.filter(p => {
                const pp = cleanDisplayName(p.name).toLowerCase().split(/\s+/).filter(Boolean);
                return pp[pp.length - 1] === surname;
            });
            if (matches.length === 1) return matches[0];
        }

        return null;
    }

    /**
     * Resolves a match batter/bowler entry against the live Player Registry so profile edits
     * immediately reflect everywhere (name, bowlType, role, batStyle, playerId).
     */
    function resolvePlayerEntry(entry) {
        if (!entry) return entry;
        const prof = findPlayer(entry);
        if (!prof) return entry;
        return {
            ...entry,
            playerId: prof.playerId,
            name: prof.name || entry.name,
            bowlType: prof.bowlType === 'spin' ? 'spin' : (prof.bowlType === 'pace' ? 'pace' : (entry.bowlType || 'pace')),
            profileRole: prof.role || '',
            profileBatStyle: prof.batStyle || '',
            profileBowlStyle: prof.bowlStyle || ''
        };
    }

    async function writeProfileDoc(profile) {
        const numId = Number(profile.playerId);
        const docPayload = {
            playerId: numId,
            name: cleanDisplayName(profile.name),
            aliases: Array.isArray(profile.aliases)
                ? [...new Set(profile.aliases.map(cleanDisplayName).filter(a => a && normalizeNameKey(a) !== normalizeNameKey(profile.name)))]
                : [],
            role: profile.role || 'Batter',
            bowlType: profile.bowlType === 'spin' ? 'spin' : 'pace',
            batStyle: profile.batStyle || '',
            bowlStyle: profile.bowlStyle || '',
            team: String(profile.team || '').trim(),
            country: String(profile.country || '').trim(),
            bio: String(profile.bio || '').trim(),
            updatedAtMs: Date.now()
        };
        if (!profile.createdAtMs) docPayload.createdAtMs = Date.now();
        else docPayload.createdAtMs = profile.createdAtMs;

        // Update local memory + cache immediately
        const existingIdx = players.findIndex(p => Number(p.playerId) === numId);
        if (existingIdx >= 0) players[existingIdx] = docPayload;
        else players.push(docPayload);
        rebuildIndexes();
        persistCache();

        if (db && doc && setDoc) {
            await setDoc(doc(db, 'players', String(numId)), {
                ...docPayload,
                updatedAt: serverTimestamp ? serverTimestamp() : new Date()
            }, { merge: true });
        }
        return docPayload;
    }

    /**
     * Ensures a player has a permanent numerical Player ID in Firestore `players` collection.
     * If already present (by ID/name/alias), updates missing team/alias cleanly and returns it.
     * If new, allocates the next permanent numeric ID (e.g. 1001, 1002...) and saves it permanently!
     */
    async function ensurePlayerProfile(entry, extraMeta = {}) {
        const cleanName = cleanDisplayName(entry?.name || '');
        if (!cleanName || cleanName === 'Batter' || cleanName === 'Bowler') return null;

        const existing = findPlayer(entry);
        if (existing) {
            const incomingKey = normalizeNameKey(cleanName);
            const existingKey = normalizeNameKey(existing.name);
            let dirty = false;
            const nextAliases = Array.isArray(existing.aliases) ? [...existing.aliases] : [];
            if (incomingKey && incomingKey !== existingKey && !nextAliases.some(a => normalizeNameKey(a) === incomingKey)) {
                nextAliases.push(cleanName);
                dirty = true;
            }
            const nextTeam = (!existing.team && extraMeta.team) ? String(extraMeta.team).trim() : existing.team;
            if (nextTeam !== existing.team) dirty = true;

            if (dirty && getIsAdmin?.()) {
                return writeProfileDoc({ ...existing, aliases: nextAliases, team: nextTeam });
            }
            return existing;
        }

        // Create new permanent numeric Player ID in DB!
        const newId = getNextNumericId();
        const isBowler = extraMeta.kind === 'bowl' || entry?.o !== undefined;
        const bType = entry?.bowlType === 'spin' ? 'spin' : 'pace';
        const defaultRole = isBowler
            ? (bType === 'spin' ? 'Spin Bowler' : 'Fast Bowler')
            : 'Batter';

        return writeProfileDoc({
            playerId: newId,
            name: cleanName,
            aliases: [],
            role: extraMeta.role || defaultRole,
            bowlType: bType,
            batStyle: '',
            bowlStyle: '',
            team: String(extraMeta.team || '').trim(),
            country: '',
            bio: ''
        });
    }

    /**
     * Global Sync: Propagates a player's edited profile (Name, Faster/Spinner bowlType, Role, Aliases)
     * across EVERY match in Firestore that references their permanent `playerId` or previous names/aliases!
     */
    async function propagateProfileToAllMatches(profile, previousNames = []) {
        const matches = getAllMatches?.() || [];
        if (!matches.length || !db || !doc || !updateDoc) return 0;

        const targetId = Number(profile.playerId);
        const matchNameKeys = new Set([
            normalizeNameKey(profile.name),
            ...previousNames.map(normalizeNameKey),
            ...(profile.aliases || []).map(normalizeNameKey)
        ].filter(Boolean));
        const matchAliasKeys = new Set([
            canonicalAliasKey(profile.name),
            ...previousNames.map(canonicalAliasKey),
            ...(profile.aliases || []).map(canonicalAliasKey)
        ].filter(k => k && k.includes('_')));

        const isSamePlayer = (pObj) => {
            if (!pObj) return false;
            if (isValidNumericPlayerId(pObj.playerId) && Number(pObj.playerId) === targetId) return true;
            const nk = normalizeNameKey(pObj.name);
            if (nk && matchNameKeys.has(nk)) return true;
            const ak = canonicalAliasKey(pObj.name);
            if (ak && ak.includes('_') && matchAliasKeys.has(ak)) return true;
            return false;
        };

        const isSameNameStr = (str) => {
            const nk = normalizeNameKey(str);
            if (nk && matchNameKeys.has(nk)) return true;
            const ak = canonicalAliasKey(str);
            return !!(ak && ak.includes('_') && matchAliasKeys.has(ak));
        };

        let updatedMatchesCount = 0;

        for (const m of matches) {
            let matchDirty = false;
            const nextInn1 = m.inn1 ? { ...m.inn1 } : null;
            const nextInn2 = m.inn2 ? { ...m.inn2 } : null;

            const syncInn = (inn) => {
                if (!inn) return false;
                let dirty = false;

                if (Array.isArray(inn.batters)) {
                    const nextBats = inn.batters.map(b => {
                        let bNext = b;
                        if (isSamePlayer(b)) {
                            if (Number(b.playerId) !== targetId || b.name !== profile.name) {
                                bNext = { ...bNext, playerId: targetId, name: profile.name };
                                dirty = true;
                            }
                        }
                        if (bNext.dismissedBy && isSameNameStr(bNext.dismissedBy) && bNext.dismissedBy !== profile.name) {
                            bNext = { ...bNext, dismissedBy: profile.name };
                            dirty = true;
                        }
                        return bNext;
                    });
                    if (dirty) inn.batters = nextBats;
                }

                if (Array.isArray(inn.bowlers)) {
                    let bowlDirty = false;
                    const nextBowls = inn.bowlers.map(bw => {
                        let bwNext = bw;
                        if (isSamePlayer(bw)) {
                            const nextBt = profile.bowlType === 'spin' ? 'spin' : 'pace';
                            if (Number(bw.playerId) !== targetId || bw.name !== profile.name || bw.bowlType !== nextBt) {
                                bwNext = { ...bwNext, playerId: targetId, name: profile.name, bowlType: nextBt };
                                bowlDirty = true;
                            }
                        }
                        if (Array.isArray(bwNext.dismissals) && bwNext.dismissals.some(isSameNameStr)) {
                            const updatedD = bwNext.dismissals.map(d => (isSameNameStr(d) ? profile.name : d));
                            if (JSON.stringify(updatedD) !== JSON.stringify(bwNext.dismissals)) {
                                bwNext = { ...bwNext, dismissals: updatedD };
                                bowlDirty = true;
                            }
                        }
                        return bwNext;
                    });
                    if (bowlDirty) {
                        inn.bowlers = nextBowls;
                        // Recompute Pace / Spin wickets on the match doc immediately!
                        inn.pacers = nextBowls.reduce((s, x) => s + ((x.bowlType !== 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        inn.spinners = nextBowls.reduce((s, x) => s + ((x.bowlType === 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        dirty = true;
                    }
                }

                if (Array.isArray(inn.fallOfWickets)) {
                    let fowDirty = false;
                    const nextFow = inn.fallOfWickets.map(f => {
                        if (f?.batsman && isSameNameStr(f.batsman) && f.batsman !== profile.name) {
                            fowDirty = true;
                            return { ...f, batsman: profile.name, playerId: targetId };
                        }
                        return f;
                    });
                    if (fowDirty) {
                        inn.fallOfWickets = nextFow;
                        dirty = true;
                    }
                }

                return dirty;
            };

            if (syncInn(nextInn1)) matchDirty = true;
            if (syncInn(nextInn2)) matchDirty = true;

            if (matchDirty) {
                await updateDoc(doc(db, 'matches', m.id), {
                    ...(nextInn1 ? { inn1: nextInn1 } : {}),
                    ...(nextInn2 ? { inn2: nextInn2 } : {})
                });
                updatedMatchesCount++;
            }
        }

        return updatedMatchesCount;
    }

    /**
     * Scans ALL existing matches in Firestore, creates permanent numeric Player IDs for every
     * unlinked player in `players` collection, and links `playerId` back onto every match!
     */
    async function syncAllMatchesWithPermanentIds() {
        if (!getIsAdmin?.()) {
            showToast?.('Admin login required to sync Player IDs');
            return;
        }
        const matches = getAllMatches?.() || [];
        let createdCount = 0;
        let linkedMatches = 0;

        for (const m of matches) {
            let dirty = false;
            const nextInn1 = m.inn1 ? { ...m.inn1 } : null;
            const nextInn2 = m.inn2 ? { ...m.inn2 } : null;

            const processInn = async (inn, batTeam, bowlTeam) => {
                if (!inn) return false;
                let innDirty = false;
                if (Array.isArray(inn.batters)) {
                    const outBats = [];
                    for (const b of inn.batters) {
                        const hadProf = !!findPlayer(b);
                        const prof = await ensurePlayerProfile(b, { kind: 'bat', team: batTeam });
                        if (prof && !hadProf) createdCount++;
                        if (prof && (Number(b.playerId) !== prof.playerId || b.name !== prof.name)) {
                            outBats.push({ ...b, playerId: prof.playerId, name: prof.name });
                            innDirty = true;
                        } else {
                            outBats.push(b);
                        }
                    }
                    if (innDirty) inn.batters = outBats;
                }
                if (Array.isArray(inn.bowlers)) {
                    let bDirty = false;
                    const outBowls = [];
                    for (const bw of inn.bowlers) {
                        const hadProf = !!findPlayer(bw);
                        const prof = await ensurePlayerProfile(bw, { kind: 'bowl', team: bowlTeam });
                        if (prof && !hadProf) createdCount++;
                        if (prof && (Number(bw.playerId) !== prof.playerId || bw.name !== prof.name || bw.bowlType !== prof.bowlType)) {
                            outBowls.push({ ...bw, playerId: prof.playerId, name: prof.name, bowlType: prof.bowlType });
                            bDirty = true;
                        } else {
                            outBowls.push(bw);
                        }
                    }
                    if (bDirty) {
                        inn.bowlers = outBowls;
                        inn.pacers = outBowls.reduce((s, x) => s + ((x.bowlType !== 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        inn.spinners = outBowls.reduce((s, x) => s + ((x.bowlType === 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        innDirty = true;
                    }
                }
                return innDirty;
            };

            if (await processInn(nextInn1, m.team1, m.team2)) dirty = true;
            if (await processInn(nextInn2, m.team2, m.team1)) dirty = true;

            if (dirty && db && doc && updateDoc) {
                await updateDoc(doc(db, 'matches', m.id), {
                    ...(nextInn1 ? { inn1: nextInn1 } : {}),
                    ...(nextInn2 ? { inn2: nextInn2 } : {})
                });
                linkedMatches++;
            }
        }

        render();
        onPlayersChanged?.(players);
        showToast?.(`Synced! ${createdCount} new IDs created • ${linkedMatches} matches linked`);
    }

    function computeCareerStatsMap() {
        const stats = new Map();
        const matches = getAllMatches?.() || [];

        const getSlot = (pid) => {
            if (!stats.has(pid)) stats.set(pid, { matches: new Set(), batInns: 0, runs: 0, balls: 0, outs: 0, hs: 0, bowlInns: 0, wkts: 0, bowlRuns: 0, bowlBalls: 0 });
            return stats.get(pid);
        };

        for (const m of matches) {
            for (const inn of [m.inn1, m.inn2]) {
                if (!inn) continue;
                for (const b of (inn.batters || [])) {
                    const prof = findPlayer(b);
                    if (!prof) continue;
                    const s = getSlot(prof.playerId);
                    s.matches.add(m.id);
                    s.batInns++;
                    const r = Number(b.r) || 0;
                    s.runs += r;
                    s.balls += Number(b.b) || 0;
                    if (r > s.hs) s.hs = r;
                    if (b.status !== 'not_out' && b.status !== 'retired_hurt') s.outs++;
                }
                for (const bw of (inn.bowlers || [])) {
                    const prof = findPlayer(bw);
                    if (!prof) continue;
                    const s = getSlot(prof.playerId);
                    s.matches.add(m.id);
                    s.bowlInns++;
                    s.wkts += Number(bw.w) || 0;
                    s.bowlRuns += Number(bw.r) || 0;
                    const ov = Number(bw.o) || 0;
                    const w = Math.floor(ov);
                    s.bowlBalls += w * 6 + Math.round((ov - w) * 10);
                }
            }
        }
        return stats;
    }

    // =========================================================================
    // PROFILE MODAL EDITOR (PERMANENT LOCKED NUMERIC ID + GLOBAL SYNC)
    // =========================================================================
    function ensureProfileModalExists() {
        let modal = document.getElementById('playerProfileModal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'playerProfileModal';
        modal.className = 'modal-overlay';
        modal.style.zIndex = '10002';
        modal.innerHTML = `
            <div class="modal-card" style="max-width:440px;">
                <div class="modal-top">
                    <h3 id="ppModalTitle">Player Profile</h3>
                    <button type="button" class="modal-close" id="closePpModalBtn">&times;</button>
                </div>
                <form id="ppProfileForm">
                    <div class="row-2" style="margin-top:0;">
                        <div class="form-group">
                            <label>🔒 Permanent Player ID (Numeric)</label>
                            <input type="text" id="ppPlayerId" readonly style="font-weight:800;color:#facc15;background:rgba(250,204,21,0.08);border-color:rgba(250,204,21,0.35);cursor:not-allowed;">
                        </div>
                        <div class="form-group">
                            <label>⚾ Bowler Type (Auto-Detect)</label>
                            <select id="ppBowlType">
                                <option value="pace">Faster (Pace)</option>
                                <option value="spin">Spinner (Spin)</option>
                            </select>
                        </div>
                    </div>
                    <div class="form-group full-width" style="margin-top:10px;">
                        <label>Full Canonical Name</label>
                        <input type="text" id="ppName" required placeholder="e.g. Sean Abbott">
                    </div>
                    <div class="form-group full-width" style="margin-top:10px;">
                        <label>Aliases / Scorecard Short Names (comma separated)</label>
                        <input type="text" id="ppAliases" placeholder="e.g. Sean Anthony Abbott, S A Abbott">
                    </div>
                    <div class="row-2">
                        <div class="form-group">
                            <label>Role</label>
                            <select id="ppRole">
                                ${PLAYER_ROLES.map(r => `<option value="${r}">${r}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>Batting Style</label>
                            <select id="ppBatStyle">
                                <option value="">Not Set</option>
                                <option value="RHB">Right-Hand Bat (RHB)</option>
                                <option value="LHB">Left-Hand Bat (LHB)</option>
                            </select>
                        </div>
                    </div>
                    <div class="row-2">
                        <div class="form-group">
                            <label>Team</label>
                            <input type="text" id="ppTeam" placeholder="e.g. Sydney Sixers">
                        </div>
                        <div class="form-group">
                            <label>Country</label>
                            <input type="text" id="ppCountry" placeholder="e.g. Australia">
                        </div>
                    </div>
                    <div class="form-group full-width" style="margin-top:10px;">
                        <label>Bowling Style</label>
                        <input type="text" id="ppBowlStyle" placeholder="e.g. Right-arm fast-medium / Legbreak">
                    </div>
                    <div class="form-group full-width" style="margin-top:10px;">
                        <label>Bio / Notes</label>
                        <textarea id="ppBio" rows="2" placeholder="Death specialist, powerplay hitter, matchups..." style="width:100%;background:var(--input-bg);border:1px solid rgba(255,255,255,0.09);color:#f8fafc;padding:9px 11px;border-radius:10px;font-size:12.5px;resize:vertical;"></textarea>
                    </div>
                    <button type="submit" class="btn-primary submit-btn" id="ppSaveBtn">💾 Save Profile & Sync Everywhere</button>
                </form>
            </div>
        `;
        document.body.appendChild(modal);

        modal.querySelector('#closePpModalBtn').addEventListener('click', () => { modal.style.display = 'none'; });
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });

        // Auto-sync Bowl Type when Role switches between Spin and Fast
        modal.querySelector('#ppRole').addEventListener('change', (e) => {
            const val = e.target.value;
            if (val.toLowerCase().includes('spin')) modal.querySelector('#ppBowlType').value = 'spin';
            else if (val.toLowerCase().includes('fast')) modal.querySelector('#ppBowlType').value = 'pace';
        });

        modal.querySelector('#ppProfileForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!getIsAdmin?.()) {
                showToast?.('Admin login required to save profile');
                return;
            }
            const btn = modal.querySelector('#ppSaveBtn');
            btn.disabled = true;
            btn.textContent = 'Saving & Syncing all matches...';

            try {
                const pid = Number(modal.querySelector('#ppPlayerId').value);
                const prevProf = byId.get(pid);
                const prevNames = prevProf ? [prevProf.name, ...(prevProf.aliases || [])] : [];

                const aliasesRaw = modal.querySelector('#ppAliases').value;
                const aliases = aliasesRaw.split(',').map(cleanDisplayName).filter(Boolean);

                const saved = await writeProfileDoc({
                    playerId: pid,
                    name: modal.querySelector('#ppName').value,
                    aliases,
                    role: modal.querySelector('#ppRole').value,
                    bowlType: modal.querySelector('#ppBowlType').value,
                    batStyle: modal.querySelector('#ppBatStyle').value,
                    bowlStyle: modal.querySelector('#ppBowlStyle').value,
                    team: modal.querySelector('#ppTeam').value,
                    country: modal.querySelector('#ppCountry').value,
                    bio: modal.querySelector('#ppBio').value,
                    createdAtMs: prevProf?.createdAtMs || Date.now()
                });

                const syncedMatches = await propagateProfileToAllMatches(saved, prevNames);
                modal.style.display = 'none';
                render();
                onPlayersChanged?.(players);
                showToast?.(`ID ${saved.playerId} saved • Synced across ${syncedMatches} match(es)`);
            } catch (err) {
                showToast?.('Profile save failed: ' + (err?.message || err));
            } finally {
                btn.disabled = false;
                btn.textContent = '💾 Save Profile & Sync Everywhere';
            }
        });

        return modal;
    }

    function openProfileModal(playerOrId = null) {
        const modal = ensureProfileModalExists();
        const isAdminUser = !!getIsAdmin?.();
        const existing = playerOrId ? findPlayer(playerOrId) : null;
        const pid = existing ? existing.playerId : getNextNumericId();

        modal.querySelector('#ppModalTitle').textContent = existing
            ? `Player Profile • ID ${pid}`
            : `Create Player Profile • ID ${pid}`;
        modal.querySelector('#ppPlayerId').value = String(pid);
        modal.querySelector('#ppName').value = existing?.name || (typeof playerOrId === 'string' && !isValidNumericPlayerId(playerOrId) ? playerOrId : '');
        modal.querySelector('#ppAliases').value = (existing?.aliases || []).join(', ');
        modal.querySelector('#ppRole').value = existing?.role || 'Batter';
        modal.querySelector('#ppBowlType').value = existing?.bowlType === 'spin' ? 'spin' : 'pace';
        modal.querySelector('#ppBatStyle').value = existing?.batStyle || '';
        modal.querySelector('#ppBowlStyle').value = existing?.bowlStyle || '';
        modal.querySelector('#ppTeam').value = existing?.team || '';
        modal.querySelector('#ppCountry').value = existing?.country || '';
        modal.querySelector('#ppBio').value = existing?.bio || '';

        modal.querySelectorAll('input:not(#ppPlayerId), select, textarea').forEach(el => { el.disabled = !isAdminUser; });
        modal.querySelector('#ppSaveBtn').style.display = isAdminUser ? 'block' : 'none';
        modal.style.display = 'flex';
    }

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function render() {
        if (!containerEl) return;
        const isAdminUser = !!getIsAdmin?.();
        const statsMap = computeCareerStatsMap();

        const q = searchQuery.trim().toLowerCase();
        const filtered = players.filter(p => {
            if (roleFilter !== 'All' && p.role !== roleFilter) return false;
            if (!q) return true;
            const hay = `${p.playerId} ${p.name} ${(p.aliases || []).join(' ')} ${p.team} ${p.role} ${p.country} ${p.bio}`.toLowerCase();
            return hay.includes(q);
        });

        const activeElId = document.activeElement?.id || null;
        const selPos = document.activeElement?.selectionStart ?? null;

        const listHtml = filtered.length > 0
            ? filtered.slice(0, 80).map(p => {
                const st = statsMap.get(p.playerId);
                const mCnt = st ? st.matches.size : 0;
                const sr = (st && st.balls > 0) ? ((st.runs / st.balls) * 100).toFixed(1) : '-';
                const econ = (st && st.bowlBalls > 0) ? (st.bowlRuns / (st.bowlBalls / 6)).toFixed(2) : '-';
                const typeBadge = p.bowlType === 'spin'
                    ? `<span class="crex-role-tag is-spin">Spinner</span>`
                    : `<span class="crex-role-tag is-fast">Faster</span>`;
                return `
                    <div class="pr-saved-item" data-open-pid="${p.playerId}" style="cursor:pointer;">
                        <div class="pr-saved-top">
                            <span>
                                <span style="display:inline-block;background:rgba(250,204,21,0.16);color:#fde047;border:1px solid rgba(250,204,21,0.4);border-radius:6px;padding:1px 6px;font-size:10px;font-weight:900;margin-right:5px;">ID ${p.playerId}</span>
                                <strong>${esc(p.name)}</strong>
                                ${typeBadge}
                            </span>
                            <span style="font-size:10px;color:#94a3b8;font-weight:700;">${esc(p.role || 'Batter')}${p.batStyle ? ` • ${esc(p.batStyle)}` : ''}</span>
                        </div>
                        <div style="font-size:10.5px;color:#cbd5e1;margin-top:4px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
                            <span>${p.team ? `🏏 ${esc(p.team)}` : 'Team: -'}${p.country ? ` • ${esc(p.country)}` : ''}</span>
                            <span style="color:#fde047;font-weight:700;">${mCnt}M • ${st?.runs || 0}R (SR ${sr}) • ${st?.wkts || 0}W (Eco ${econ})</span>
                        </div>
                        ${p.aliases?.length ? `<div style="font-size:9.5px;color:#94a3b8;margin-top:2px;">Aliases: ${esc(p.aliases.join(', '))}</div>` : ''}
                        ${p.bio ? `<div style="font-size:10px;color:#94a3b8;margin-top:2px;font-style:italic;">${esc(p.bio)}</div>` : ''}
                    </div>
                `;
            }).join('')
            : `<div class="pr-empty">${players.length === 0 ? 'Abhi koi Player Profile nahi hai. "🔄 Sync All Match IDs" dabaiye ya scorecard save karein — sabhi players ka permanent numeric ID automatically ban jayega!' : 'Is search se koi player match nahi hua.'}</div>`;

        containerEl.innerHTML = `
            <div class="pr-card">
                <div class="pr-header-row">
                    <div>
                        <div class="pr-kicker">PERMANENT NUMERIC PLAYER DATABASE</div>
                        <div class="pr-title">👥 Master Player ID & Bio Profiles</div>
                    </div>
                    <span class="pr-badge">${players.length} PLAYERS</span>
                </div>

                <div class="pr-form-grid-2">
                    <div class="pr-field">
                        <label>Search ID / Name / Team</label>
                        <input type="text" id="plRegSearch" placeholder="e.g. 1001 or Abbott..." value="${esc(searchQuery)}">
                    </div>
                    <div class="pr-field">
                        <label>Filter Role</label>
                        <select id="plRegRole">
                            <option value="All" ${roleFilter === 'All' ? 'selected' : ''}>All Roles</option>
                            ${PLAYER_ROLES.map(r => `<option value="${r}" ${roleFilter === r ? 'selected' : ''}>${r}</option>`).join('')}
                        </select>
                    </div>
                </div>

                ${isAdminUser ? `
                    <div class="pr-actions-row" style="margin-top:9px;">
                        <button type="button" class="pr-btn-primary" id="plSyncAllBtn">🔄 Sync All Match IDs</button>
                        <button type="button" class="pr-btn-secondary" id="plNewPlayerBtn">+ New Profile</button>
                    </div>
                ` : ''}

                <div class="pr-saved-list" style="margin-top:10px;max-height:420px;overflow-y:auto;">
                    ${listHtml}
                </div>
            </div>
        `;

        const sInp = containerEl.querySelector('#plRegSearch');
        const rSel = containerEl.querySelector('#plRegRole');
        if (sInp) sInp.addEventListener('input', (e) => { searchQuery = e.target.value; render(); });
        if (rSel) rSel.addEventListener('change', (e) => { roleFilter = e.target.value; render(); });

        const syncBtn = containerEl.querySelector('#plSyncAllBtn');
        if (syncBtn) syncBtn.addEventListener('click', syncAllMatchesWithPermanentIds);

        const newBtn = containerEl.querySelector('#plNewPlayerBtn');
        if (newBtn) newBtn.addEventListener('click', () => openProfileModal(null));

        containerEl.querySelectorAll('[data-open-pid]').forEach(card => {
            card.addEventListener('click', () => {
                openProfileModal(Number(card.getAttribute('data-open-pid')));
            });
        });

        if (activeElId === 'plRegSearch') {
            const el = document.getElementById('plRegSearch');
            if (el) {
                el.focus();
                try { if (selPos !== null) el.setSelectionRange(selPos, selPos); } catch (e) {}
            }
        }
    }

    // Subscribe to Firestore `players` collection permanently!
    let unsub = null;
    if (db && collection && onSnapshot) {
        try {
            unsub = onSnapshot(collection(db, 'players'), (snap) => {
                const cloud = [];
                snap.forEach(d => {
                    const data = d.data();
                    const numId = isValidNumericPlayerId(data.playerId) ? Number(data.playerId) : (isValidNumericPlayerId(d.id) ? Number(d.id) : null);
                    if (numId) cloud.push({ ...data, playerId: numId });
                });
                if (cloud.length > 0 || players.length === 0) {
                    players = cloud;
                    rebuildIndexes();
                    persistCache();
                    render();
                    onPlayersChanged?.(players);
                }
            }, () => {
                render();
            });
        } catch (e) {
            render();
        }
    } else {
        render();
    }

    return {
        getAllPlayers: () => players,
        getById,
        findPlayer,
        resolvePlayerEntry,
        ensurePlayerProfile,
        propagateProfileToAllMatches,
        syncAllMatchesWithPermanentIds,
        openProfileModal,
        refresh: render,
        destroy: () => { if (typeof unsub === 'function') unsub(); }
    };
}
