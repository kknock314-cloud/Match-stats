/**
 * PitchStats Pro V103 — Permanent Numerical Player ID, Optional Batting Order/Team/Country Completion Filter & Dynamic Bowling Options
 *
 * Upgrades in V101:
 * 1. Smart Profile Setup Filter & "Incomplete Top" Sorting:
 *    - 1-tap filter bar in `👥 Players` tab:
 *      `All`, `⬆ Incomplete Top` (moves un-set / incomplete profiles to the very top),
 *      `⚠ Incomplete (N)` (shows only profiles missing core fields), and `✓ Complete (M)`.
 *    - Shows clear amber `⚠ Missing: ...` tag on incomplete cards so you know immediately what needs to be set.
 * 2. Strict Dynamic Bowling Style Dropdown (Zero Unnecessary Options):
 *    - `Faster (Pace)` selected -> shows ONLY Pace arm & style options (Right/Left-Arm Fast, Fast-Medium, Medium) — ZERO spin options!
 *    - `Spinner (Spin)` selected -> shows ONLY Spin arm & style options (Offbreak, Legbreak, Orthodox, Wrist Spin, Slow Left-Arm) — ZERO pace options!
 *    - `Bowler` / `All-Rounder` role -> Bowling Type shows ONLY `Faster (Pace)` & `Spinner (Spin)` (no unnecessary `None` option).
 *    - `Batsman` / `Wicketkeeper Batter` role -> Bowling Type defaults to `None (Does Not Bowl)` with optional Part-Time Pace/Spin.
 * 3. Preserves all V100 guarantees:
 *    - Clean roles (`Batsman`, `Wicketkeeper Batter`, `All-Rounder`, `Bowler`), duplicate numeric ID cleanup, global Firestore sync.
 */

const PLAYERS_CACHE_KEY = 'pitchstats_players_registry_v2';
const LEGACY_CACHE_KEY = 'pitchstats_players_registry_v1';
const BASE_NUMERIC_ID = 1001;
export const VERIFIED_BADGE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#1d9bf0" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34z"/><path fill="#ffffff" d="M10.54 16.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/></svg>';

export const PLAYER_ROLES = [
    'Batsman',
    'Wicketkeeper Batter',
    'All-Rounder',
    'Bowler'
];

export const BATTING_POSITIONS = [
    'Opener',
    'Top Order',
    'Middle Order',
    'Finisher',
    'Lower Order'
];

export const PACE_BOWLING_STYLES = [
    'Right-Arm Fast',
    'Right-Arm Fast-Medium',
    'Right-Arm Medium',
    'Left-Arm Fast',
    'Left-Arm Fast-Medium',
    'Left-Arm Medium'
];

export const SPIN_BOWLING_STYLES = [
    'Right-Arm Offbreak',
    'Right-Arm Legbreak',
    'Left-Arm Orthodox',
    'Left-Arm Wrist Spin',
    'Slow Left-Arm'
];

export const BOWLING_STYLES = [
    ...PACE_BOWLING_STYLES,
    ...SPIN_BOWLING_STYLES
];

export const BOWLING_PHASES = [
    'Powerplay',
    'Middle Overs',
    'Death Overs',
    'Powerplay + Death',
    'All-Phase'
];

export function getBowlingStylesForType(bowlType) {
    if (bowlType === 'pace') return PACE_BOWLING_STYLES;
    if (bowlType === 'spin') return SPIN_BOWLING_STYLES;
    return [];
}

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

export function inferBowlTypeFromStyle(styleStr) {
    const low = String(styleStr || '').toLowerCase();
    if (!low) return null;
    if (/(spin|offbreak|legbreak|orthodox|chinaman|wrist|slow|googly|mystery)/i.test(low)) return 'spin';
    if (/(fast|medium|pace|seam)/i.test(low)) return 'pace';
    return null;
}

/**
 * Normalizes any legacy or current role + bowlType combination cleanly.
 * Guarantees `role` is ALWAYS one of PLAYER_ROLES and `bowlType` is `'none' | 'pace' | 'spin'`.
 */
export function normalizeRoleAndBowlType(rawRole, rawBowlType, rawBowlStyle = '', bowlTypeExplicit = false) {
    const rLow = String(rawRole || '').trim().toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ');
    let role = 'Batsman';
    let roleInferredBowl = null;

    if (rLow.includes('wk') || rLow.includes('keeper') || rLow.includes('wicket')) {
        role = 'Wicketkeeper Batter';
    } else if (rLow.includes('all') || rLow === 'ar' || rLow === 'fast ar' || rLow === 'spin ar' || rLow === 'pace ar') {
        role = 'All-Rounder';
        if (rLow.includes('spin')) roleInferredBowl = 'spin';
        else if (rLow.includes('fast') || rLow.includes('pace') || rLow.includes('seam')) roleInferredBowl = 'pace';
    } else if (rLow.includes('bowl') || rLow.includes('pacer') || rLow.includes('spinner') || rLow === 'faster' || rLow === 'fast' || rLow === 'spin') {
        role = 'Bowler';
        if (rLow.includes('spin')) roleInferredBowl = 'spin';
        else if (rLow.includes('fast') || rLow.includes('pace') || rLow.includes('seam')) roleInferredBowl = 'pace';
    } else {
        role = 'Batsman';
    }

    const styleInferred = inferBowlTypeFromStyle(rawBowlStyle);
    const btLow = String(rawBowlType || '').trim().toLowerCase();
    let bowlType = 'none';

    if (role === 'Bowler' || role === 'All-Rounder') {
        if (btLow === 'spin' || roleInferredBowl === 'spin' || styleInferred === 'spin') {
            bowlType = 'spin';
        } else {
            bowlType = 'pace';
        }
    } else {
        if (btLow === 'none') {
            bowlType = 'none';
        } else if (bowlTypeExplicit && (btLow === 'pace' || btLow === 'spin')) {
            bowlType = btLow;
        } else if (styleInferred) {
            bowlType = styleInferred;
        } else if (btLow === 'spin') {
            bowlType = 'spin';
        } else {
            bowlType = 'none';
        }
    }

    return { role, bowlType };
}

export function cleanAliasesList(aliases, canonicalName) {
    const mainKey = normalizeNameKey(canonicalName);
    const list = Array.isArray(aliases) ? aliases : [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
        const c = cleanDisplayName(raw);
        const k = normalizeNameKey(c);
        if (!c || !k || k === mainKey || seen.has(k)) continue;
        seen.add(k);
        out.push(c);
    }
    return out;
}

export function normalizePlayerProfile(raw) {
    const numId = Number(raw?.playerId);
    const name = cleanDisplayName(raw?.name || '');
    const rawBowlStyle = String(raw?.bowlStyle || '').trim();
    const { role, bowlType } = normalizeRoleAndBowlType(
        raw?.role,
        raw?.bowlType,
        rawBowlStyle,
        !!raw?.bowlTypeExplicit
    );

    // Ensure saved bowlStyle never contradicts bowlType (e.g. spin style on pace bowler)
    const inferredStyleType = inferBowlTypeFromStyle(rawBowlStyle);
    const bowlStyle = (bowlType === 'none' || (inferredStyleType && inferredStyleType !== bowlType))
        ? ''
        : rawBowlStyle;

    return {
        playerId: numId,
        name,
        aliases: cleanAliasesList(raw?.aliases, name),
        role,
        bowlType,
        bowlTypeExplicit: !!raw?.bowlTypeExplicit || (role === 'Bowler' || role === 'All-Rounder') || bowlType !== 'none',
        batStyle: String(raw?.batStyle || '').trim(),
        batPos: String(raw?.batPos || '').trim(),
        bowlStyle,
        bowlPhase: bowlType === 'none' ? '' : String(raw?.bowlPhase || '').trim(),
        team: String(raw?.team || '').trim(),
        country: String(raw?.country || '').trim(),
        bio: String(raw?.bio || '').trim(),
        recentMatches: Array.isArray(raw?.recentMatches) ? raw.recentMatches.slice(0, 15) : [],
        createdAtMs: Number(raw?.createdAtMs) || Date.now(),
        updatedAtMs: Number(raw?.updatedAtMs) || 0
    };
}

/**
 * Evaluates whether a player's essential cricket profile details are set.
 * Required for Complete (`✓ Set`):
 * - Batting Hand (`RHB` / `LHB`)
 * - Bowling Arm & Style (ONLY if `Bowler`, `All-Rounder`, or active part-time bowler)
 *
 * Strictly Optional (never blocks Complete status):
 * - Batting Order, Country, Team / Franchise, Bowling Phase, Aliases, Bio / Matchup Notes
 */
export function getProfileCompletionStatus(p) {
    const missing = [];
    if (!String(p?.batStyle || '').trim()) {
        missing.push('Bat Hand');
    }
    const needsBowlingStyle = p?.role === 'Bowler' || p?.role === 'All-Rounder' || p?.bowlType === 'pace' || p?.bowlType === 'spin';
    if (needsBowlingStyle && !String(p?.bowlStyle || '').trim()) {
        missing.push('Bowl Style');
    }
    return {
        isComplete: missing.length === 0,
        missing,
        missingCount: missing.length
    };
}

export function sortPlayersIncompleteFirst(list = []) {
    return [...list].sort((a, b) => {
        const sa = getProfileCompletionStatus(a);
        const sb = getProfileCompletionStatus(b);
        if (sb.missingCount !== sa.missingCount) {
            return sb.missingCount - sa.missingCount;
        }
        return Number(a.playerId) - Number(b.playerId);
    });
}

export function getShortRoleLabel(role) {
    if (role === 'Wicketkeeper Batter') return 'WK-Batter';
    if (role === 'All-Rounder') return 'All-Rounder';
    if (role === 'Bowler') return 'Bowler';
    return 'Batsman';
}

export function getPlayerBadgeHtml(p) {
    const role = p?.role || 'Batsman';
    const bt = p?.bowlType || 'none';
    const badges = [];

    if (role === 'Wicketkeeper Batter') {
        badges.push(`<span class="crex-role-tag is-wk">WK-Batter</span>`);
        if (bt === 'pace') badges.push(`<span class="crex-role-tag is-pt">PT-Fast</span>`);
        else if (bt === 'spin') badges.push(`<span class="crex-role-tag is-pt">PT-Spin</span>`);
    } else if (role === 'Batsman') {
        badges.push(`<span class="crex-role-tag is-bat">Batsman</span>`);
        if (bt === 'pace') badges.push(`<span class="crex-role-tag is-pt">PT-Fast</span>`);
        else if (bt === 'spin') badges.push(`<span class="crex-role-tag is-pt">PT-Spin</span>`);
    } else if (role === 'All-Rounder') {
        badges.push(`<span class="crex-role-tag is-ar">All-Rounder</span>`);
        if (bt === 'spin') badges.push(`<span class="crex-role-tag is-spin">Spinner</span>`);
        else if (bt === 'pace') badges.push(`<span class="crex-role-tag is-fast">Faster</span>`);
    } else {
        badges.push(`<span class="crex-role-tag is-bowl">Bowler</span>`);
        if (bt === 'spin') badges.push(`<span class="crex-role-tag is-spin">Spinner</span>`);
        else badges.push(`<span class="crex-role-tag is-fast">Faster</span>`);
    }

    return badges.join('');
}

export function mergeDuplicatePlayerDocs(existingDoc, incomingDoc) {
    const scoreRichness = (d) => {
        let s = 0;
        if (d._isCanonicalDocId) s += 5;
        if (PLAYER_ROLES.includes(d._rawRole)) s += 4;
        if (d.role && d.role !== 'Batsman') s += 3;
        if (d.batStyle) s += 2;
        if (d.batPos) s += 2;
        if (d.bowlStyle) s += 2;
        if (d.bowlPhase) s += 1;
        if (d.team) s += 2;
        if (d.country) s += 2;
        if (d.bio) s += 2;
        return s;
    };

    const aScore = scoreRichness(existingDoc);
    const bScore = scoreRichness(incomingDoc);
    const primary = (bScore > aScore || (bScore === aScore && (incomingDoc.updatedAtMs || 0) > (existingDoc.updatedAtMs || 0)))
        ? incomingDoc
        : existingDoc;
    const secondary = primary === incomingDoc ? existingDoc : incomingDoc;

    const mergedName = primary.name || secondary.name;
    const mergedAliases = cleanAliasesList(
        [...(primary.aliases || []), ...(secondary.aliases || []), primary.name, secondary.name],
        mergedName
    );

    return {
        ...secondary,
        ...primary,
        name: mergedName,
        aliases: mergedAliases,
        batStyle: primary.batStyle || secondary.batStyle || '',
        batPos: primary.batPos || secondary.batPos || '',
        bowlStyle: primary.bowlStyle || secondary.bowlStyle || '',
        bowlPhase: primary.bowlPhase || secondary.bowlPhase || '',
        team: primary.team || secondary.team || '',
        country: primary.country || secondary.country || '',
        bio: primary.bio || secondary.bio || '',
        createdAtMs: Math.min(primary.createdAtMs || Date.now(), secondary.createdAtMs || Date.now()),
        updatedAtMs: Math.max(primary.updatedAtMs || 0, secondary.updatedAtMs || 0),
        _isCanonicalDocId: primary._isCanonicalDocId || secondary._isCanonicalDocId,
        _rawRole: primary._rawRole
    };
}

export function createPlayerRegistry({
    containerEl,
    db,
    collection,
    doc,
    setDoc,
    updateDoc,
    deleteDoc,
    onSnapshot,
    serverTimestamp,
    getIsAdmin,
    getAllMatches,
    showToast,
    pushAppState,
    navPush,
    navPopTop,
    navUpdateTop,
    navGetTop,
    onPlayersChanged,
    onOpenMatchPreview
}) {
    let players = [];
    const byId = new Map();
    const byNormKey = new Map();
    const byAliasKey = new Map();
    const strayDocsByPid = new Map();
    let searchQuery = '';
    let roleFilter = 'All';
    let profileStatusFilter = 'incomplete_top'; // 'incomplete_top' | 'incomplete_only' | 'complete_only' | 'all'

    try {
        const raw = localStorage.getItem(PLAYERS_CACHE_KEY) || localStorage.getItem(LEGACY_CACHE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) {
                const dedup = new Map();
                for (const item of arr) {
                    if (!isValidNumericPlayerId(item?.playerId)) continue;
                    const norm = normalizePlayerProfile(item);
                    const prev = dedup.get(norm.playerId);
                    dedup.set(norm.playerId, prev ? mergeDuplicatePlayerDocs(prev, norm) : norm);
                }
                players = [...dedup.values()];
            }
        }
    } catch (e) {}

    function persistCache() {
        try {
            const clean = players.map(({ _isCanonicalDocId, _rawRole, ...rest }) => rest);
            localStorage.setItem(PLAYERS_CACHE_KEY, JSON.stringify(clean));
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

    function resolvePlayerEntry(entry) {
        if (!entry) return entry;
        const prof = findPlayer(entry);
        if (!prof) return { ...entry, profileComplete: false };
        const comp = getProfileCompletionStatus(prof);
        const resolvedBowlType = (prof.bowlType === 'spin' || prof.bowlType === 'pace')
            ? prof.bowlType
            : (entry.bowlType === 'spin' ? 'spin' : (entry.bowlType === 'pace' ? 'pace' : 'pace'));
        return {
            ...entry,
            playerId: prof.playerId,
            name: prof.name || entry.name,
            bowlType: resolvedBowlType,
            profileRole: prof.role || 'Batsman',
            profileBowlType: prof.bowlType || 'none',
            profileBatStyle: prof.batStyle || '',
            profileBatPos: prof.batPos || '',
            profileBowlStyle: prof.bowlStyle || '',
            profileComplete: comp.isComplete,
            profileMissing: comp.missing
        };
    }

    async function cleanupStrayDuplicatesForPid(numId) {
        const straySet = strayDocsByPid.get(numId);
        if (!straySet || straySet.size === 0 || !db || !doc || !deleteDoc) return 0;
        let deleted = 0;
        for (const strayId of [...straySet]) {
            if (strayId === String(numId)) continue;
            try {
                await deleteDoc(doc(db, 'players', strayId));
                straySet.delete(strayId);
                deleted++;
            } catch (e) {}
        }
        return deleted;
    }

    async function writeProfileDoc(profile) {
        const normalized = normalizePlayerProfile({
            ...profile,
            bowlTypeExplicit: true,
            updatedAtMs: Date.now()
        });
        const numId = normalized.playerId;

        const existingIdx = players.findIndex(p => Number(p.playerId) === numId);
        if (existingIdx >= 0) players[existingIdx] = normalized;
        else players.push(normalized);
        rebuildIndexes();
        persistCache();

        if (db && doc && setDoc) {
            await setDoc(doc(db, 'players', String(numId)), {
                ...normalized,
                updatedAt: serverTimestamp ? serverTimestamp() : new Date()
            }, { merge: true });
            await cleanupStrayDuplicatesForPid(numId);
        }
        return normalized;
    }

    async function ensurePlayerProfile(entry, extraMeta = {}) {
        const cleanName = cleanDisplayName(entry?.name || '');
        if (!cleanName || cleanName === 'Batter' || cleanName === 'Bowler') return null;

        const isBowler = extraMeta.kind === 'bowl' || entry?.o !== undefined;
        const incomingBowlType = entry?.bowlType === 'spin' ? 'spin' : 'pace';

        const existing = findPlayer(entry);
        if (existing) {
            // V137: Verified (complete) player profiles are strictly locked outside Profile Edit modal!
            if (getProfileCompletionStatus(existing).isComplete) {
                return existing;
            }
            const incomingKey = normalizeNameKey(cleanName);
            const existingKey = normalizeNameKey(existing.name);
            let dirty = false;

            const nextAliases = cleanAliasesList(
                incomingKey && incomingKey !== existingKey ? [...(existing.aliases || []), cleanName] : (existing.aliases || []),
                existing.name
            );
            if (JSON.stringify(nextAliases) !== JSON.stringify(existing.aliases || [])) dirty = true;

            const nextTeam = (!existing.team && extraMeta.team) ? String(extraMeta.team).trim() : existing.team;
            if (nextTeam !== existing.team) dirty = true;

            if (strayDocsByPid.get(existing.playerId)?.size > 0) dirty = true;

            let nextBowlType = existing.bowlType;
            if (isBowler && existing.bowlType === 'none' && !existing.bowlTypeExplicit) {
                nextBowlType = incomingBowlType;
                dirty = true;
            }

            if (dirty && getIsAdmin?.()) {
                return writeProfileDoc({
                    ...existing,
                    aliases: nextAliases,
                    team: nextTeam,
                    bowlType: nextBowlType
                });
            }
            return existing;
        }

        const newId = getNextNumericId();
        const defaultRole = extraMeta.role || (isBowler ? 'Bowler' : 'Batsman');
        const defaultBowlType = isBowler ? incomingBowlType : 'none';

        return writeProfileDoc({
            playerId: newId,
            name: cleanName,
            aliases: [],
            role: defaultRole,
            bowlType: defaultBowlType,
            bowlTypeExplicit: isBowler,
            batStyle: '',
            batPos: '',
            bowlStyle: '',
            bowlPhase: '',
            team: String(extraMeta.team || '').trim(),
            country: '',
            bio: ''
        });
    }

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
                    let batDirty = false;
                    const nextBats = inn.batters.map(b => {
                        let bNext = b;
                        if (isSamePlayer(b)) {
                            if (Number(b.playerId) !== targetId || b.name !== profile.name) {
                                bNext = { ...bNext, playerId: targetId, name: profile.name };
                                batDirty = true;
                            }
                        }
                        if (bNext.dismissedBy && isSameNameStr(bNext.dismissedBy) && bNext.dismissedBy !== profile.name) {
                            bNext = { ...bNext, dismissedBy: profile.name };
                            batDirty = true;
                        }
                        return bNext;
                    });
                    if (batDirty) {
                        inn.batters = nextBats;
                        dirty = true;
                    }
                }

                if (Array.isArray(inn.bowlers)) {
                    let bowlDirty = false;
                    const nextBowls = inn.bowlers.map(bw => {
                        let bwNext = bw;
                        if (isSamePlayer(bw)) {
                            const nextBt = (profile.bowlType === 'spin' || profile.bowlType === 'pace')
                                ? profile.bowlType
                                : (bw.bowlType === 'spin' ? 'spin' : 'pace');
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
                        inn.pacers = nextBowls.reduce((s, x) => s + ((x.bowlType !== 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        inn.spinners = nextBowls.reduce((s, x) => s + ((x.bowlType === 'spin' && Number(x.w) > 0) ? Number(x.w) : 0), 0);
                        dirty = true;
                    }
                }

                if (Array.isArray(inn.fallOfWickets)) {
                    let fowDirty = false;
                    const nextFow = inn.fallOfWickets.map(f => {
                        if (f?.batsman && isSameNameStr(f.batsman) && (f.batsman !== profile.name || Number(f.playerId) !== targetId)) {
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

    async function syncAllMatchesWithPermanentIds() {
        if (!getIsAdmin?.()) {
            showToast?.('Admin login required to sync Player IDs');
            return;
        }
        showToast?.('Syncing Player IDs & cleaning duplicates...');

        let cleanedDuplicates = 0;
        for (const p of [...players]) {
            const hadStray = (strayDocsByPid.get(p.playerId)?.size || 0) > 0;
            const hadLegacyRole = p._rawRole && !PLAYER_ROLES.includes(p._rawRole);
            if (hadStray || hadLegacyRole) {
                await writeProfileDoc(p);
                if (hadStray) cleanedDuplicates++;
            }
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
                    let bChanged = false;
                    const outBats = [];
                    for (const b of inn.batters) {
                        const hadProf = !!findPlayer(b);
                        const prof = await ensurePlayerProfile(b, { kind: 'bat', team: batTeam });
                        if (prof && !hadProf) createdCount++;
                        if (prof && (Number(b.playerId) !== prof.playerId || b.name !== prof.name)) {
                            outBats.push({ ...b, playerId: prof.playerId, name: prof.name });
                            bChanged = true;
                        } else {
                            outBats.push(b);
                        }
                    }
                    if (bChanged) {
                        inn.batters = outBats;
                        innDirty = true;
                    }
                }
                if (Array.isArray(inn.bowlers)) {
                    let bwChanged = false;
                    const outBowls = [];
                    for (const bw of inn.bowlers) {
                        const hadProf = !!findPlayer(bw);
                        const prof = await ensurePlayerProfile(bw, { kind: 'bowl', team: bowlTeam });
                        if (prof && !hadProf) createdCount++;
                        const nextBt = (prof?.bowlType === 'spin' || prof?.bowlType === 'pace')
                            ? prof.bowlType
                            : (bw.bowlType === 'spin' ? 'spin' : 'pace');
                        if (prof && (Number(bw.playerId) !== prof.playerId || bw.name !== prof.name || bw.bowlType !== nextBt)) {
                            outBowls.push({ ...bw, playerId: prof.playerId, name: prof.name, bowlType: nextBt });
                            bwChanged = true;
                        } else {
                            outBowls.push(bw);
                        }
                    }
                    if (bwChanged) {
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
        await syncRecentMatchesForPlayers(players.map(p => p.playerId));
        const dupMsg = cleanedDuplicates > 0 ? ` • ${cleanedDuplicates} duplicate(s) cleaned` : '';
        showToast?.(`Synced! ${createdCount} new IDs • ${linkedMatches} matches linked${dupMsg}`);
    }

    function parseOversToBalls(rawOv) {
        if (rawOv === null || rawOv === undefined || rawOv === '') return 0;
        const str = String(rawOv).trim();
        if (!str) return 0;
        const m = str.match(/^(\d+)(?:\.(\d+))?$/);
        if (!m) {
            const num = Number(str);
            if (!Number.isFinite(num) || num <= 0) return 0;
            const w = Math.floor(num);
            const b = Math.round((num - w) * 10);
            return w * 6 + Math.min(5, Math.max(0, b));
        }
        const whole = parseInt(m[1], 10) || 0;
        const decRaw = m[2] ? parseInt(m[2].slice(0, 1), 10) : 0;
        // In cricket, 0.6 overs = 1.0 over (6 legal balls)
        if (decRaw >= 6) return (whole + Math.floor(decRaw / 6)) * 6 + (decRaw % 6);
        return whole * 6 + decRaw;
    }

    function formatBallsToOvers(totalBalls) {
        const b = Math.max(0, Math.round(Number(totalBalls) || 0));
        const whole = Math.floor(b / 6);
        const rem = b % 6;
        return rem > 0 ? `${whole}.${rem}` : `${whole}.0`;
    }

    function aggregateRecordsStats(records) {
        const list = Array.isArray(records) ? records : [];
        let matchesCount = 0;
        let batInns = 0;
        let runs = 0;
        let balls = 0;
        let outs = 0;
        let fours = 0;
        let sixes = 0;
        let hs = -1;
        let hsNotOut = false;

        let bowlInns = 0;
        let bowlBalls = 0;
        let bowlRuns = 0;
        let wkts = 0;
        let maidens = 0;

        for (const rm of list) {
            if (!rm) continue;
            matchesCount++;
            if (rm.batting) {
                batInns++;
                const r = Math.max(0, Number(rm.batting.r) || 0);
                const b = Math.max(0, Number(rm.batting.b) || 0);
                const isNotOut = rm.batting.status === 'not_out' || rm.batting.status === 'retired_hurt';
                runs += r;
                balls += b;
                fours += Math.max(0, Number(rm.batting.fours) || 0);
                sixes += Math.max(0, Number(rm.batting.sixes) || 0);
                if (!isNotOut) outs++;
                if (r > hs || (r === hs && isNotOut && !hsNotOut)) {
                    hs = r;
                    hsNotOut = isNotOut;
                }
            }
            if (rm.bowling) {
                const bb = (rm.bowling.balls != null && Number.isFinite(Number(rm.bowling.balls)))
                    ? Math.max(0, Math.round(Number(rm.bowling.balls)))
                    : parseOversToBalls(rm.bowling.o);
                const br = Math.max(0, Number(rm.bowling.r) || 0);
                const bw = Math.max(0, Number(rm.bowling.w) || 0);
                const bm = Math.max(0, Number(rm.bowling.m) || 0);
                if (bb > 0 || bw > 0 || br > 0) {
                    bowlInns++;
                    bowlBalls += bb;
                    bowlRuns += br;
                    wkts += bw;
                    maidens += bm;
                }
            }
        }

        const srStr = balls > 0 ? ((runs / balls) * 100).toFixed(1) : '-';
        const batAvgStr = batInns === 0 ? '-' : (outs > 0 ? (runs / outs).toFixed(1) : (runs > 0 ? `${runs}*` : '-'));
        const hsStr = batInns > 0 && hs >= 0 ? `${hs}${hsNotOut ? '*' : ''}` : '-';
        const oversStr = bowlBalls > 0 ? formatBallsToOvers(bowlBalls) : '0.0';
        const ecoStr = bowlBalls > 0 ? ((bowlRuns / bowlBalls) * 6).toFixed(2) : '-';

        return {
            matchesCount,
            batInns, runs, balls, outs, fours, sixes,
            hs: hs >= 0 ? hs : 0, hsNotOut, hsStr, srStr, batAvgStr,
            bowlInns, bowlBalls, bowlRuns, wkts, maidens,
            oversStr, ecoStr
        };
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
                const seenBatInInn = new Set();
                for (const b of (inn.batters || [])) {
                    const prof = findPlayer(b);
                    if (!prof || seenBatInInn.has(prof.playerId)) continue;
                    seenBatInInn.add(prof.playerId);
                    const s = getSlot(prof.playerId);
                    s.matches.add(m.id);
                    s.batInns++;
                    const r = Math.max(0, Number(b.r) || 0);
                    s.runs += r;
                    s.balls += Math.max(0, Number(b.b) || 0);
                    if (r > s.hs) s.hs = r;
                    if (b.status !== 'not_out' && b.status !== 'retired_hurt') s.outs++;
                }
                const seenBowlInInn = new Set();
                for (const bw of (inn.bowlers || [])) {
                    const prof = findPlayer(bw);
                    if (!prof || seenBowlInInn.has(prof.playerId)) continue;
                    seenBowlInInn.add(prof.playerId);
                    const s = getSlot(prof.playerId);
                    s.matches.add(m.id);
                    s.bowlInns++;
                    s.wkts += Math.max(0, Number(bw.w) || 0);
                    s.bowlRuns += Math.max(0, Number(bw.r) || 0);
                    s.bowlBalls += parseOversToBalls(bw.o);
                }
            }
        }
        return stats;
    }

    function getMatchSortTimestamp(m) {
        const cMs = Number(m?.createdAtMs) || 0;
        if (cMs > 0) return cMs;
        const sec = Number(m?.createdAt?.seconds) || 0;
        if (sec > 0) return sec * 1000;
        const mNo = parseInt(String(m?.matchNo || '').replace(/[^0-9]/g, ''), 10);
        return Number.isFinite(mNo) ? mNo : 0;
    }

    function computeRecentMatchesForPlayer(prof, limit = 50) {
        if (!prof) return [];
        const targetPid = Number(prof.playerId);
        const allMatchesList = getAllMatches?.() || [];
        const matches = [...allMatchesList].sort((a, b) => getMatchSortTimestamp(b) - getMatchSortTimestamp(a));
        const byMatchId = new Map();

        const isMatchForProf = (entry) => {
            if (!entry) return false;
            if (isValidNumericPlayerId(entry.playerId) && Number(entry.playerId) === targetPid) return true;
            const resolved = findPlayer(entry);
            return resolved && Number(resolved.playerId) === targetPid;
        };

        for (const m of matches) {
            let batRec = null;
            let bowlRec = null;
            let playerTeam = '';
            let opponent = '';

            const checkInn = (inn, batTeam, bowlTeam) => {
                if (!inn) return;
                for (const b of (inn.batters || [])) {
                    if (!batRec && isMatchForProf(b)) {
                        const r = Math.max(0, Number(b.r) || 0);
                        const balls = Math.max(0, Number(b.b) || 0);
                        batRec = {
                            r,
                            b: balls,
                            fours: Math.max(0, Number(b.fours) || 0),
                            sixes: Math.max(0, Number(b.sixes) || 0),
                            sr: balls > 0 ? ((r / balls) * 100).toFixed(1) : '-',
                            status: b.status || 'out',
                            dismissalText: String(b.dismissalText || (b.status === 'not_out' ? 'Not out' : (b.status === 'retired_hurt' ? 'Retired hurt' : (b.status === 'retired_out' ? 'Retired out' : (b.dismissedBy ? `b ${b.dismissedBy}` : 'Out'))))).trim()
                        };
                        if (!playerTeam) { playerTeam = batTeam; opponent = bowlTeam; }
                    }
                }
                for (const bw of (inn.bowlers || [])) {
                    if (!bowlRec && isMatchForProf(bw)) {
                        const balls = parseOversToBalls(bw.o);
                        const runs = Math.max(0, Number(bw.r) || 0);
                        bowlRec = {
                            o: formatBallsToOvers(balls),
                            balls,
                            m: Math.max(0, Number(bw.m) || 0),
                            r: runs,
                            w: Math.max(0, Number(bw.w) || 0),
                            econ: balls > 0 ? ((runs / balls) * 6).toFixed(2) : '-'
                        };
                        if (!playerTeam) { playerTeam = bowlTeam; opponent = batTeam; }
                    }
                }
            };

            checkInn(m.inn1, m.team1 || 'Team 1', m.team2 || 'Team 2');
            checkInn(m.inn2, m.team2 || 'Team 2', m.team1 || 'Team 1');

            if (batRec || bowlRec) {
                const key = String(m.id || `${m.matchNo}_${m.team1}_${m.team2}`);
                byMatchId.set(key, {
                    matchId: m.id || '',
                    matchNo: String(m.matchNo || '-'),
                    leagueName: String(m.leagueName || '').trim(),
                    format: String(m.format || 'T20').trim(),
                    venue: String(m.venue || '').trim(),
                    team1: String(m.team1 || 'Team 1'),
                    team2: String(m.team2 || 'Team 2'),
                    playerTeam,
                    opponent,
                    ts: getMatchSortTimestamp(m),
                    ...(batRec ? { batting: batRec } : {}),
                    ...(bowlRec ? { bowling: bowlRec } : {})
                });
            }
        }

        // Only fall back to cached prof.recentMatches when live matches list is empty (e.g. before matches load)
        if (allMatchesList.length === 0) {
            for (const savedRm of (Array.isArray(prof.recentMatches) ? prof.recentMatches : [])) {
                const key = String(savedRm?.matchId || `${savedRm?.matchNo}_${savedRm?.team1}_${savedRm?.team2}`);
                if (key && !byMatchId.has(key)) byMatchId.set(key, savedRm);
            }
        }

        return [...byMatchId.values()]
            .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
            .slice(0, limit);
    }

    async function syncRecentMatchesForPlayers(playerIds = []) {
        if (!getIsAdmin?.() || !db || !doc || !setDoc) return 0;
        const uniquePids = [...new Set((playerIds || []).map(Number).filter(isValidNumericPlayerId))];
        let updated = 0;
        for (const pid of uniquePids) {
            const prof = byId.get(pid);
            if (!prof) continue;
            const recentMatches = computeRecentMatchesForPlayer(prof, 25);
            const next = { ...prof, recentMatches, updatedAtMs: Date.now() };
            const idx = players.findIndex(p => Number(p.playerId) === pid);
            if (idx >= 0) players[idx] = next;
            byId.set(pid, next);
            try {
                await setDoc(doc(db, 'players', String(pid)), {
                    recentMatches,
                    updatedAtMs: next.updatedAtMs,
                    updatedAt: serverTimestamp ? serverTimestamp() : new Date()
                }, { merge: true });
                updated++;
            } catch (e) {}
        }
        if (updated > 0) persistCache();
        return updated;
    }

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    // =========================================================================
    // PROFILE MODAL EDITOR (DYNAMIC PACE-ONLY / SPIN-ONLY BOWLING OPTIONS)
    // =========================================================================
    function populateBowlTypeOptions(modal, roleVal, preferredBowlType = 'none') {
        const btSel = modal.querySelector('#ppBowlType');
        if (!btSel) return 'none';

        const isBowlingRole = roleVal === 'Bowler' || roleVal === 'All-Rounder';
        if (isBowlingRole) {
            btSel.innerHTML = `
                <option value="pace">Faster (Pace)</option>
                <option value="spin">Spinner (Spin)</option>
            `;
            btSel.value = preferredBowlType === 'spin' ? 'spin' : 'pace';
        } else {
            btSel.innerHTML = `
                <option value="none">None (Does Not Bowl)</option>
                <option value="pace">Faster (Pace) — Part-Time</option>
                <option value="spin">Spinner (Spin) — Part-Time</option>
            `;
            btSel.value = (preferredBowlType === 'pace' || preferredBowlType === 'spin') ? preferredBowlType : 'none';
        }
        return btSel.value;
    }

    function populateBowlStyleOptions(modal, bowlTypeVal, preferredStyle = '') {
        const bsSel = modal.querySelector('#ppBowlStyle');
        const bsLbl = modal.querySelector('#ppBowlStyleLabel');
        if (!bsSel) return;

        const allowedList = getBowlingStylesForType(bowlTypeVal);
        if (bsLbl) {
            bsLbl.textContent = bowlTypeVal === 'pace'
                ? 'Pace Arm & Style'
                : (bowlTypeVal === 'spin' ? 'Spin Arm & Style' : 'Bowling Arm & Style');
        }

        const opts = ['<option value="">Not Set</option>'];
        for (const st of allowedList) {
            opts.push(`<option value="${esc(st)}">${esc(st)}</option>`);
        }

        const cleanPref = String(preferredStyle || '').trim();
        const prefInferred = inferBowlTypeFromStyle(cleanPref);
        const prefCompatible = cleanPref && bowlTypeVal !== 'none' && (!prefInferred || prefInferred === bowlTypeVal);

        if (prefCompatible && !allowedList.includes(cleanPref)) {
            opts.push(`<option value="${esc(cleanPref)}" data-custom="1">${esc(cleanPref)}</option>`);
        }

        bsSel.innerHTML = opts.join('');
        bsSel.value = prefCompatible ? cleanPref : '';
    }

    function syncModalBowlingVisibility(modal) {
        const roleVal = modal.querySelector('#ppRole').value;
        const bowlTypeSel = modal.querySelector('#ppBowlType');
        const bowlExtrasRow = modal.querySelector('#ppBowlExtrasRow');
        const bowlHint = modal.querySelector('#ppBowlHint');

        const isBowlingRole = roleVal === 'Bowler' || roleVal === 'All-Rounder';
        const hasBowling = bowlTypeSel.value === 'pace' || bowlTypeSel.value === 'spin';

        if (bowlExtrasRow) {
            bowlExtrasRow.style.display = (isBowlingRole || hasBowling) ? 'grid' : 'none';
        }
        if (bowlHint) {
            if (bowlTypeSel.value === 'pace') {
                bowlHint.textContent = isBowlingRole
                    ? 'Faster (Pace) selected — niche sirf Pace styles show honge'
                    : 'Part-Time Faster active — sirf Pace styles show honge';
                bowlHint.style.color = '#5B9DFF';
            } else if (bowlTypeSel.value === 'spin') {
                bowlHint.textContent = isBowlingRole
                    ? 'Spinner (Spin) selected — niche sirf Spin styles show honge'
                    : 'Part-Time Spinner active — sirf Spin styles show honge';
                bowlHint.style.color = '#f0abfc';
            } else {
                bowlHint.textContent = 'Pure Batter / WK — "Faster" badge nahi dikhega (part-time ke liye select karein)';
                bowlHint.style.color = '#A1A1AA';
            }
        }
    }

    function ensureProfileModalExists() {
        let modal = document.getElementById('playerProfileModal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'playerProfileModal';
        modal.className = 'modal-overlay';
        modal.style.zIndex = '10002';
        modal.innerHTML = `
            <div class="modal-card" style="max-width:450px;">
                <div class="modal-top">
                    <h3 id="ppModalTitle" style="display:inline-flex;align-items:center;gap:4px;">Player Profile</h3>
                    <button type="button" class="modal-close" id="closePpModalBtn">&times;</button>
                </div>
                <form id="ppProfileForm" autocomplete="off">
                    <div class="row-2" style="margin-top:0;">
                        <div class="form-group">
                            <label>🔒 Permanent ID (Numeric)</label>
                            <div style="position:relative;">
                                <input type="text" id="ppPlayerId" readonly style="font-weight:800;color:#D4AF37;background:rgba(212,175,55,0.10);border-color:rgba(250,204,21,0.35);cursor:not-allowed;padding-right:32px;">
                                <span id="ppIdVerifiedBadge" class="pl-set-sign" title="Verified Profile" style="display:none;position:absolute;right:10px;top:50%;transform:translateY(-50%);margin:0;pointer-events:none;">${VERIFIED_BADGE_SVG}</span>
                            </div>
                        </div>
                        <div class="form-group">
                            <label>👤 Primary Role</label>
                            <select id="ppRole">
                                ${PLAYER_ROLES.map(r => `<option value="${r}">${r}</option>`).join('')}
                            </select>
                        </div>
                    </div>

                    <div class="form-group full-width" style="margin-top:10px;">
                        <label>Full Canonical Name</label>
                        <input type="text" id="ppName" required placeholder="e.g. Rahmanullah Gurbaz" autocomplete="off">
                    </div>

                    <div class="form-group full-width" style="margin-top:9px;">
                        <label>Aliases / Short Names (comma separated)</label>
                        <input type="text" id="ppAliases" placeholder="e.g. R Gurbaz, S A Abbott" autocomplete="off">
                    </div>

                    <div class="form-divider" style="margin-top:13px;"><span>🏏 Batting Details</span></div>
                    <div class="row-2" style="margin-top:6px;">
                        <div class="form-group">
                            <label>Batting Hand</label>
                            <select id="ppBatStyle">
                                <option value="">Not Set</option>
                                <option value="RHB">RHB (Right-Hand)</option>
                                <option value="LHB">LHB (Left-Hand)</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>Batting Order (Opt.)</label>
                            <select id="ppBatPos">
                                <option value="">Not Set</option>
                                ${BATTING_POSITIONS.map(p => `<option value="${p}">${p}</option>`).join('')}
                            </select>
                        </div>
                    </div>

                    <div class="form-divider" style="margin-top:13px;"><span>⚾ Bowling Details</span></div>
                    <div class="form-group full-width" style="margin-top:6px;">
                        <label>Bowling Type (Match Auto-Detect)</label>
                        <select id="ppBowlType">
                            <option value="none">None (Does Not Bowl)</option>
                            <option value="pace">Faster (Pace)</option>
                            <option value="spin">Spinner (Spin)</option>
                        </select>
                        <div id="ppBowlHint" style="font-size:10px;color:#A1A1AA;margin-top:2px;"></div>
                    </div>

                    <div class="row-2" id="ppBowlExtrasRow" style="margin-top:8px;">
                        <div class="form-group">
                            <label id="ppBowlStyleLabel">Bowling Arm & Style</label>
                            <select id="ppBowlStyle">
                                <option value="">Not Set</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>Bowling Phase (Opt.)</label>
                            <select id="ppBowlPhase">
                                <option value="">Not Set</option>
                                ${BOWLING_PHASES.map(ph => `<option value="${ph}">${ph}</option>`).join('')}
                            </select>
                        </div>
                    </div>

                    <div class="form-divider" style="margin-top:13px;"><span>🌍 Team, Country & Bio (Optional)</span></div>
                    <div class="row-2" style="margin-top:6px;">
                        <div class="form-group">
                            <label>Team / Franchise</label>
                            <input type="text" id="ppTeam" placeholder="e.g. Sydney Sixers" autocomplete="off">
                        </div>
                        <div class="form-group">
                            <label>Country</label>
                            <input type="text" id="ppCountry" placeholder="e.g. Afghanistan" autocomplete="off">
                        </div>
                    </div>

                    <div class="form-group full-width" style="margin-top:9px;">
                        <label>Bio / Matchup Notes</label>
                        <textarea id="ppBio" rows="2" placeholder="Powerplay aggressor, death specialist, weak vs leg-spin..." style="width:100%;background:var(--input-bg);border:1px solid rgba(255,255,255,0.09);color:#F5F5F5;padding:9px 11px;border-radius:10px;font-size:12.5px;resize:vertical;"></textarea>
                    </div>

                    <button type="submit" class="btn-primary submit-btn" id="ppSaveBtn">💾 Save Profile & Sync Everywhere</button>
                </form>
            </div>
        `;
        document.body.appendChild(modal);

        const closeProfileEditor = () => {
            if (typeof navPopTop === 'function') navPopTop();
            else modal.style.display = 'none';
        };
        modal.querySelector('#closePpModalBtn').addEventListener('click', closeProfileEditor);
        modal.addEventListener('click', (e) => { if (e.target === modal) closeProfileEditor(); });

        const syncModalVerifiedBadge = () => {
            const roleVal = modal.querySelector('#ppRole')?.value || 'Batsman';
            const btVal = modal.querySelector('#ppBowlType')?.value || 'none';
            const draft = normalizePlayerProfile({
                playerId: Number(modal.querySelector('#ppPlayerId')?.value) || 1001,
                name: modal.querySelector('#ppName')?.value || '',
                role: roleVal,
                batStyle: modal.querySelector('#ppBatStyle')?.value || '',
                bowlType: btVal,
                bowlStyle: btVal === 'none' ? '' : (modal.querySelector('#ppBowlStyle')?.value || '')
            });
            const isVerified = getProfileCompletionStatus(draft).isComplete;
            const titleEl = modal.querySelector('#ppModalTitle');
            const baseTitle = titleEl?.dataset.baseTitle || 'Player Profile';
            if (titleEl) {
                titleEl.innerHTML = `${esc(baseTitle)}${isVerified ? `<span class="pl-set-sign" title="Verified Profile">${VERIFIED_BADGE_SVG}</span>` : ''}`;
            }
            const idBadge = modal.querySelector('#ppIdVerifiedBadge');
            if (idBadge) idBadge.style.display = isVerified ? 'inline-flex' : 'none';
        };
        modal._syncModalVerifiedBadge = syncModalVerifiedBadge;

        // Primary Role change -> rebuild Bowling Type & Pace/Spin-only Style options cleanly!
        modal.querySelector('#ppRole').addEventListener('change', (e) => {
            const roleVal = e.target.value;
            const prevBt = modal.querySelector('#ppBowlType').value;
            const prevStyle = modal.querySelector('#ppBowlStyle').value;
            const isBowlingRole = roleVal === 'Bowler' || roleVal === 'All-Rounder';

            const desiredBt = isBowlingRole
                ? (prevBt === 'spin' ? 'spin' : 'pace')
                : 'none';

            const activeBt = populateBowlTypeOptions(modal, roleVal, desiredBt);
            populateBowlStyleOptions(modal, activeBt, activeBt === 'none' ? '' : prevStyle);
            if (activeBt === 'none') {
                modal.querySelector('#ppBowlPhase').value = '';
            }
            syncModalBowlingVisibility(modal);
            syncModalVerifiedBadge();
        });

        // Bowling Type change -> IMMEDIATELY filter Bowling Arm & Style to ONLY Pace or ONLY Spin!
        modal.querySelector('#ppBowlType').addEventListener('change', (e) => {
            const btVal = e.target.value;
            const prevStyle = modal.querySelector('#ppBowlStyle').value;
            populateBowlStyleOptions(modal, btVal, btVal === 'none' ? '' : prevStyle);
            if (btVal === 'none') {
                modal.querySelector('#ppBowlPhase').value = '';
            }
            syncModalBowlingVisibility(modal);
            syncModalVerifiedBadge();
        });

        ['#ppBatStyle', '#ppBowlStyle'].forEach(sel => {
            modal.querySelector(sel)?.addEventListener('change', syncModalVerifiedBadge);
        });
        modal.querySelector('#ppName')?.addEventListener('input', syncModalVerifiedBadge);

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

                const roleVal = modal.querySelector('#ppRole').value;
                let bowlTypeVal = modal.querySelector('#ppBowlType').value;
                if ((roleVal === 'Bowler' || roleVal === 'All-Rounder') && bowlTypeVal === 'none') {
                    bowlTypeVal = inferBowlTypeFromStyle(modal.querySelector('#ppBowlStyle').value) || 'pace';
                }

                const aliasesRaw = modal.querySelector('#ppAliases').value;
                const aliases = aliasesRaw.split(',').map(cleanDisplayName).filter(Boolean);

                const saved = await writeProfileDoc({
                    playerId: pid,
                    name: modal.querySelector('#ppName').value,
                    aliases,
                    role: roleVal,
                    bowlType: bowlTypeVal,
                    bowlTypeExplicit: true,
                    batStyle: modal.querySelector('#ppBatStyle').value,
                    batPos: modal.querySelector('#ppBatPos').value,
                    bowlStyle: bowlTypeVal === 'none' ? '' : modal.querySelector('#ppBowlStyle').value,
                    bowlPhase: bowlTypeVal === 'none' ? '' : modal.querySelector('#ppBowlPhase').value,
                    team: modal.querySelector('#ppTeam').value,
                    country: modal.querySelector('#ppCountry').value,
                    bio: modal.querySelector('#ppBio').value,
                    recentMatches: computeRecentMatchesForPlayer(prevProf || { playerId: pid, name: modal.querySelector('#ppName').value }),
                    createdAtMs: prevProf?.createdAtMs || Date.now()
                });

                const syncedMatches = await propagateProfileToAllMatches(saved, prevNames);
                if (typeof navPopTop === 'function' && navGetTop?.()?.type === 'playerProfile') navPopTop();
                else modal.style.display = 'none';
                render();
                onPlayersChanged?.(players);
                showToast?.(`ID ${saved.playerId} (${getShortRoleLabel(saved.role)}) saved • Synced ${syncedMatches} match(es)`);
            } catch (err) {
                showToast?.('Profile save failed: ' + (err?.message || err));
            } finally {
                btn.disabled = false;
                btn.textContent = '💾 Save Profile & Sync Everywhere';
            }
        });

        return modal;
    }

    let activePreviewPid = null;

    function ensurePreviewModalExists() {
        let modal = document.getElementById('playerPreviewModal');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'playerPreviewModal';
        modal.className = 'modal-overlay';
        modal.style.zIndex = '10001';
        modal.innerHTML = `
            <div class="modal-card" style="max-width:460px;">
                <div class="modal-top" style="gap:8px;">
                    <h3 id="ppPrevTitle" style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">Player Profile</h3>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <button type="button" class="pr-btn-secondary" id="ppPrevEditBtn" style="padding:5px 10px;font-size:11px;border-color:rgba(212,175,55,0.42);color:#E5C76B;">✏️ Edit</button>
                        <button type="button" class="modal-close" id="closePpPrevBtn">&times;</button>
                    </div>
                </div>
                <div id="ppPrevBody"></div>
            </div>
        `;
        document.body.appendChild(modal);

        const closePreviewMod = () => {
            if (typeof navPopTop === 'function') navPopTop();
            else modal.style.display = 'none';
        };
        modal.querySelector('#closePpPrevBtn').addEventListener('click', closePreviewMod);
        modal.addEventListener('click', (e) => { if (e.target === modal) closePreviewMod(); });
        modal.querySelector('#ppPrevEditBtn').addEventListener('click', () => {
            openEditProfileModal(activePreviewPid);
        });

        return modal;
    }

    function openPlayerPreviewModal(playerOrId, navOpts = {}) {
        const existingRaw = playerOrId ? findPlayer(playerOrId) : null;
        if (!existingRaw) {
            openEditProfileModal(playerOrId);
            return;
        }
        const prof = normalizePlayerProfile(existingRaw);
        activePreviewPid = prof.playerId;

        const modal = ensurePreviewModalExists();
        const isAdminUser = !!getIsAdmin?.();
        const cStat = getProfileCompletionStatus(prof);
        const allPlayerMatches = computeRecentMatchesForPlayer(prof, 200);

        const titleEl = modal.querySelector('#ppPrevTitle');
        titleEl.innerHTML = `${esc(prof.name)}${cStat.isComplete ? `<span class="pl-set-sign" title="Verified Profile">${VERIFIED_BADGE_SVG}</span>` : ''}<span style="display:inline-block;background:rgba(212,175,55,0.15);color:#E5C76B;border:1px solid rgba(212,175,55,0.42);border-radius:6px;padding:1px 6px;font-size:10px;font-weight:900;margin-left:4px;">ID ${prof.playerId}</span>`;

        const editBtn = modal.querySelector('#ppPrevEditBtn');
        if (editBtn) editBtn.style.display = isAdminUser ? 'inline-flex' : 'none';

        const badgesHtml = getPlayerBadgeHtml(prof);
        const traits = [
            prof.batStyle ? `🏏 ${esc(prof.batStyle)}` : null,
            prof.batPos ? esc(prof.batPos) : null,
            prof.bowlStyle ? `⚾ ${esc(prof.bowlStyle)}` : null,
            prof.bowlPhase ? esc(prof.bowlPhase) : null,
            prof.team ? `🛡 ${esc(prof.team)}` : null,
            prof.country ? `🌍 ${esc(prof.country)}` : null
        ].filter(Boolean);

        const missingHtml = !cStat.isComplete
            ? `<div class="pl-missing-tag" style="margin-bottom:8px;">⚠ Profile incomplete — Needs: ${esc(cStat.missing.join(', '))}</div>`
            : '';

        const uniqueTournaments = [...new Set(allPlayerMatches.map(m => m.leagueName).filter(Boolean))].sort();
        const uniqueFormats = [...new Set(allPlayerMatches.map(m => m.format).filter(Boolean))].sort();

        let selTournament = (navOpts?.leagueFilter && uniqueTournaments.includes(navOpts.leagueFilter)) ? navOpts.leagueFilter : 'ALL';
        let selFormat = (navOpts?.formatFilter && uniqueFormats.includes(navOpts.formatFilter)) ? navOpts.formatFilter : 'ALL';

        const body = modal.querySelector('#ppPrevBody');
        body.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;">
                ${badgesHtml}
            </div>
            ${missingHtml}
            ${traits.length ? `<div style="font-size:11.5px;color:#A1A1AA;line-height:1.5;margin-bottom:9px;">${traits.join(' • ')}</div>` : ''}
            ${prof.bio ? `<div class="pl-prev-bio">${esc(prof.bio)}</div>` : ''}

            ${allPlayerMatches.length > 0 ? `
            <div class="pl-prev-filter-row">
                <select id="ppPrevLeagueFilter" class="pl-prev-filter-sel" title="Filter by Tournament">
                    <option value="ALL">All Tournaments</option>
                    ${uniqueTournaments.map((t, idx) => `<option value="${esc(t)}">#${idx + 1} ${esc(t)}</option>`).join('')}
                </select>
                <select id="ppPrevFormatFilter" class="pl-prev-filter-sel" title="Filter by Format" style="flex:0 0 112px;">
                    <option value="ALL">All Formats</option>
                    ${uniqueFormats.map((f, idx) => `<option value="${esc(f)}">#${idx + 1} ${esc(f)}</option>`).join('')}
                </select>
            </div>` : ''}

            <div id="ppPrevDynamicStats"></div>
        `;

        const renderFilteredView = () => {
            const filtered = allPlayerMatches.filter(rm => {
                if (selTournament !== 'ALL' && rm.leagueName !== selTournament) return false;
                if (selFormat !== 'ALL' && rm.format !== selFormat) return false;
                return true;
            });

            const agg = aggregateRecordsStats(filtered);

            const recentCardsHtml = filtered.length > 0
                ? filtered.slice(0, 20).map((rm, idx) => {
                    const batSrDisp = rm.batting
                        ? (rm.batting.b > 0 ? ((Number(rm.batting.r) / Number(rm.batting.b)) * 100).toFixed(1) : '-')
                        : '-';
                    const batLine = rm.batting
                        ? `<div class="pl-recent-stat-row">
                            <span class="pl-recent-tag-bat">BAT</span>
                            <strong>${rm.batting.r}${rm.batting.status === 'not_out' ? '*' : ''}</strong>
                            <span style="color:#A1A1AA;">(${rm.batting.b}b • ${rm.batting.fours}×4, ${rm.batting.sixes}×6 • SR ${batSrDisp})</span>
                           </div>
                           <div style="font-size:9.5px;color:${rm.batting.status === 'not_out' ? '#00C98D' : '#E5C76B'};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(rm.batting.dismissalText || '')}</div>`
                        : '';

                    const bowlBalls = rm.bowling
                        ? ((rm.bowling.balls != null && Number.isFinite(Number(rm.bowling.balls))) ? Number(rm.bowling.balls) : parseOversToBalls(rm.bowling.o))
                        : 0;
                    const bowlOvDisp = formatBallsToOvers(bowlBalls);
                    const bowlEcoDisp = bowlBalls > 0 ? ((Number(rm.bowling.r) / bowlBalls) * 6).toFixed(2) : '-';
                    const bowlLine = rm.bowling
                        ? `<div class="pl-recent-stat-row" style="margin-top:${batLine ? '6px' : '0'};">
                            <span class="pl-recent-tag-bowl">BOWL</span>
                            <strong>${rm.bowling.w}/${rm.bowling.r}</strong>
                            <span style="color:#A1A1AA;">(${bowlOvDisp} ov • M:${rm.bowling.m} • Eco ${bowlEcoDisp})</span>
                           </div>`
                        : '';

                    return `
                        <div class="pl-recent-card" data-open-match="${esc(rm.matchId)}" style="cursor:${rm.matchId ? 'pointer' : 'default'};">
                            <div class="pl-recent-head">
                                <span style="color:#E5C76B;font-weight:900;display:inline-flex;align-items:center;"><span class="filter-seq-badge">#${idx + 1}</span>${esc(rm.team1)} vs ${esc(rm.team2)}</span>
                                <span style="color:#A1A1AA;font-size:9.5px;font-weight:800;">M#${esc(rm.matchNo)} • ${esc(rm.format)}</span>
                            </div>
                            <div style="font-size:9.5px;color:#717784;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc([rm.leagueName, rm.venue].filter(Boolean).join(' • '))}</div>
                            ${batLine}
                            ${bowlLine}
                        </div>
                    `;
                }).join('')
                : `<div style="font-size:11.5px;color:#717784;padding:10px 2px;">Is filter ke liye koi match performance nahi mila.</div>`;

            const dynHost = body.querySelector('#ppPrevDynamicStats');
            if (!dynHost) return;
            const recentSparkBars = filtered.slice(0, 8).reverse().map(rm => {
                const rv = Number(rm.batting?.r);
                const wv = Number(rm.bowling?.w);
                const pct = Number.isFinite(rv) ? Math.max(16, Math.min(100, Math.round((rv / 80) * 100)))
                    : (Number.isFinite(wv) ? Math.max(18, Math.min(100, wv * 25)) : 16);
                return `<span class="cg-pl-form-pill" style="height:${pct}%;" title="${esc(rm.team1)} vs ${esc(rm.team2)}"></span>`;
            }).join('');
            dynHost.innerHTML = `
                ${filtered.length > 1 ? `<div class="cg-viz-card cg-viz-compact" style="margin-bottom:9px;padding:8px 10px;"><div class="cg-viz-head" style="margin-bottom:2px;"><span class="cg-viz-title">RECENT FORM PULSE</span><span class="cg-viz-meta">${filtered.length}M</span></div><div class="cg-pl-form-bar">${recentSparkBars}</div></div>` : ''}
                <div class="pl-prev-stat-grid">
                    <div class="pl-prev-stat-box"><span>MATCHES</span><strong>${agg.matchesCount}</strong></div>
                    <div class="pl-prev-stat-box"><span>RUNS (HS)</span><strong>${agg.batInns > 0 ? agg.runs : '-'} <small>(${agg.hsStr})</small></strong></div>
                    <div class="pl-prev-stat-box"><span>STRIKE RATE</span><strong>${agg.srStr}</strong></div>
                    <div class="pl-prev-stat-box"><span>BAT AVG</span><strong>${agg.batAvgStr}</strong></div>
                    <div class="pl-prev-stat-box"><span>OVERS</span><strong>${agg.bowlInns > 0 ? agg.oversStr : '-'}</strong></div>
                    <div class="pl-prev-stat-box"><span>WKTS (ECO)</span><strong>${agg.bowlInns > 0 ? agg.wkts : '-'} <small>(${agg.ecoStr})</small></strong></div>
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;margin:12px 0 6px;">
                    <span style="font-size:10.5px;font-weight:900;color:#D4AF37;letter-spacing:0.5px;text-transform:uppercase;">📊 Recent Match Performance (${filtered.length})</span>
                    ${filtered.length > 1 ? `<span style="font-size:9.5px;color:#717784;font-weight:700;">← Side Scroll →</span>` : ''}
                </div>
                <div class="pl-recent-scroll">
                    ${recentCardsHtml}
                </div>
            `;

            dynHost.querySelectorAll('[data-open-match]').forEach(cardEl => {
                const mid = cardEl.getAttribute('data-open-match');
                if (!mid) return;
                cardEl.addEventListener('click', () => {
                    if (typeof onOpenMatchPreview === 'function') onOpenMatchPreview(mid);
                });
            });
        };

        const leagueSel = body.querySelector('#ppPrevLeagueFilter');
        const fmtSel = body.querySelector('#ppPrevFormatFilter');
        if (leagueSel) {
            leagueSel.value = selTournament;
            leagueSel.addEventListener('change', (e) => {
                selTournament = e.target.value || 'ALL';
                navUpdateTop?.('playerPreview', { leagueFilter: selTournament });
                renderFilteredView();
            });
        }
        if (fmtSel) {
            fmtSel.value = selFormat;
            fmtSel.addEventListener('change', (e) => {
                selFormat = e.target.value || 'ALL';
                navUpdateTop?.('playerPreview', { formatFilter: selFormat });
                renderFilteredView();
            });
        }

        renderFilteredView();
        if (!navOpts?.fromNav && typeof navPush === 'function') {
            navPush({ type: 'playerPreview', pid: prof.playerId, leagueFilter: selTournament, formatFilter: selFormat });
        } else {
            modal.style.display = 'flex';
            if (!navOpts?.fromNav) pushAppState?.('playerPreviewModal');
        }
    }

    function openEditProfileModal(playerOrId = null) {
        const modal = ensureProfileModalExists();
        const isAdminUser = !!getIsAdmin?.();
        const existingRaw = playerOrId ? findPlayer(playerOrId) : null;
        const existing = existingRaw ? normalizePlayerProfile(existingRaw) : null;
        const pid = existing ? existing.playerId : getNextNumericId();

        const baseTitleText = existing
            ? `Player Profile • ID ${pid}`
            : `Create Player Profile • ID ${pid}`;
        const titleEl = modal.querySelector('#ppModalTitle');
        titleEl.dataset.baseTitle = baseTitleText;
        titleEl.textContent = baseTitleText;
        modal.querySelector('#ppPlayerId').value = String(pid);
        modal.querySelector('#ppName').value = existing?.name || (typeof playerOrId === 'string' && !isValidNumericPlayerId(playerOrId) ? playerOrId : '');
        modal.querySelector('#ppAliases').value = (existing?.aliases || []).join(', ');

        const roleVal = PLAYER_ROLES.includes(existing?.role) ? existing.role : 'Batsman';
        modal.querySelector('#ppRole').value = roleVal;

        // Dynamically build Bowling Type & Bowling Style options strictly matching Role + Pace/Spin!
        const activeBt = populateBowlTypeOptions(modal, roleVal, existing?.bowlType || 'none');
        populateBowlStyleOptions(modal, activeBt, existing?.bowlStyle || '');

        modal.querySelector('#ppBatStyle').value = existing?.batStyle || '';
        modal.querySelector('#ppBatPos').value = existing?.batPos || '';
        modal.querySelector('#ppBowlPhase').value = activeBt === 'none' ? '' : (existing?.bowlPhase || '');
        modal.querySelector('#ppTeam').value = existing?.team || '';
        modal.querySelector('#ppCountry').value = existing?.country || '';
        modal.querySelector('#ppBio').value = existing?.bio || '';

        syncModalBowlingVisibility(modal);
        modal._syncModalVerifiedBadge?.();

        modal.querySelectorAll('input:not(#ppPlayerId), select, textarea').forEach(el => { el.disabled = !isAdminUser; });
        modal.querySelector('#ppSaveBtn').style.display = isAdminUser ? 'block' : 'none';
        if (typeof navPush === 'function') {
            navPush({ type: 'playerProfile', pid });
        } else {
            modal.style.display = 'flex';
            pushAppState?.('playerProfileModal');
        }
    }

    function openProfileModal(playerOrId = null, options = {}) {
        if (options?.edit === true || !playerOrId) {
            return openEditProfileModal(playerOrId);
        }
        const existingRaw = findPlayer(playerOrId);
        if (!existingRaw) {
            return openEditProfileModal(playerOrId);
        }
        const prof = normalizePlayerProfile(existingRaw);
        const cStat = getProfileCompletionStatus(prof);
        if (!cStat.isComplete) {
            return openEditProfileModal(prof.playerId);
        }
        return openPlayerPreviewModal(prof.playerId);
    }

    function render() {
        if (!containerEl) return;
        const isAdminUser = !!getIsAdmin?.();
        const statsMap = computeCareerStatsMap();

        // Compute global incomplete/complete counts across current DB
        let incompleteTotal = 0;
        let completeTotal = 0;
        const completionMap = new Map();
        for (const p of players) {
            const st = getProfileCompletionStatus(p);
            completionMap.set(p.playerId, st);
            if (st.isComplete) completeTotal++;
            else incompleteTotal++;
        }

        const q = searchQuery.trim().toLowerCase();
        let filtered = players.filter(p => {
            if (roleFilter === 'All-Rounder (Faster)') {
                if (p.role !== 'All-Rounder' || p.bowlType !== 'pace') return false;
            } else if (roleFilter === 'All-Rounder (Spinner)') {
                if (p.role !== 'All-Rounder' || p.bowlType !== 'spin') return false;
            } else if (roleFilter === 'Bowler (Faster)') {
                if (p.role !== 'Bowler' || p.bowlType !== 'pace') return false;
            } else if (roleFilter === 'Bowler (Spinner)') {
                if (p.role !== 'Bowler' || p.bowlType !== 'spin') return false;
            } else if (roleFilter !== 'All' && p.role !== roleFilter) {
                return false;
            }

            const cStat = completionMap.get(p.playerId) || getProfileCompletionStatus(p);
            if (profileStatusFilter === 'incomplete_only' && cStat.isComplete) return false;
            if (profileStatusFilter === 'complete_only' && !cStat.isComplete) return false;

            if (!q) return true;
            const hay = `${p.playerId} ${p.name} ${(p.aliases || []).join(' ')} ${p.team} ${p.role} ${p.batStyle} ${p.batPos} ${p.bowlStyle} ${p.bowlPhase} ${p.country} ${p.bio}`.toLowerCase();
            return hay.includes(q);
        });

        // Sort incomplete profiles right to the top when 'incomplete_top' or 'incomplete_only' is active!
        if (profileStatusFilter === 'incomplete_top' || profileStatusFilter === 'incomplete_only') {
            filtered = sortPlayersIncompleteFirst(filtered);
        }

        const activeElId = document.activeElement?.id || null;
        const selPos = document.activeElement?.selectionStart ?? null;

        const listHtml = filtered.length > 0
            ? filtered.slice(0, 250).map((p, idx) => {
                const st = statsMap.get(p.playerId);
                const cStat = completionMap.get(p.playerId) || getProfileCompletionStatus(p);
                const mCnt = st ? st.matches.size : 0;
                const sr = (st && st.balls > 0) ? ((st.runs / st.balls) * 100).toFixed(1) : '-';
                const econ = (st && st.bowlBalls > 0) ? (st.bowlRuns / (st.bowlBalls / 6)).toFixed(2) : '-';
                const badgesHtml = getPlayerBadgeHtml(p);

                const secTraits = [
                    p.batStyle || null,
                    p.batPos || null,
                    (p.bowlType !== 'none' && p.bowlStyle) ? p.bowlStyle : null,
                    (p.bowlType !== 'none' && p.bowlPhase) ? p.bowlPhase : null
                ].filter(Boolean);

                const locParts = [
                    p.team ? `🏏 ${esc(p.team)}` : null,
                    p.country ? `🌍 ${esc(p.country)}` : null
                ].filter(Boolean);

                const missingBanner = !cStat.isComplete
                    ? `<div class="pl-missing-tag">⚠ Needs: ${esc(cStat.missing.join(', '))}</div>`
                    : '';

                const setSignHtml = cStat.isComplete
                    ? `<span class="pl-set-sign" title="Verified Profile">${VERIFIED_BADGE_SVG}</span>`
                    : '';

                return `
                    <div class="pr-saved-item ${cStat.isComplete ? 'is-complete' : 'is-incomplete'}" data-open-pid="${p.playerId}" style="cursor:pointer;">
                        <div class="pr-saved-top" style="align-items:flex-start;flex-wrap:wrap;gap:4px;">
                            <span style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;">
                                <span class="filter-seq-badge">#${idx + 1}</span><span style="display:inline-block;background:rgba(212,175,55,0.15);color:#E5C76B;border:1px solid rgba(212,175,55,0.42);border-radius:6px;padding:1px 6px;font-size:10px;font-weight:900;">ID ${p.playerId}</span>
                                <strong>${esc(p.name)}</strong>${setSignHtml}
                                ${badgesHtml}
                            </span>
                        </div>
                        ${missingBanner}
                        ${secTraits.length ? `<div style="font-size:10px;color:#A1A1AA;margin-top:4px;font-weight:700;">${secTraits.map(t => esc(t)).join(' • ')}</div>` : ''}
                        <div style="font-size:10.5px;color:#A1A1AA;margin-top:4px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
                            <span>${locParts.length ? locParts.join(' • ') : ''}</span>
                            <span style="color:#E5C76B;font-weight:700;">${mCnt}M • ${st?.runs || 0}R (SR ${sr})${(st?.wkts || 0) > 0 || p.role === 'Bowler' || p.role === 'All-Rounder' ? ` • ${st?.wkts || 0}W (Eco ${econ})` : ''}</span>
                        </div>
                        ${mCnt > 0 ? `<div class="cg-pl-meter" aria-hidden="true"><div class="cg-pl-bar-bg"><div class="cg-pl-bar-fill ${(p.role === 'Bowler') ? 'is-bowl' : ''}" style="width:${p.role === 'Bowler' ? Math.max(12, Math.min(100, econ !== '-' ? Math.round((12 - Math.min(12, Number(econ))) / 12 * 100) : 25)) : Math.max(12, Math.min(100, sr !== '-' ? Math.round((Math.min(200, Number(sr)) / 200) * 100) : 25))}%;"></div></div></div>` : ''}
                        ${p.aliases?.length ? `<div style="font-size:9.5px;color:#A1A1AA;margin-top:2px;">Aliases: ${esc(p.aliases.join(', '))}</div>` : ''}
                        ${p.bio ? `<div style="font-size:10px;color:#A1A1AA;margin-top:2px;font-style:italic;">${esc(p.bio)}</div>` : ''}
                    </div>
                `;
            }).join('')
            : `<div class="pr-empty">${players.length === 0 ? 'Abhi koi Player Profile nahi hai. "🔄 Sync All Match IDs" dabaiye ya scorecard save karein — sabhi players ka permanent numeric ID automatically ban jayega!' : (profileStatusFilter === 'incomplete_only' ? '🎉 Sabhi filtered players ka profile complete set hai!' : 'Is filter/search se koi player match nahi hua.')}</div>`;

        containerEl.innerHTML = `
            <div class="pr-card">
                <div class="pr-header-row">
                    <div>
                        <div class="pr-kicker">PERMANENT NUMERIC PLAYER DATABASE</div>
                        <div class="pr-title">👥 Master Player ID & Bio Profiles</div>
                    </div>
                    <span class="pr-badge">${filtered.length !== players.length ? `${filtered.length}/${players.length}` : players.length} PLAYERS</span>
                </div>

                <div class="pr-form-grid-2">
                    <div class="pr-field">
                        <label>Search ID / Name / Team</label>
                        <input type="text" id="plRegSearch" placeholder="e.g. 1001 or Gurbaz..." value="${esc(searchQuery)}">
                    </div>
                    <div class="pr-field">
                        <label>Filter Role</label>
                        <select id="plRegRole">
                            <option value="All" ${roleFilter === 'All' ? 'selected' : ''}>All Roles</option>
                            <option value="Batsman" ${roleFilter === 'Batsman' ? 'selected' : ''}>#1 Batsman</option>
                            <option value="Wicketkeeper Batter" ${roleFilter === 'Wicketkeeper Batter' ? 'selected' : ''}>#2 Wicketkeeper Batter</option>
                            <option value="All-Rounder" ${roleFilter === 'All-Rounder' ? 'selected' : ''}>#3 All-Rounder (All)</option>
                            <option value="All-Rounder (Faster)" ${roleFilter === 'All-Rounder (Faster)' ? 'selected' : ''}>#4 All-Rounder (Faster)</option>
                            <option value="All-Rounder (Spinner)" ${roleFilter === 'All-Rounder (Spinner)' ? 'selected' : ''}>#5 All-Rounder (Spinner)</option>
                            <option value="Bowler" ${roleFilter === 'Bowler' ? 'selected' : ''}>#6 Bowler (All)</option>
                            <option value="Bowler (Faster)" ${roleFilter === 'Bowler (Faster)' ? 'selected' : ''}>#7 Bowler (Faster)</option>
                            <option value="Bowler (Spinner)" ${roleFilter === 'Bowler (Spinner)' ? 'selected' : ''}>#8 Bowler (Spinner)</option>
                        </select>
                    </div>
                </div>

                <div class="pl-status-pills" role="group" aria-label="Profile completion filter">
                    <button type="button" class="pl-status-pill ${profileStatusFilter === 'incomplete_top' ? 'active' : ''}" data-pl-status="incomplete_top">⬆ Incomplete Top</button>
                    <button type="button" class="pl-status-pill is-warn ${profileStatusFilter === 'incomplete_only' ? 'active' : ''}" data-pl-status="incomplete_only">⚠ Incomplete (${incompleteTotal})</button>
                    <button type="button" class="pl-status-pill ${profileStatusFilter === 'complete_only' ? 'active' : ''}" data-pl-status="complete_only">✓ Set (${completeTotal})</button>
                    <button type="button" class="pl-status-pill ${profileStatusFilter === 'all' ? 'active' : ''}" data-pl-status="all">ID Order</button>
                </div>

                ${isAdminUser ? `
                    <div class="pr-actions-row" style="margin-top:9px;">
                        <button type="button" class="pr-btn-primary" id="plSyncAllBtn">🔄 Sync All Match IDs</button>
                        <button type="button" class="pr-btn-secondary" id="plNewPlayerBtn">+ New Profile</button>
                    </div>
                ` : ''}

                <div class="pr-saved-list" style="margin-top:10px;max-height:460px;overflow-y:auto;">
                    ${listHtml}
                </div>
            </div>
        `;

        const sInp = containerEl.querySelector('#plRegSearch');
        const rSel = containerEl.querySelector('#plRegRole');
        if (sInp) sInp.addEventListener('input', (e) => { searchQuery = e.target.value; render(); });
        if (rSel) rSel.addEventListener('change', (e) => { roleFilter = e.target.value; render(); });

        containerEl.querySelectorAll('[data-pl-status]').forEach(btn => {
            btn.addEventListener('click', () => {
                profileStatusFilter = btn.getAttribute('data-pl-status') || 'incomplete_top';
                render();
            });
        });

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

    let unsub = null;
    if (db && collection && onSnapshot) {
        try {
            unsub = onSnapshot(collection(db, 'players'), (snap) => {
                const dedupByPid = new Map();
                strayDocsByPid.clear();

                snap.forEach(d => {
                    const data = d.data() || {};
                    const numId = isValidNumericPlayerId(data.playerId)
                        ? Number(data.playerId)
                        : (isValidNumericPlayerId(d.id) ? Number(d.id) : null);
                    if (!numId) return;

                    const isCanonical = d.id === String(numId);
                    if (!isCanonical) {
                        if (!strayDocsByPid.has(numId)) strayDocsByPid.set(numId, new Set());
                        strayDocsByPid.get(numId).add(d.id);
                    }

                    const normalized = normalizePlayerProfile({ ...data, playerId: numId });
                    normalized._isCanonicalDocId = isCanonical;
                    normalized._rawRole = data.role || '';

                    const prev = dedupByPid.get(numId);
                    dedupByPid.set(numId, prev ? mergeDuplicatePlayerDocs(prev, normalized) : normalized);
                });

                const cloud = [...dedupByPid.values()];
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
        isProfileComplete: (entryOrId) => {
            const p = findPlayer(entryOrId);
            return p ? getProfileCompletionStatus(p).isComplete : false;
        },
        resolvePlayerEntry,
        ensurePlayerProfile,
        propagateProfileToAllMatches,
        syncAllMatchesWithPermanentIds,
        syncRecentMatchesForPlayers,
        openPlayerPreviewModal,
        openEditProfileModal,
        openProfileModal,
        refresh: render,
        destroy: () => { if (typeof unsub === 'function') unsub(); }
    };
}
