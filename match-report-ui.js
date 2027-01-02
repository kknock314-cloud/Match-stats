/**
 * PitchStats Pro V143 — Complete Match Report & Analytics Hub (`match-report-ui.js`)
 *
 * Dedicated Carbon Black + Liquid Glass Match Report Tab combining ALL helpful
 * analytical views using 100% REAL Firestore DB & Player Registry data (zero fake stats):
 *  1. Match Overview & Intel (Win Prob, Pitch, Par, Toss Factor, Live Open-Meteo Weather, Form Guide)
 *  2. Venue Snapshot & Recent Results (Avg 1st/2nd, Highest Total, Last-10 Pace vs Spin, Season Bars, Clickable Venue Results)
 *  3. Key Players to Watch & Headline Duels (Real Direct Dismissals + Verified Style Matchups + Legend)
 *  4. Matchup Grid — Both Teams (Batter vs Top 3 Opp Bowlers: DANGER/CAUTION/FAVORABLE + Real Dism + Key Weakness)
 *  5. Team Analysis — 5 Fronts (Last 5 Matches: Opening #1-2, Middle #3-5, Depth #6+, Pace Bowling, Spin Bowling)
 *  6. Auto League Points Table (Exact ICC NRR with All-Out Rule) + Big Visual Head-to-Head
 *  7. Last 5 Results — Both Sides (Clickable Scorecards)
 *  8. Auto Probable XI (#1–11 with C/WK/Verified Badges) & Latest Match Team Notes
 *  9. The Bottom Line Verdict (Analyst Note + Optional Gemini AI Note + MOM Contenders + Predicted Winner / Key Battle / X-Factor)
 */

import { CricketAIEngine } from './ai-engine.js?v=142';
import { askGeminiCricketAnalyst, hasGeminiApiKey } from './ocr-gemini.js?v=140';

const VERIFIED_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#1d9bf0" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34z"/><path fill="#ffffff" d="M10.54 16.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/></svg>';

const WEATHER_CACHE_KEY = 'pitchstats_weather_cache_v1';

export function createMatchReportHub({
    containerEl,
    getPlayerRegistry,
    getPitchKnowledgeBase,
    onOpenMatchPreview,
    onOpenPlayerProfile
}) {
    if (!containerEl) return { update: () => {} };

    const state = {
        allMatches: [],
        filteredMatches: [],
        activeFilters: {},
        teamA: '',
        teamB: '',
        venue: '',
        tossMode: 'neutral', // 'neutral' | 'teamA_bat1' | 'teamB_bat1'
        matchupSide: 'A',    // 'A' (Team A bat vs Team B bowl) | 'B' (Team B bat vs Team A bowl)
        weather: null,       // { venueKey, city, hours: [...], maxRain, summary, ts }
        weatherLoading: false,
        weatherError: '',
        geminiVerdict: null, // { title, bullets, modelUsed, key }
        geminiBusy: false
    };

    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const escJsArg = (s) => String(s ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;');

    const toNum = (v, fb = 0) => {
        if (v === null || v === undefined || v === '') return fb;
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    };

    const initialsOf = (name) => {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    };

    const matchesLeague = (leagueVal, queryVal) => {
        const q = String(queryVal || '').trim().toLowerCase();
        if (!q) return true;
        const txt = String(leagueVal || '').trim().toLowerCase();
        if (!txt) return false;
        if (txt.includes(q)) return true;
        const acr = txt.split(/[\s\-_/]+/).filter(Boolean).map(w => w[0]).join('');
        return Boolean(acr && acr.includes(q.replace(/[^a-z0-9]/g, '')));
    };

    const parseMatchNoNum = (m) => {
        const n = parseInt(String(m?.matchNo || '').replace(/[^0-9]/g, ''), 10);
        return Number.isFinite(n) ? n : 0;
    };

    const sortChrono = (list) => [...(list || [])].sort((a, b) => {
        const na = parseMatchNoNum(a);
        const nb = parseMatchNoNum(b);
        if (na && nb && na !== nb) return na - nb;
        const ta = Number(a?.createdAt?.seconds ?? a?.createdAt?._seconds ?? 0);
        const tb = Number(b?.createdAt?.seconds ?? b?.createdAt?._seconds ?? 0);
        return ta - tb;
    });

    const oversToBalls = (ovVal) => {
        const raw = toNum(ovVal, 0);
        if (raw <= 0) return 0;
        const whole = Math.floor(raw);
        const rem = Math.round((raw - whole) * 10);
        return whole * 6 + Math.min(5, Math.max(0, rem));
    };

    const formatBallsToOvers = (balls) => {
        const b = Math.max(0, Math.round(balls || 0));
        return `${Math.floor(b / 6)}.${b % 6}`;
    };

    const getFormatMaxOvers = (fmt) => {
        const f = String(fmt || 'T20').toUpperCase();
        if (f === 'ODI') return 50;
        if (f === 'T10') return 10;
        return 20;
    };

    const resolvePlayer = (entry) => {
        const reg = getPlayerRegistry?.();
        if (!reg) return entry;
        return reg.resolvePlayerEntry ? (reg.resolvePlayerEntry(entry) || entry) : entry;
    };

    const getProfileFor = (entryOrName) => {
        const reg = getPlayerRegistry?.();
        if (!reg) return null;
        if (entryOrName && typeof entryOrName === 'object' && entryOrName.playerId && reg.getById) {
            const byId = reg.getById(entryOrName.playerId);
            if (byId) return byId;
        }
        return reg.findPlayer ? reg.findPlayer(entryOrName) : null;
    };

    const isVerifiedPlayer = (entryOrId) => {
        const reg = getPlayerRegistry?.();
        return Boolean(reg?.isProfileComplete?.(entryOrId));
    };

    const getInnPaceSpin = (inn) => {
        if (Array.isArray(inn?.bowlers) && inn.bowlers.length > 0) {
            let p = 0, s = 0;
            inn.bowlers.forEach(rawB => {
                const b = resolvePlayer(rawB);
                const w = toNum(b?.w, 0);
                if (w > 0) {
                    if (b?.bowlType === 'spin') s += w;
                    else p += w;
                }
            });
            return { pace: p, spin: s };
        }
        return { pace: toNum(inn?.pacers, 0), spin: toNum(inn?.spinners, 0) };
    };

    const getOutcome = (m) => {
        const metaType = String(m?.matchResultMeta?.margin_type || '').toLowerCase();
        if (metaType === 'wickets') return 'chase';
        if (metaType === 'runs') return 'bat1st';
        if (metaType === 'tied') return 'tied';
        if (metaType === 'no_result' || metaType === 'abandoned') return 'nr';

        const wLow = String(m?.winner || '').trim().toLowerCase();
        const t1Low = String(m?.team1 || '').trim().toLowerCase();
        const t2Low = String(m?.team2 || '').trim().toLowerCase();

        if (/no\s*result|abandoned/i.test(wLow)) return 'nr';
        if (/pending/i.test(wLow)) return 'pending';
        if (wLow.includes('(super over)')) {
            if (t2Low && wLow.startsWith(t2Low)) return 'chase';
            if (t1Low && wLow.startsWith(t1Low)) return 'bat1st';
            return 'chase';
        }
        if (wLow.includes('(chase)') || /\bwon\s+by\s+\d+\s+w(?:ic)?k/i.test(wLow)) return 'chase';
        if (/\bwon\s+by\s+\d+\s+run/i.test(wLow)) return 'bat1st';
        if (wLow.includes('tied')) return 'tied';
        if (wLow.includes('won')) {
            const m2 = t2Low.length >= 2 && wLow.includes(t2Low);
            const m1 = t1Low.length >= 2 && wLow.includes(t1Low);
            if (m2 && !m1) return 'chase';
            if (m1 && !m2) return 'bat1st';
        }
        const r1 = toNum(m?.inn1?.runs, 0);
        const r2 = toNum(m?.inn2?.runs, 0);
        if (r1 > 0 && r2 > 0) {
            if (r1 > r2) return 'bat1st';
            if (r2 > r1) return 'chase';
            return 'tied';
        }
        return 'pending';
    };

    const getLeaguePool = () => {
        const fmt = state.activeFilters.format || 'All';
        const lg = String(state.activeFilters.league || '').trim();
        return (state.allMatches || []).filter(m => {
            if (fmt && fmt !== 'All' && m.format !== fmt) return false;
            if (lg && !matchesLeague(m.leagueName || '', lg)) return false;
            return true;
        });
    };

    const getLeagueTeams = (pool) => {
        const set = new Set();
        pool.forEach(m => {
            [m.team1, m.team2].forEach(t => {
                const c = String(t || '').trim();
                if (c && c !== '-' && c !== 'Team 1' && c !== 'Team 2') set.add(c);
            });
        });
        return [...set].sort((a, b) => a.localeCompare(b));
    };

    const getLeagueVenues = (pool) => {
        const set = new Set();
        pool.forEach(m => {
            const v = String(m.venue || '').trim();
            if (v && v !== '-' && v !== 'Unknown Venue') set.add(v);
        });
        return [...set].sort((a, b) => a.localeCompare(b));
    };

    const ensureDefaultSelections = (pool) => {
        const teams = getLeagueTeams(pool);
        const venues = getLeagueVenues(pool);
        const teamSet = new Set(teams);

        if (state.teamA && !teamSet.has(state.teamA)) state.teamA = '';
        if (state.teamB && !teamSet.has(state.teamB)) state.teamB = '';

        if ((!state.teamA || !state.teamB) && pool.length > 0) {
            const sorted = sortChrono(pool);
            const latest = sorted[sorted.length - 1];
            const lt1 = String(latest?.team1 || '').trim();
            const lt2 = String(latest?.team2 || '').trim();
            if (!state.teamA && teamSet.has(lt1)) state.teamA = lt1;
            if (!state.teamB && teamSet.has(lt2) && lt2 !== state.teamA) state.teamB = lt2;
            if (!state.teamA && teams[0]) state.teamA = teams[0];
            if (!state.teamB) state.teamB = teams.find(t => t !== state.teamA) || '';
        }

        const filterVenue = String(state.activeFilters.venue || '').trim();
        if (filterVenue) {
            const matchV = venues.find(v => v.toLowerCase().includes(filterVenue.toLowerCase()));
            if (matchV) state.venue = matchV;
        } else if (state.venue && !venues.includes(state.venue)) {
            state.venue = '';
        }
        return { teams, venues };
    };

    // =========================================================================
    // 1. EXACT ICC POINTS TABLE & NET RUN RATE (NRR) ENGINE
    // =========================================================================
    const computePointsTable = (pool) => {
        const map = new Map();
        const ensure = (name) => {
            const key = name.trim().toLowerCase();
            if (!map.has(key)) {
                map.set(key, {
                    name: name.trim(),
                    p: 0, w: 0, l: 0, nr: 0, pts: 0,
                    runsFor: 0, ballsFaced: 0,
                    runsAgainst: 0, ballsBowled: 0
                });
            }
            return map.get(key);
        };

        pool.forEach(m => {
            const t1 = String(m.team1 || '').trim();
            const t2 = String(m.team2 || '').trim();
            if (!t1 || !t2 || t1 === 'Team 1' || t2 === 'Team 2') return;
            const out = getOutcome(m);
            if (out === 'pending') return;

            const row1 = ensure(t1);
            const row2 = ensure(t2);
            row1.p++;
            row2.p++;

            if (out === 'bat1st') {
                row1.w++; row1.pts += 2;
                row2.l++;
            } else if (out === 'chase') {
                row2.w++; row2.pts += 2;
                row1.l++;
            } else {
                row1.nr++; row1.pts += 1;
                row2.nr++; row2.pts += 1;
            }

            // ICC NRR calculation (all-out teams use full quota overs; skip NR games without valid scores)
            if (out === 'bat1st' || out === 'chase' || out === 'tied') {
                const maxBalls = getFormatMaxOvers(m.format) * 6;
                const r1 = toNum(m.inn1?.runs, 0);
                const r2 = toNum(m.inn2?.runs, 0);
                const w1 = toNum(m.inn1?.wkts, 0);
                const w2 = toNum(m.inn2?.wkts, 0);
                const rawB1 = oversToBalls(m.inn1?.overs);
                const rawB2 = oversToBalls(m.inn2?.overs);

                if (r1 > 0 || r2 > 0) {
                    const effB1 = w1 >= 10 ? maxBalls : (rawB1 > 0 ? Math.min(maxBalls, rawB1) : maxBalls);
                    const effB2 = w2 >= 10 ? maxBalls : (rawB2 > 0 ? Math.min(maxBalls, rawB2) : maxBalls);

                    row1.runsFor += r1;
                    row1.ballsFaced += effB1;
                    row1.runsAgainst += r2;
                    row1.ballsBowled += effB2;

                    row2.runsFor += r2;
                    row2.ballsFaced += effB2;
                    row2.runsAgainst += r1;
                    row2.ballsBowled += effB1;
                }
            }
        });

        const rows = [...map.values()].map(r => {
            const ovFor = r.ballsFaced / 6;
            const ovAg = r.ballsBowled / 6;
            const nrr = (ovFor > 0 && ovAg > 0)
                ? ((r.runsFor / ovFor) - (r.runsAgainst / ovAg))
                : 0;
            return { ...r, nrr };
        });

        rows.sort((a, b) => {
            if (b.pts !== a.pts) return b.pts - a.pts;
            if (Math.abs(b.nrr - a.nrr) > 0.0005) return b.nrr - a.nrr;
            return b.w - a.w;
        });
        return rows;
    };

    // =========================================================================
    // 2. TEAM LAST-5 RESULTS, 5-FRONTS STRENGTH & PROBABLE XI EXTRACTORS
    // =========================================================================
    const getTeamMatches = (pool, teamName) => {
        if (!teamName) return [];
        const tLow = teamName.trim().toLowerCase();
        return sortChrono(pool.filter(m =>
            String(m.team1 || '').trim().toLowerCase() === tLow ||
            String(m.team2 || '').trim().toLowerCase() === tLow
        ));
    };

    const summarizeLast5 = (pool, teamName) => {
        const list = getTeamMatches(pool, teamName);
        const recent = list.slice(-5).reverse(); // Most recent first (like PDF!)
        const tLow = String(teamName || '').trim().toLowerCase();

        return recent.map(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const myInn = isT1 ? m.inn1 : m.inn2;
            const oppInn = isT1 ? m.inn2 : m.inn1;
            const oppName = isT1 ? (m.team2 || 'Opp') : (m.team1 || 'Opp');
            const out = getOutcome(m);
            let res = 'T';
            if ((isT1 && out === 'bat1st') || (!isT1 && out === 'chase')) res = 'W';
            else if ((isT1 && out === 'chase') || (!isT1 && out === 'bat1st')) res = 'L';
            else if (out === 'nr' || out === 'pending') res = 'N';

            const myScore = `${myInn?.runs ?? 0}/${myInn?.wkts ?? 0}`;
            const oppScore = `${oppInn?.runs ?? 0}/${oppInn?.wkts ?? 0}`;
            const verb = res === 'W' ? 'beat' : (res === 'L' ? 'lost to' : 'vs');

            return {
                id: m.id || '',
                res,
                oppName,
                matchNo: m.matchNo || '-',
                leagueName: m.leagueName || '',
                venue: m.venue || '',
                line: `${teamName} ${myScore} ${verb} ${oppName} ${oppScore}`,
                winner: m.winner || ''
            };
        });
    };

    const computeFiveFronts = (pool, teamName) => {
        const recent = getTeamMatches(pool, teamName).slice(-5);
        const tLow = String(teamName || '').trim().toLowerCase();

        let openRuns = 0, openBalls = 0, openInns = 0;
        let midRuns = 0, midBalls = 0, midInns = 0;
        let depthRuns = 0, depthInns = 0;
        let paceW = 0, paceR = 0, paceB = 0, paceM = 0;
        let spinW = 0, spinR = 0, spinB = 0, spinM = 0;

        recent.forEach(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const myBatInn = isT1 ? m.inn1 : m.inn2;
            const myBowlInn = isT1 ? m.inn2 : m.inn1;

            const batters = Array.isArray(myBatInn?.batters) ? myBatInn.batters : [];
            if (batters.length > 0) {
                const openers = batters.slice(0, 2);
                const middle = batters.slice(2, 5);
                const lower = batters.slice(5);

                if (openers.length > 0) {
                    openInns++;
                    openers.forEach(b => { openRuns += toNum(b.r, 0); openBalls += toNum(b.b, 0); });
                }
                if (middle.length > 0) {
                    midInns++;
                    middle.forEach(b => { midRuns += toNum(b.r, 0); midBalls += toNum(b.b, 0); });
                }
                if (lower.length > 0) {
                    depthInns++;
                    lower.forEach(b => { depthRuns += toNum(b.r, 0); });
                }
            }

            const bowlers = Array.isArray(myBowlInn?.bowlers) ? myBowlInn.bowlers : [];
            if (bowlers.length > 0) {
                let pUsed = false, sUsed = false;
                bowlers.forEach(rawB => {
                    const b = resolvePlayer(rawB);
                    const bl = oversToBalls(b?.o);
                    const r = toNum(b?.r, 0);
                    const w = toNum(b?.w, 0);
                    if (b?.bowlType === 'spin') {
                        spinW += w; spinR += r; spinB += bl; sUsed = true;
                    } else {
                        paceW += w; paceR += r; paceB += bl; pUsed = true;
                    }
                });
                if (pUsed) paceM++;
                if (sUsed) spinM++;
            } else {
                const ps = getInnPaceSpin(myBowlInn);
                if (ps.pace + ps.spin > 0) {
                    paceW += ps.pace; paceM++;
                    spinW += ps.spin; spinM++;
                }
            }
        });

        const clampPct = (v) => Math.max(15, Math.min(96, Math.round(v)));
        const rateLabel = (pct) => pct >= 66 ? 'Strong' : (pct >= 44 ? 'Avg' : 'Weak');

        const openAvg = openInns > 0 ? openRuns / openInns : null;
        const openSR = openBalls > 0 ? (openRuns / openBalls) * 100 : null;
        const openPct = openAvg !== null ? clampPct((openAvg / 68) * 75 + ((openSR || 125) - 105) * 0.45) : 0;

        const midAvg = midInns > 0 ? midRuns / midInns : null;
        const midSR = midBalls > 0 ? (midRuns / midBalls) * 100 : null;
        const midPct = midAvg !== null ? clampPct((midAvg / 82) * 75 + ((midSR || 125) - 105) * 0.4) : 0;

        const depthAvg = depthInns > 0 ? depthRuns / depthInns : null;
        const depthPct = depthAvg !== null ? clampPct((depthAvg / 42) * 85) : 0;

        const paceWpm = paceM > 0 ? paceW / paceM : null;
        const paceEco = paceB > 0 ? (paceR / paceB) * 6 : null;
        const pacePct = paceWpm !== null ? clampPct((paceWpm / 5.5) * 62 + (paceEco !== null ? Math.max(0, (11.5 - paceEco) * 8.5) : 20)) : 0;

        const spinWpm = spinM > 0 ? spinW / spinM : null;
        const spinEco = spinB > 0 ? (spinR / spinB) * 6 : null;
        const spinPct = spinWpm !== null ? clampPct((spinWpm / 3.5) * 60 + (spinEco !== null ? Math.max(0, (10.5 - spinEco) * 9) : 20)) : 0;

        return {
            sample: recent.length,
            opening: {
                has: openAvg !== null, pct: openPct, tier: openAvg !== null ? rateLabel(openPct) : 'N/A',
                detail: openAvg !== null ? `${openAvg.toFixed(1)} r/m${openSR ? ` • SR ${openSR.toFixed(0)}` : ''}` : 'No bat card'
            },
            middle: {
                has: midAvg !== null, pct: midPct, tier: midAvg !== null ? rateLabel(midPct) : 'N/A',
                detail: midAvg !== null ? `${midAvg.toFixed(1)} r/m${midSR ? ` • SR ${midSR.toFixed(0)}` : ''}` : 'No bat card'
            },
            depth: {
                has: depthAvg !== null, pct: depthPct, tier: depthAvg !== null ? rateLabel(depthPct) : 'N/A',
                detail: depthAvg !== null ? `${depthAvg.toFixed(1)} r/m (#6+)` : 'No lower-order data'
            },
            pace: {
                has: paceWpm !== null, pct: pacePct, tier: paceWpm !== null ? rateLabel(pacePct) : 'N/A',
                detail: paceWpm !== null ? `${paceWpm.toFixed(1)} w/m${paceEco !== null ? ` • Eco ${paceEco.toFixed(1)}` : ''}` : 'No bowl card'
            },
            spin: {
                has: spinWpm !== null, pct: spinPct, tier: spinWpm !== null ? rateLabel(spinPct) : 'N/A',
                detail: spinWpm !== null ? `${spinWpm.toFixed(1)} w/m${spinEco !== null ? ` • Eco ${spinEco.toFixed(1)}` : ''}` : 'No spin card'
            }
        };
    };

    const buildProbableXI = (pool, teamName) => {
        const teamMatches = getTeamMatches(pool, teamName);
        if (teamMatches.length === 0) return { xi: [], lastMatchNotes: [] };
        const tLow = teamName.trim().toLowerCase();

        // Pick latest match that has player cards
        const latestWithCards = [...teamMatches].reverse().find(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const bInn = isT1 ? m.inn1 : m.inn2;
            const bwInn = isT1 ? m.inn2 : m.inn1;
            return (bInn?.batters?.length || 0) > 0 || (bwInn?.bowlers?.length || 0) > 0;
        });

        if (!latestWithCards) return { xi: [], lastMatchNotes: ['Add player scorecards to auto-generate Probable XI.'] };

        const isT1 = String(latestWithCards.team1 || '').trim().toLowerCase() === tLow;
        const bInn = isT1 ? latestWithCards.inn1 : latestWithCards.inn2;
        const bwInn = isT1 ? latestWithCards.inn2 : latestWithCards.inn1;

        const xi = [];
        const seen = new Set();
        const addP = (raw, sourceKind) => {
            if (xi.length >= 11) return;
            const res = resolvePlayer(raw);
            const nm = String(res?.name || '').trim();
            if (!nm || nm === 'Batter' || nm === 'Bowler') return;
            const key = res?.playerId ? `id:${res.playerId}` : `nm:${nm.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);
            const prof = getProfileFor(res);
            xi.push({
                name: prof?.name || nm,
                playerId: prof?.playerId || res?.playerId || null,
                verified: isVerifiedPlayer(prof?.playerId || nm),
                isCaptain: Boolean(raw?.isCaptain),
                isKeeper: Boolean(raw?.isKeeper || prof?.role === 'Wicketkeeper Batter'),
                role: prof?.role || (sourceKind === 'bowl' ? 'Bowler' : 'Batsman'),
                bowlType: prof?.bowlType || (res?.bowlType === 'spin' ? 'spin' : (sourceKind === 'bowl' ? 'pace' : 'none')),
                batStyle: prof?.batStyle || '',
                bowlStyle: prof?.bowlStyle || '',
                bowlPhase: prof?.bowlPhase || '',
                bio: prof?.bio || ''
            });
        };

        (bInn?.batters || []).forEach(b => addP(b, 'bat'));
        (bwInn?.bowlers || []).forEach(bw => addP(bw, 'bowl'));

        // Fill remaining slots up to 11 from prior recent match if team lost <10 wickets
        if (xi.length < 11 && teamMatches.length > 1) {
            for (let i = teamMatches.length - 2; i >= Math.max(0, teamMatches.length - 4); i--) {
                const pm = teamMatches[i];
                if (pm === latestWithCards) continue;
                const pT1 = String(pm.team1 || '').trim().toLowerCase() === tLow;
                const pBat = pT1 ? pm.inn1 : pm.inn2;
                const pBowl = pT1 ? pm.inn2 : pm.inn1;
                (pBat?.batters || []).forEach(b => addP(b, 'bat'));
                (pBowl?.bowlers || []).forEach(bw => addP(bw, 'bowl'));
                if (xi.length >= 11) break;
            }
        }

        // Auto Team Notes from latest match
        const notes = [];
        const battersLatest = (bInn?.batters || []).map(resolvePlayer);
        const topBat = [...battersLatest].sort((a, b) => toNum(b.r, 0) - toNum(a.r, 0))[0];
        if (topBat && toNum(topBat.r, 0) >= 20) {
            notes.push(`${topBat.name} made ${topBat.r}(${topBat.b ?? '-'}) in M#${latestWithCards.matchNo || '-'}.`);
        }
        const bowlersLatest = (bwInn?.bowlers || []).map(resolvePlayer);
        const topBowl = [...bowlersLatest].sort((a, b) => (toNum(b.w, 0) - toNum(a.w, 0)) || (toNum(a.r, 99) - toNum(b.r, 99)))[0];
        if (topBowl && toNum(topBowl.w, 0) >= 1) {
            notes.push(`${topBowl.name} took ${topBowl.w}/${topBowl.r ?? 0} (${topBowl.o ?? '-'} ov) last game.`);
        }
        const pCnt = xi.filter(p => p.bowlType === 'pace').length;
        const sCnt = xi.filter(p => p.bowlType === 'spin').length;
        if (pCnt + sCnt > 0) {
            notes.push(`Probable attack balance: ${pCnt} Pace • ${sCnt} Spin option(s).`);
        }
        return { xi, lastMatchNotes: notes };
    };

    // =========================================================================
    // 3. REAL KEY PLAYERS & DISMISSAL + STYLE MATCHUP ENGINE (ZERO FAKE DATA!)
    // =========================================================================
    const buildTeamPlayerStats = (pool, teamName) => {
        const tLow = String(teamName || '').trim().toLowerCase();
        const stats = new Map();
        const getSlot = (raw) => {
            const res = resolvePlayer(raw);
            const nm = String(res?.name || '').trim();
            if (!nm || nm === 'Batter' || nm === 'Bowler') return null;
            const prof = getProfileFor(res);
            const key = prof?.playerId ? `id:${prof.playerId}` : `nm:${nm.toLowerCase()}`;
            if (!stats.has(key)) {
                stats.set(key, {
                    key,
                    name: prof?.name || nm,
                    playerId: prof?.playerId || res?.playerId || null,
                    verified: isVerifiedPlayer(prof?.playerId || nm),
                    role: prof?.role || '',
                    bowlType: prof?.bowlType || (res?.bowlType === 'spin' ? 'spin' : 'none'),
                    batStyle: prof?.batStyle || '',
                    bowlStyle: prof?.bowlStyle || '',
                    bowlPhase: prof?.bowlPhase || '',
                    bio: prof?.bio || '',
                    batInns: 0, runs: 0, balls: 0, hs: 0, outs: 0,
                    bowlInns: 0, wkts: 0, bowlRuns: 0, bowlBalls: 0,
                    bestW: 0, bestR: 999,
                    dismissedByPace: 0, dismissedBySpin: 0
                });
            }
            return stats.get(key);
        };

        pool.forEach(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const isT2 = String(m.team2 || '').trim().toLowerCase() === tLow;
            if (!isT1 && !isT2) return;
            const myBatInn = isT1 ? m.inn1 : m.inn2;
            const myBowlInn = isT1 ? m.inn2 : m.inn1;

            // Map opp bowlers bowlType for real pace/spin dismissal tracking
            const oppBowlMap = new Map();
            (myBatInn?.bowlers || []).forEach(rawBw => {
                const bw = resolvePlayer(rawBw);
                const bn = String(bw?.name || '').trim().toLowerCase();
                if (bn) oppBowlMap.set(bn, bw?.bowlType === 'spin' ? 'spin' : 'pace');
            });

            (myBatInn?.batters || []).forEach(b => {
                const slot = getSlot(b);
                if (!slot) return;
                const r = toNum(b.r, 0);
                const bl = toNum(b.b, 0);
                slot.batInns++;
                slot.runs += r;
                slot.balls += bl;
                if (r > slot.hs) slot.hs = r;
                if (b.status !== 'not_out' && b.status !== 'retired_hurt') {
                    slot.outs++;
                    const dBy = String(b.dismissedBy || '').trim().toLowerCase();
                    if (dBy) {
                        const bt = oppBowlMap.get(dBy) || [...oppBowlMap.entries()].find(([k]) => k.includes(dBy) || dBy.includes(k))?.[1];
                        if (bt === 'spin') slot.dismissedBySpin++;
                        else if (bt === 'pace') slot.dismissedByPace++;
                    }
                }
            });

            (myBowlInn?.bowlers || []).forEach(rawBw => {
                const bw = resolvePlayer(rawBw);
                const slot = getSlot(bw);
                if (!slot) return;
                const w = toNum(bw.w, 0);
                const r = toNum(bw.r, 0);
                const bl = oversToBalls(bw.o);
                slot.bowlInns++;
                slot.wkts += w;
                slot.bowlRuns += r;
                slot.bowlBalls += bl;
                if (slot.bowlType === 'none') slot.bowlType = bw?.bowlType === 'spin' ? 'spin' : 'pace';
                if (w > slot.bestW || (w === slot.bestW && r < slot.bestR)) {
                    slot.bestW = w; slot.bestR = r;
                }
            });
        });

        const arr = [...stats.values()].map(s => {
            const sr = s.balls > 0 ? (s.runs / s.balls) * 100 : null;
            const avg = s.outs > 0 ? s.runs / s.outs : (s.batInns > 0 ? s.runs : null);
            const econ = s.bowlBalls > 0 ? (s.bowlRuns / s.bowlBalls) * 6 : null;
            const impact = (s.runs * 0.55) + (s.wkts * 18) + (sr && s.runs >= 35 ? (sr - 115) * 0.25 : 0) + (econ !== null && s.bowlBalls >= 12 ? Math.max(0, (9 - econ) * 4) : 0);
            return { ...s, sr, avg, econ, impact };
        });

        arr.sort((a, b) => b.impact - a.impact);
        return { list: arr, byKey: stats };
    };

    /**
     * Scans ALL saved scorecards (full DB) for REAL direct dismissals + matches faced
     * between a specific batter and a specific bowler. ZERO invented runs/balls!
     */
    const buildDirectDismissalIndex = (allMatches) => {
        const index = new Map(); // `${batKey}__${bowlKey}` -> { outs, faced }
        const normKey = (name) => String(name || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ');
        const lastWord = (name) => {
            const parts = normKey(name).split(' ').filter(Boolean);
            return parts.length ? parts[parts.length - 1] : '';
        };

        (allMatches || []).forEach(m => {
            [m.inn1, m.inn2].forEach(inn => {
                const bats = (inn?.batters || []).map(resolvePlayer);
                const bowls = (inn?.bowlers || []).map(resolvePlayer);
                if (!bats.length || !bowls.length) return;

                bats.forEach(b => {
                    const bKey = b?.playerId ? `id:${b.playerId}` : `nm:${normKey(b?.name)}`;
                    const dByRaw = String(b?.dismissedBy || '').trim();
                    const dTxtRaw = String(b?.dismissalText || '').trim();
                    const dByLow = normKey(dByRaw || (dTxtRaw.match(/\bb\s+([a-zA-Z\s'.-]+)$/i)?.[1] || ''));

                    bowls.forEach(bw => {
                        const bwKey = bw?.playerId ? `id:${bw.playerId}` : `nm:${normKey(bw?.name)}`;
                        const pairKey = `${bKey}__${bwKey}`;
                        if (!index.has(pairKey)) index.set(pairKey, { outs: 0, faced: 0 });
                        const rec = index.get(pairKey);
                        rec.faced++;

                        const bwNorm = normKey(bw?.name);
                        const bwLast = lastWord(bw?.name);
                        const dismissedByThis = Boolean(
                            dByLow && (
                                dByLow === bwNorm ||
                                (bwLast.length >= 4 && dByLow.includes(bwLast)) ||
                                (dByLow.length >= 4 && bwNorm.includes(dByLow))
                            )
                        );
                        if (dismissedByThis) rec.outs++;
                    });
                });
            });
        });
        return index;
    };

    const scoreStyleMatchup = (batter, bowler, directRec, bowlerStats) => {
        const outs = directRec?.outs || 0;
        const faced = directRec?.faced || 0;
        const batStyle = String(batter?.batStyle || '').toLowerCase();
        const bowlStyle = String(bowler?.bowlStyle || '').toLowerCase();
        const bowlType = bowler?.bowlType === 'spin' ? 'spin' : 'pace';
        const isLHB = /lhb|left/i.test(batStyle);
        const isRHB = /rhb|right/i.test(batStyle) || !isLHB;

        let score = 0; // positive = bowler advantage (DANGER), negative = batter advantage (FAVORABLE)
        const reasons = [];

        if (outs >= 2) {
            score += 55 + outs * 10;
            reasons.push(`DB: Out ${outs}x in ${faced}m`);
        } else if (outs === 1) {
            score += 32;
            reasons.push(`DB: Out 1/${faced}m`);
        } else if (faced >= 2) {
            score -= 22;
            reasons.push(`DB: 0 outs in ${faced}m`);
        }

        // Authentic Cricket Bowling Matchup Physics (Ball turning/angling AWAY creates edge threat)
        if (bowlType === 'spin') {
            if (isRHB && /leg|wrist|orthodox|left.?arm.*spin|sla/i.test(bowlStyle)) {
                score += 20;
                reasons.push('Turns away (RHB threat)');
            } else if (isLHB && /off|offbreak|off.?spin/i.test(bowlStyle)) {
                score += 22;
                reasons.push('Off-spin vs LHB');
            } else if (isRHB && /off|offbreak/i.test(bowlStyle)) {
                score -= 14;
                reasons.push('Turns into RHB');
            } else if (isLHB && /orthodox|sla|left.?arm/i.test(bowlStyle)) {
                score -= 14;
                reasons.push('Turns into LHB');
            }
        } else {
            if (/left.?arm/i.test(bowlStyle) && isRHB) {
                score += 18;
                reasons.push('LA Pace angle vs RHB');
            } else if (/fast|express/i.test(bowlStyle)) {
                score += 12;
                reasons.push('High-pace seam threat');
            }
        }

        if (bowlerStats?.econ !== null && bowlerStats?.bowlBalls >= 12) {
            if (bowlerStats.econ <= 7.2) { score += 10; reasons.push(`Eco ${bowlerStats.econ.toFixed(2)}`); }
            else if (bowlerStats.econ >= 9.6) { score -= 12; reasons.push(`Eco ${bowlerStats.econ.toFixed(2)}`); }
        }

        let status = 'NEUTRAL';
        if (score >= 28) status = 'DANGER';
        else if (score >= 12) status = 'CAUTION';
        else if (score <= -10) status = 'FAVORABLE';

        const metricText = faced > 0
            ? `Out ${outs}/${faced}m`
            : (bowlerStats?.econ != null ? `Eco ${bowlerStats.econ.toFixed(1)}` : (bowlType === 'spin' ? 'Spin' : 'Pace'));

        return {
            bowlerName: bowler.name,
            bowlerId: bowler.playerId,
            bowlerStyle: bowler.bowlStyle || (bowlType === 'spin' ? 'Spinner' : 'Faster'),
            status,
            score,
            outs,
            faced,
            metricText,
            reason: reasons[0] || (bowlType === 'spin' ? 'Spin matchup' : 'Pace matchup')
        };
    };

    const buildMatchupGridForSide = (battersXI, oppBowlersXI, oppStatsMap, batStatsMap, directIndex) => {
        const activeBatters = battersXI.slice(0, 8);
        const oppBowlers = oppBowlersXI.filter(p => p.bowlType === 'pace' || p.bowlType === 'spin' || p.role === 'Bowler' || p.role === 'All-Rounder');
        const bowlPool = oppBowlers.length > 0 ? oppBowlers : oppBowlersXI.slice(-5);

        return activeBatters.map(bat => {
            const bKey = bat.playerId ? `id:${bat.playerId}` : `nm:${String(bat.name || '').toLowerCase()}`;
            const bStat = batStatsMap.get(bKey);
            const scored = bowlPool.map(bw => {
                const bwKey = bw.playerId ? `id:${bw.playerId}` : `nm:${String(bw.name || '').toLowerCase()}`;
                const pair = directIndex.get(`${bKey}__${bwKey}`);
                const bwStat = oppStatsMap.get(bwKey);
                return scoreStyleMatchup(bat, bw, pair, bwStat);
            });

            scored.sort((a, b) => b.score - a.score);
            const topThreat = scored[0] || null;
            const midThreat = scored.length > 2 ? scored[Math.floor(scored.length / 2)] : (scored[1] || null);
            const bestHit = scored.length > 1 ? scored[scored.length - 1] : null;
            const picked = [];
            const seenBw = new Set();
            [topThreat, midThreat, bestHit].forEach(x => {
                if (x && !seenBw.has(x.bowlerName)) {
                    seenBw.add(x.bowlerName);
                    picked.push(x);
                }
            });

            let weakness = bat.bio ? bat.bio.slice(0, 56) : '';
            if (!weakness && bStat) {
                if (bStat.dismissedByPace > bStat.dismissedBySpin && bStat.dismissedByPace > 0) {
                    weakness = `DB: Dismissed ${bStat.dismissedByPace}x by Pace vs ${bStat.dismissedBySpin}x Spin`;
                } else if (bStat.dismissedBySpin > bStat.dismissedByPace && bStat.dismissedBySpin > 0) {
                    weakness = `DB: Dismissed ${bStat.dismissedBySpin}x by Spin vs ${bStat.dismissedByPace}x Pace`;
                }
            }
            if (!weakness) {
                weakness = /lhb|left/i.test(bat.batStyle || '') ? 'Style Watch: Off-spin & across-seam' : 'Style Watch: Leg-spin / LA Pace away angle';
            }

            return {
                batter: bat,
                batStat: bStat,
                matchups: picked,
                weakness
            };
        });
    };

    // =========================================================================
    // 4. FREE LIVE OPEN-METEO WEATHER FETCHER (ZERO API KEY, OPTIONAL)
    // =========================================================================
    const loadCachedWeather = (venueKey) => {
        try {
            const raw = JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) || '{}');
            const hit = raw[venueKey];
            if (hit && (Date.now() - hit.ts) < 30 * 60 * 1000) return hit;
        } catch (e) {}
        return null;
    };

    const saveCachedWeather = (venueKey, payload) => {
        try {
            const raw = JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) || '{}');
            raw[venueKey] = payload;
            localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(raw));
        } catch (e) {}
    };

    const extractCityHint = (venueStr) => {
        const clean = String(venueStr || '').trim();
        if (!clean) return '';
        const known = {
            'optus': 'Perth', 'waca': 'Perth', 'scg': 'Sydney', 'sydney showground': 'Sydney',
            'mcg': 'Melbourne', 'marvel': 'Melbourne', 'docklands': 'Melbourne',
            'gabba': 'Brisbane', 'adelaide oval': 'Adelaide', 'bellerive': 'Hobart', 'ninja': 'Hobart',
            'wankhede': 'Mumbai', 'chinnaswamy': 'Bengaluru', 'chepauk': 'Chennai', 'eden gardens': 'Kolkata',
            'narendra modi': 'Ahmedabad', 'arun jaitley': 'Delhi', 'ekana': 'Lucknow', 'uppal': 'Hyderabad',
            'dubai': 'Dubai', 'sharjah': 'Sharjah', 'abu dhabi': 'Abu Dhabi', 'zayed': 'Abu Dhabi',
            'lords': 'London', 'oval': 'London', 'old trafford': 'Manchester', 'edgbaston': 'Birmingham'
        };
        const low = clean.toLowerCase();
        for (const [k, city] of Object.entries(known)) {
            if (low.includes(k)) return city;
        }
        return clean.replace(/\b(stadium|cricket|ground|oval|arena|park|international)\b/gi, '').trim() || clean;
    };

    const fetchLiveWeather = async (venueName) => {
        const query = extractCityHint(venueName);
        if (!query) {
            state.weatherError = 'Select a venue first.';
            render();
            return;
        }
        const key = query.toLowerCase();
        const cached = loadCachedWeather(key);
        if (cached) {
            state.weather = cached;
            state.weatherError = '';
            render();
            return;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            state.weatherError = 'Device offline — weather needs internet.';
            render();
            return;
        }

        state.weatherLoading = true;
        state.weatherError = '';
        render();

        try {
            const gResp = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`);
            if (!gResp.ok) throw new Error('Geocoding failed');
            const gData = await gResp.json();
            const loc = gData?.results?.[0];
            if (!loc) throw new Error(`City not found for "${query}"`);

            const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&hourly=temperature_2m,relative_humidity_2m,precipitation_probability&forecast_days=2&timezone=auto`;
            const wResp = await fetch(wUrl);
            if (!wResp.ok) throw new Error('Forecast failed');
            const wData = await wResp.json();

            const times = wData?.hourly?.time || [];
            const temps = wData?.hourly?.temperature_2m || [];
            const hums = wData?.hourly?.relative_humidity_2m || [];
            const rains = wData?.hourly?.precipitation_probability || [];

            const nowHour = new Date().getHours();
            const startIdx = Math.max(0, Math.min(times.length - 4, nowHour));
            const hours = [];
            let maxRain = 0;
            for (let i = startIdx; i < Math.min(times.length, startIdx + 4); i++) {
                const tStr = String(times[i] || '').slice(11, 16);
                const rain = Math.round(toNum(rains[i], 0));
                if (rain > maxRain) maxRain = rain;
                hours.push({
                    time: tStr || `+${i - startIdx}h`,
                    temp: Math.round(toNum(temps[i], 0)),
                    hum: Math.round(toNum(hums[i], 0)),
                    rain
                });
            }

            const payload = {
                venueKey: key,
                city: `${loc.name}${loc.country_code ? `, ${loc.country_code}` : ''}`,
                hours,
                maxRain,
                summary: maxRain >= 60 ? 'Showers likely — DLS/shortened game risk' : (maxRain >= 25 ? 'Passing clouds / light shower chance' : 'Clear playing conditions expected'),
                ts: Date.now()
            };
            saveCachedWeather(key, payload);
            state.weather = payload;
        } catch (err) {
            state.weatherError = err?.message || 'Weather unavailable';
        } finally {
            state.weatherLoading = false;
            render();
        }
    };

    // =========================================================================
    // 5. MAIN RENDERER (CARBON BLACK + LIQUID GLASS REPORT HUB)
    // =========================================================================
    const playerClickAttr = (p) => {
        const arg = p?.playerId ? p.playerId : `'${escJsArg(p?.name || '')}'`;
        return `data-mr-player="${esc(String(p?.playerId || p?.name || ''))}" title="Open Player Profile" style="cursor:pointer;"`;
    };

    function render() {
        try {
            const pool = getLeaguePool();
            const { teams, venues } = ensureDefaultSelections(pool);
            const scopeLabel = [
                state.activeFilters.league || 'All Leagues',
                state.activeFilters.format && state.activeFilters.format !== 'All' ? state.activeFilters.format : 'All Formats'
            ].join(' • ');

            if (pool.length === 0) {
                containerEl.innerHTML = `
                    <div class="ai-card" style="padding:16px;">
                        <div class="ai-kicker">MATCH REPORT HUB</div>
                        <div style="margin-top:6px;font-size:12.5px;color:#A1A1AA;">Is filter mein abhi koi saved match nahi hai. Filter clear karein ya scorecards add karein.</div>
                    </div>`;
                return;
            }

            const venuePool = state.venue
                ? pool.filter(m => String(m.venue || '').trim().toLowerCase() === state.venue.toLowerCase())
                : pool;
            const activeVenueSlice = venuePool.length > 0 ? venuePool : pool;

            // Reuse rebuilt V142 CricketAIEngine for exact synced math (zero drift!)
            const analysis = CricketAIEngine.runFullAnalysis({
                allMatches: pool,
                scopedMatches: activeVenueSlice,
                context: {
                    league: state.activeFilters.league || '',
                    format: state.activeFilters.format || 'All',
                    venue: state.venue || '',
                    teamA: state.teamA,
                    teamB: state.teamB,
                    tossMode: state.tossMode
                }
            });

            const pointsRows = computePointsTable(pool);
            const last5A = summarizeLast5(pool, state.teamA);
            const last5B = summarizeLast5(pool, state.teamB);
            const frontsA = computeFiveFronts(pool, state.teamA);
            const frontsB = computeFiveFronts(pool, state.teamB);
            const probA = buildProbableXI(pool, state.teamA);
            const probB = buildProbableXI(pool, state.teamB);
            const pStatsA = buildTeamPlayerStats(pool, state.teamA);
            const pStatsB = buildTeamPlayerStats(pool, state.teamB);
            const directIdx = buildDirectDismissalIndex(state.allMatches);
            const gridA = buildMatchupGridForSide(probA.xi, probB.xi, pStatsB.byKey, pStatsA.byKey, directIdx);
            const gridB = buildMatchupGridForSide(probB.xi, probA.xi, pStatsA.byKey, pStatsB.byKey, directIdx);

            // Headline Duels (top 4 DANGER/CAUTION battles across both sides)
            const allDuels = [];
            gridA.forEach(row => {
                const top = row.matchups[0];
                if (top) allDuels.push({ ...top, batterName: row.batter.name, batterId: row.batter.playerId, batTeam: state.teamA, bowlTeam: state.teamB });
            });
            gridB.forEach(row => {
                const top = row.matchups[0];
                if (top) allDuels.push({ ...top, batterName: row.batter.name, batterId: row.batter.playerId, batTeam: state.teamB, bowlTeam: state.teamA });
            });
            allDuels.sort((a, b) => b.score - a.score);
            const headlineDuels = allDuels.slice(0, 4);

            // Venue Snapshot (Last 10 at venue/league + Highest Total + Recent Results)
            const chronoVenue = sortChrono(activeVenueSlice);
            const last10Venue = chronoVenue.slice(-10);
            let vPace10 = 0, vSpin10 = 0;
            last10Venue.forEach(m => {
                const ps1 = getInnPaceSpin(m.inn1);
                const ps2 = getInnPaceSpin(m.inn2);
                vPace10 += ps1.pace + ps2.pace;
                vSpin10 += ps1.spin + ps2.spin;
            });
            const vTotPS10 = vPace10 + vSpin10;
            const vPacePct10 = vTotPS10 > 0 ? Math.round((vPace10 / vTotPS10) * 100) : 50;
            const vSpinPct10 = vTotPS10 > 0 ? (100 - vPacePct10) : 50;

            let highestMatch = null, highestScore = -1, highestWkts = 0;
            activeVenueSlice.forEach(m => {
                [m.inn1, m.inn2].forEach(inn => {
                    const r = toNum(inn?.runs, 0);
                    if (r > highestScore) {
                        highestScore = r;
                        highestWkts = toNum(inn?.wkts, 0);
                        highestMatch = `${m.team1 || 'T1'} vs ${m.team2 || 'T2'}`;
                    }
                });
            });

            const recentVenueResults = chronoVenue.slice(-5).reverse();

            // Pitch Knowledge Base note for selected venue
            const kb = getPitchKnowledgeBase?.();
            const kbGround = state.venue && kb?.grounds
                ? kb.grounds.find(g => String(g.groundName || '').toLowerCase().includes(state.venue.toLowerCase()) || state.venue.toLowerCase().includes(String(g.groundName || '').toLowerCase()))
                : null;
            const pitchSummaryText = kbGround?.characterSummary
                || `${analysis.pitch.expectedConditions} • ${analysis.pitch.bowlingBiasLabel}`;

            // Win Prob & Verdict picks
            const wp = analysis.winProbability;
            const tc = analysis.teams;
            const probPctA = wp?.available ? Math.round(wp.probA) : 50;
            const probPctB = wp?.available ? Math.round(wp.probB) : 50;
            const favTeam = probPctA >= probPctB ? (wp?.labelA || state.teamA || 'Team A') : (wp?.labelB || state.teamB || 'Team B');
            const favPct = Math.max(probPctA, probPctB);
            const keyBattle = headlineDuels[0] || null;
            const momA = pStatsA.list[0] || null;
            const momB = pStatsB.list[0] || null;
            const xFactor = [...pStatsA.list, ...pStatsB.list].sort((a, b) => (b.wkts * 22 + b.runs * 0.4) - (a.wkts * 22 + a.runs * 0.4))[0] || null;

            const weatherKey = extractCityHint(state.venue || '').toLowerCase();
            const activeWeather = (state.weather && state.weather.venueKey === weatherKey) ? state.weather : null;

            const teamOpts = (sel) => `<option value="">-- Select Team --</option>` +
                teams.map((t, i) => `<option value="${esc(t)}" ${t === sel ? 'selected' : ''}>#${i + 1} ${esc(t)}</option>`).join('');
            const venueOpts = `<option value="">All Venues (${pool.length}m)</option>` +
                venues.map((v, i) => `<option value="${esc(v)}" ${v === state.venue ? 'selected' : ''}>#${i + 1} ${esc(v)}</option>`).join('');

            const frontRowHtml = (label, fA, fB) => `
                <div class="mr-front-row">
                    <div class="mr-front-top">
                        <span class="mr-tier is-${fA.tier.toLowerCase()}">${fA.tier}</span>
                        <span class="mr-front-lbl">${label}</span>
                        <span class="mr-tier is-${fB.tier.toLowerCase()}">${fB.tier}</span>
                    </div>
                    <div class="mr-front-bars">
                        <div class="mr-bar-track left"><div class="mr-bar-fill is-gold" style="width:${fA.pct}%;"></div></div>
                        <div class="mr-bar-track right"><div class="mr-bar-fill is-blue" style="width:${fB.pct}%;"></div></div>
                    </div>
                    <div class="mr-front-sub">
                        <span>${esc(fA.detail)}</span>
                        <span>${esc(fB.detail)}</span>
                    </div>
                </div>`;

            const renderKeyPlayerCard = (p) => {
                const statLine = p.wkts >= 2 && p.wkts * 18 >= p.runs * 0.65
                    ? `${p.wkts} wkts • Eco ${p.econ !== null ? p.econ.toFixed(2) : '-'} (Best ${p.bestW}/${p.bestR})`
                    : `${p.runs} runs (${p.batInns}i • SR ${p.sr !== null ? p.sr.toFixed(0) : '-'} • HS ${p.hs})`;
                return `
                    <div class="mr-kp-item" ${playerClickAttr(p)}>
                        <div class="mr-avatar">${esc(initialsOf(p.name))}</div>
                        <div style="min-width:0;flex:1;">
                            <div class="mr-kp-name"><span>${esc(p.name)}</span>${p.verified ? `<span class="pl-set-sign is-sm">${VERIFIED_SVG}</span>` : ''}</div>
                            <div class="mr-kp-stat">${esc(statLine)}</div>
                        </div>
                    </div>`;
            };

            const activeGrid = state.matchupSide === 'B' ? gridB : gridA;
            const activeGridTitle = state.matchupSide === 'B'
                ? `${state.teamB || 'Team B'} Batters vs ${state.teamA || 'Team A'} Bowlers`
                : `${state.teamA || 'Team A'} Batters vs ${state.teamB || 'Team B'} Bowlers`;

            const xiListHtml = (teamName, xiObj) => `
                <div class="mr-xi-col">
                    <div class="mr-xi-head">${esc(teamName || 'Team')} (${xiObj.xi.length})</div>
                    ${xiObj.xi.length > 0 ? xiObj.xi.map((p, idx) => `
                        <div class="mr-xi-row" ${playerClickAttr(p)}>
                            <span class="mr-xi-num">${idx + 1}</span>
                            <span class="mr-xi-name">${esc(p.name)}${p.verified ? `<span class="pl-set-sign is-sm">${VERIFIED_SVG}</span>` : ''}</span>
                            <span class="mr-xi-tags">
                                ${p.isCaptain ? '<em class="mr-tag-c">C</em>' : ''}
                                ${p.isKeeper ? '<em class="mr-tag-wk">WK</em>' : ''}
                                ${p.bowlType === 'spin' ? '<em class="mr-tag-spin">S</em>' : (p.bowlType === 'pace' ? '<em class="mr-tag-pace">P</em>' : '')}
                            </span>
                        </div>
                    `).join('') : '<div class="ai-empty-mini">Save player scorecards to auto-fill XI.</div>'}
                    ${xiObj.lastMatchNotes.length ? `<div class="mr-xi-notes">${xiObj.lastMatchNotes.map(n => `<div>• ${esc(n)}</div>`).join('')}</div>` : ''}
                </div>`;

            const last5ColHtml = (teamName, items) => `
                <div class="mr-l5-col">
                    <div class="mr-l5-head">
                        <strong>${esc(teamName || 'Team')}</strong>
                        <div class="mr-l5-pills">${items.map(x => `<span class="ai-fbadge ai-fb-${x.res.toLowerCase()}">${x.res}</span>`).join('')}</div>
                    </div>
                    ${items.length > 0 ? items.map((x, idx) => `
                        <div class="mr-l5-card" data-mr-match="${esc(x.id)}">
                            <div class="mr-l5-top">
                                <span class="ai-fbadge ai-fb-${x.res.toLowerCase()}">${x.res}</span>
                                <span class="mr-l5-opp">vs ${esc(x.oppName)}</span>
                                <span class="ai-muted" style="font-size:9px;">M#${esc(x.matchNo)}</span>
                            </div>
                            <div class="mr-l5-score">${esc(x.line)}</div>
                        </div>
                    `).join('') : '<div class="ai-empty-mini">No recent matches.</div>'}
                </div>`;

            const currentVerdictKey = `${state.teamA}|${state.teamB}|${state.venue}|${state.tossMode}|${scopeLabel}`;
            const activeGeminiVerdict = (state.geminiVerdict && state.geminiVerdict.key === currentVerdictKey) ? state.geminiVerdict : null;

            containerEl.innerHTML = `
            <div class="mr-hub">
                <!-- 0. COVER & FIXTURE SELECTOR -->
                <section class="ai-card mr-cover-card">
                    <div class="mr-cover-top">
                        <div>
                            <div class="ai-kicker">PITCHSTATS MATCH REPORT HUB</div>
                            <div class="mr-fixture-title">${esc(state.teamA || 'Team A')} <span class="mr-vs">VS</span> ${esc(state.teamB || 'Team B')}</div>
                            <div class="mr-cover-sub">${esc(scopeLabel)} • ${esc(state.venue || 'All League Venues')} (${activeVenueSlice.length}m)</div>
                        </div>
                        <button type="button" class="mr-swap-btn" id="mrSwapTeamsBtn" title="Swap Team A & Team B">⇄</button>
                    </div>

                    <div class="mr-sel-grid">
                        <div class="ai-field"><label>Team A</label><select id="mrTeamA">${teamOpts(state.teamA)}</select></div>
                        <div class="ai-field"><label>Team B</label><select id="mrTeamB">${teamOpts(state.teamB)}</select></div>
                    </div>
                    <div class="mr-sel-row2">
                        <div class="ai-field" style="flex:1;"><label>Venue Snapshot</label><select id="mrVenueSel">${venueOpts}</select></div>
                    </div>
                    <div class="ai-toss-row" style="margin-top:8px;">
                        <span class="ai-toss-lbl">Toss:</span>
                        <div class="ai-seg-mini">
                            <button type="button" class="ai-toss-btn ${state.tossMode === 'neutral' ? 'active' : ''}" data-mr-toss="neutral">Pre-Toss</button>
                            <button type="button" class="ai-toss-btn ${state.tossMode === 'teamA_bat1' ? 'active' : ''}" data-mr-toss="teamA_bat1">${esc(state.teamA || 'A')} Bat 1st</button>
                            <button type="button" class="ai-toss-btn ${state.tossMode === 'teamB_bat1' ? 'active' : ''}" data-mr-toss="teamB_bat1">${esc(state.teamB || 'B')} Bat 1st</button>
                        </div>
                    </div>

                    <!-- Quick Jump Pills -->
                    <div class="mr-jump-pills">
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecOverview">Overview</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecVenue">Venue</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecKeyPlayers">Key Players</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecMatchups">Matchups</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecFronts">5 Fronts</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecPoints">Points & H2H</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecLast5">Last 5</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecXI">Probable XI</button>
                        <button type="button" class="mr-jump-btn" data-mr-jump="mrSecVerdict">Verdict</button>
                    </div>
                </section>

                <!-- 1. MATCH OVERVIEW & INTEL (PDF Page 2) -->
                <section class="ai-card mr-sec" id="mrSecOverview">
                    <div class="mr-sec-head"><span class="mr-sec-num">01</span><strong>Match Overview & Intel</strong><span class="mr-sec-tag">LIVE DB</span></div>

                    <div class="mr-prob-box">
                        <div class="mr-prob-labels">
                            <span><strong class="gold">${esc(wp?.labelA || state.teamA || 'Team A')}</strong> <b>${probPctA}%</b></span>
                            <span><b>${probPctB}%</b> <strong class="cyan">${esc(wp?.labelB || state.teamB || 'Team B')}</strong></span>
                        </div>
                        <div class="cg-split-track">
                            <div class="cg-split-fill is-gold" style="width:${probPctA}%;"></div>
                            <div class="cg-split-fill is-blue" style="width:${probPctB}%;"></div>
                        </div>
                    </div>

                    <div class="mr-intel-grid">
                        <div class="mr-mini-box">
                            <span class="mr-mini-lbl">PAR 1ST INNINGS</span>
                            <strong class="gold">${analysis.venue.parScore ?? '-'}</strong>
                            <small>1st Avg ${analysis.venue.avg1st ?? '-'} • 2nd ${analysis.venue.avg2nd ?? '-'}</small>
                        </div>
                        <div class="mr-mini-box">
                            <span class="mr-mini-lbl">TOSS FACTOR</span>
                            <strong class="emerald">${(analysis.venue.chaseWinPct ?? 50) >= 52 ? 'Bowl First' : ((analysis.venue.bat1stWinPct ?? 50) >= 54 ? 'Bat First' : 'Balanced')}</strong>
                            <small>Bat 1st ${analysis.venue.bat1stWinPct ?? '-'}% • Chase ${analysis.venue.chaseWinPct ?? '-'}%</small>
                        </div>
                        <div class="mr-mini-box full">
                            <span class="mr-mini-lbl">PITCH & CONDITIONS</span>
                            <div style="font-size:11.5px;color:#F5F5F5;font-weight:700;margin-top:2px;">${esc(pitchSummaryText)}</div>
                        </div>
                        <div class="mr-mini-box full">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                                <span class="mr-mini-lbl">MATCH-DAY WEATHER ${activeWeather ? `(${esc(activeWeather.city)})` : ''}</span>
                                <button type="button" class="ocr-fix-btn is-sky" id="mrFetchWeatherBtn" ${state.weatherLoading ? 'disabled' : ''}>${state.weatherLoading ? 'Loading...' : (activeWeather ? '↻ Refresh' : '🌦️ Fetch Live')}</button>
                            </div>
                            ${activeWeather ? `
                                <div class="mr-weather-row">
                                    ${activeWeather.hours.map(h => `
                                        <div class="mr-w-pill">
                                            <span>${esc(h.time)}</span>
                                            <strong>${h.temp}°C</strong>
                                            <em>💧${h.rain}%</em>
                                        </div>`).join('')}
                                </div>
                                <small style="display:block;margin-top:5px;">${esc(activeWeather.summary)} • Max Rain ${activeWeather.maxRain}%</small>
                            ` : `<small style="display:block;margin-top:3px;">${esc(state.weatherError || (state.venue ? `Tap "Fetch Live" for real-time ${state.venue} weather (Free Open-Meteo).` : 'Select a Venue above to fetch live hourly weather & rain %.'))}</small>`}
                        </div>
                    </div>

                    <div class="mr-form-guide">
                        <div class="mr-fg-box">
                            <strong>${esc(state.teamA || 'Team A')}</strong>
                            <span>${last5A.filter(x => x.res === 'W').length}W in last ${last5A.length} • ${esc(last5A[0]?.line || 'No recent match')}</span>
                        </div>
                        <div class="mr-fg-box">
                            <strong>${esc(state.teamB || 'Team B')}</strong>
                            <span>${last5B.filter(x => x.res === 'W').length}W in last ${last5B.length} • ${esc(last5B[0]?.line || 'No recent match')}</span>
                        </div>
                    </div>
                </section>

                <!-- 2. VENUE SNAPSHOT & RECENT RESULTS (PDF Page 3) -->
                <section class="ai-card mr-sec" id="mrSecVenue">
                    <div class="mr-sec-head"><span class="mr-sec-num">02</span><strong>Venue Snapshot & Form</strong><span class="mr-sec-tag">${activeVenueSlice.length}M</span></div>
                    <div class="mr-kpi-4">
                        <div class="mr-mini-box"><span class="mr-mini-lbl">AVG 1ST</span><strong class="gold">${analysis.venue.avg1st ?? '-'}</strong><small>2nd: ${analysis.venue.avg2nd ?? '-'}</small></div>
                        <div class="mr-mini-box"><span class="mr-mini-lbl">HIGHEST</span><strong class="emerald">${highestScore > 0 ? `${highestScore}/${highestWkts}` : '-'}</strong><small>${esc(highestMatch || '-')}</small></div>
                        <div class="mr-mini-box"><span class="mr-mini-lbl">PACE (L10)</span><strong class="cyan">${vPace10}</strong><small>${vPacePct10}% wkts</small></div>
                        <div class="mr-mini-box"><span class="mr-mini-lbl">SPIN (L10)</span><strong class="gold">${vSpin10}</strong><small>${vSpinPct10}% wkts</small></div>
                    </div>

                    <div style="margin-top:9px;">
                        <div class="cg-viz-head" style="margin-bottom:5px;">
                            <span class="cg-viz-title">PACE VS SPIN WICKETS (LAST ${last10Venue.length})</span>
                            <span class="cg-viz-meta">${vPacePct10}% Pace • ${vSpinPct10}% Spin</span>
                        </div>
                        <div class="cg-split-track is-slim">
                            <div class="cg-split-fill is-blue" style="width:${vPacePct10}%;"></div>
                            <div class="cg-split-fill is-gold" style="width:${vSpinPct10}%;"></div>
                        </div>
                    </div>

                    ${tc?.available ? `
                    <div style="margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,0.08);">
                        <div class="cg-viz-head" style="margin-bottom:6px;">
                            <span class="cg-viz-title">SEASON AVG SCORE COMPARISON</span>
                            <span class="cg-viz-meta">${esc(state.teamA)} vs ${esc(state.teamB)}</span>
                        </div>
                        <div class="mr-season-bars">
                            <div class="mr-sbar-row">
                                <span>${esc(tc.teamA.name)}</span>
                                <div class="mr-bar-track"><div class="mr-bar-fill is-gold" style="width:${Math.min(100, Math.round(((tc.teamA.avgBat || 0) / 220) * 100))}%;"></div></div>
                                <strong>${tc.teamA.avgBat ?? '-'}</strong>
                            </div>
                            <div class="mr-sbar-row">
                                <span>${esc(tc.teamB.name)}</span>
                                <div class="mr-bar-track"><div class="mr-bar-fill is-blue" style="width:${Math.min(100, Math.round(((tc.teamB.avgBat || 0) / 220) * 100))}%;"></div></div>
                                <strong>${tc.teamB.avgBat ?? '-'}</strong>
                            </div>
                        </div>
                    </div>` : ''}

                    <div style="margin-top:10px;">
                        <div class="ai-sub-h">Recent Results — ${esc(state.venue || scopeLabel)}</div>
                        <div class="mr-res-list">
                            ${recentVenueResults.map((m, idx) => `
                                <div class="mr-res-row" data-mr-match="${esc(m.id || '')}">
                                    <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;">
                                        <span><span class="filter-seq-badge">#${idx + 1}</span><strong>${esc(m.team1)} ${m.inn1?.runs ?? 0}/${m.inn1?.wkts ?? 0}</strong> vs <strong>${esc(m.team2)} ${m.inn2?.runs ?? 0}/${m.inn2?.wkts ?? 0}</strong></span>
                                        <span class="ai-muted" style="font-size:9px;flex-shrink:0;">M#${esc(m.matchNo || '-')}</span>
                                    </div>
                                    <div style="font-size:10px;color:#E5C76B;margin-top:2px;">🏆 ${esc(m.winner || 'Result Decided')} • <span style="color:#717784;">${esc(m.venue || '')}</span></div>
                                </div>`).join('')}
                        </div>
                    </div>
                </section>

                <!-- 3. KEY PLAYERS TO WATCH & HEADLINE DUELS (PDF Page 4) -->
                <section class="ai-card mr-sec" id="mrSecKeyPlayers">
                    <div class="mr-sec-head"><span class="mr-sec-num">03</span><strong>Key Players & Headline Duels</strong><span class="mr-sec-tag">DB + STYLE</span></div>
                    <div class="mr-kp-cols">
                        <div>
                            <div class="mr-col-title gold">${esc(state.teamA || 'Team A')}</div>
                            ${pStatsA.list.length ? pStatsA.list.slice(0, 4).map(renderKeyPlayerCard).join('') : '<div class="ai-empty-mini">Add player scorecards</div>'}
                        </div>
                        <div>
                            <div class="mr-col-title cyan">${esc(state.teamB || 'Team B')}</div>
                            ${pStatsB.list.length ? pStatsB.list.slice(0, 4).map(renderKeyPlayerCard).join('') : '<div class="ai-empty-mini">Add player scorecards</div>'}
                        </div>
                    </div>

                    <div class="ai-sub-h" style="margin-top:11px;">Headline Duels (Real Dismissals & Style Edges)</div>
                    ${headlineDuels.length ? `
                        <div class="mr-duel-grid">
                            ${headlineDuels.map(d => `
                                <div class="mr-duel-card is-${d.status.toLowerCase()}">
                                    <div class="mr-duel-top">
                                        <span class="mr-status-pill is-${d.status.toLowerCase()}">${d.status}</span>
                                        <span class="ai-muted" style="font-size:9px;">${d.outs > 0 ? 'DB DISMISSAL' : 'STYLE EDGE'}</span>
                                    </div>
                                    <div class="mr-duel-vs"><strong>${esc(d.bowlerName)}</strong> <small>vs</small> <strong>${esc(d.batterName)}</strong></div>
                                    <div class="mr-duel-meta">${esc(d.metricText)} • ${esc(d.reason)}</div>
                                </div>`).join('')}
                        </div>` : '<div class="ai-empty-mini">Save scorecards & player bowling styles to generate headline duels.</div>'}

                    <div class="mr-legend-row">
                        <span><i class="mr-status-pill is-danger">DANGER</i> Bowler edge / repeated outs</span>
                        <span><i class="mr-status-pill is-caution">CAUTION</i> Slight bowler edge</span>
                        <span><i class="mr-status-pill is-favorable">FAVORABLE</i> Batter friendly</span>
                    </div>
                </section>

                <!-- 4. MATCHUP GRID — BOTH TEAMS (PDF Pages 5 & 6) -->
                <section class="ai-card mr-sec" id="mrSecMatchups">
                    <div class="mr-sec-head"><span class="mr-sec-num">04</span><strong>Matchup Grid</strong><span class="mr-sec-tag">REAL DISM + STYLE</span></div>
                    <div class="ai-seg-mini" style="width:100%;margin-bottom:9px;">
                        <button type="button" class="ai-phase-inn-btn ${state.matchupSide === 'A' ? 'active' : ''}" data-mr-mside="A" style="flex:1;">${esc(state.teamA || 'Team A')} Bat</button>
                        <button type="button" class="ai-phase-inn-btn ${state.matchupSide === 'B' ? 'active' : ''}" data-mr-mside="B" style="flex:1;">${esc(state.teamB || 'Team B')} Bat</button>
                    </div>
                    <div style="font-size:10px;color:#A1A1AA;margin-bottom:8px;font-weight:700;">${esc(activeGridTitle)}</div>
                    ${activeGrid.length ? `
                        <div class="mr-mg-list">
                            ${activeGrid.map(row => `
                                <div class="mr-mg-card">
                                    <div class="mr-mg-bat-head" ${playerClickAttr(row.batter)}>
                                        <div class="mr-avatar is-sm">${esc(initialsOf(row.batter.name))}</div>
                                        <div style="min-width:0;flex:1;">
                                            <div class="mr-kp-name"><strong>${esc(row.batter.name)}</strong>${row.batter.verified ? `<span class="pl-set-sign is-sm">${VERIFIED_SVG}</span>` : ''}</div>
                                            <div class="ai-muted" style="font-size:9.5px;">${esc(row.batter.batStyle || row.batter.role || 'Batter')}${row.batStat ? ` • ${row.batStat.runs}r (SR ${row.batStat.sr !== null ? row.batStat.sr.toFixed(0) : '-'})` : ''}</div>
                                        </div>
                                    </div>
                                    <table class="mr-mg-tbl">
                                        <thead><tr><th>Bowler</th><th>Status</th><th>Record / Edge</th></tr></thead>
                                        <tbody>
                                            ${row.matchups.map(m => `
                                                <tr>
                                                    <td>${esc(m.bowlerName)}</td>
                                                    <td><span class="mr-status-pill is-${m.status.toLowerCase()}">${m.status}</span></td>
                                                    <td style="text-align:right;color:#A1A1AA;">${esc(m.metricText)}</td>
                                                </tr>`).join('')}
                                        </tbody>
                                    </table>
                                    <div class="mr-mg-weak"><strong>KEY WATCH:</strong> ${esc(row.weakness)}</div>
                                </div>`).join('')}
                        </div>` : '<div class="ai-empty-mini">Save batting & bowling cards for both teams to populate the Matchup Grid.</div>'}
                </section>

                <!-- 5. TEAM ANALYSIS — 5 FRONTS (PDF Page 7) -->
                <section class="ai-card mr-sec" id="mrSecFronts">
                    <div class="mr-sec-head"><span class="mr-sec-num">05</span><strong>Team Analysis — 5 Fronts</strong><span class="mr-sec-tag">LAST 5M</span></div>
                    <div class="mr-fronts-teams">
                        <strong class="gold">${esc(state.teamA || 'Team A')} (${frontsA.sample}m)</strong>
                        <span class="ai-muted" style="font-size:9.5px;">VS</span>
                        <strong class="cyan">${esc(state.teamB || 'Team B')} (${frontsB.sample}m)</strong>
                    </div>
                    ${frontRowHtml('Opening (#1–2)', frontsA.opening, frontsB.opening)}
                    ${frontRowHtml('Middle Order (#3–5)', frontsA.middle, frontsB.middle)}
                    ${frontRowHtml('Batting Depth (#6+)', frontsA.depth, frontsB.depth)}
                    ${frontRowHtml('Pace Bowling', frontsA.pace, frontsB.pace)}
                    ${frontRowHtml('Spin Bowling', frontsA.spin, frontsB.spin)}
                </section>

                <!-- 6. POINTS TABLE (EXACT ICC NRR) + HEAD TO HEAD (PDF Page 8) -->
                <section class="ai-card mr-sec" id="mrSecPoints">
                    <div class="mr-sec-head"><span class="mr-sec-num">06</span><strong>Points Table & Head-to-Head</strong><span class="mr-sec-tag">ICC NRR</span></div>
                    <div class="crex-table-scroll">
                        <table class="mr-pts-tbl">
                            <thead><tr><th>#</th><th style="text-align:left;">Team</th><th>P</th><th>W</th><th>L</th><th>NR</th><th>NRR</th><th>PTS</th></tr></thead>
                            <tbody>
                                ${pointsRows.map((r, i) => {
                                    const isFocus = r.name.toLowerCase() === state.teamA.toLowerCase() || r.name.toLowerCase() === state.teamB.toLowerCase();
                                    const nrrStr = `${r.nrr >= 0 ? '+' : ''}${r.nrr.toFixed(3)}`;
                                    return `
                                    <tr class="${isFocus ? 'is-focus' : ''}">
                                        <td><span class="filter-seq-badge" style="margin:0;">#${i + 1}</span></td>
                                        <td style="text-align:left;font-weight:800;color:${isFocus ? '#E5C76B' : '#F5F5F5'};">${esc(r.name)}</td>
                                        <td>${r.p}</td>
                                        <td style="color:#00C98D;font-weight:700;">${r.w}</td>
                                        <td style="color:#FF5263;">${r.l}</td>
                                        <td>${r.nr}</td>
                                        <td style="color:${r.nrr >= 0 ? '#00C98D' : '#FF5263'};">${nrrStr}</td>
                                        <td style="color:#E5C76B;font-weight:900;">${r.pts}</td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>

                    ${tc?.available ? `
                    <div class="mr-h2h-hero">
                        <div class="mr-h2h-score">
                            <span class="gold">${esc(tc.teamA.name)}</span>
                            <strong>${tc.h2h.teamAWins} – ${tc.h2h.teamBWins}</strong>
                            <span class="cyan">${esc(tc.teamB.name)}</span>
                        </div>
                        <div class="ai-muted" style="font-size:10px;text-align:center;">
                            ${tc.h2h.total > 0
                                ? `${tc.h2h.teamAWins > tc.h2h.teamBWins ? tc.teamA.name : (tc.h2h.teamBWins > tc.h2h.teamAWins ? tc.teamB.name : 'Level')} across ${tc.h2h.total} direct meeting(s) in ${esc(scopeLabel)}`
                                : `No direct H2H match logged yet in ${esc(scopeLabel)}`}
                        </div>
                        ${tc.h2h.matchList?.length ? `
                            <div class="mr-res-list" style="margin-top:8px;">
                                ${tc.h2h.matchList.slice(0, 4).map((hm, idx) => `
                                    <div class="mr-res-row" data-mr-match="${esc(hm.id || '')}">
                                        <div style="display:flex;justify-content:space-between;gap:6px;">
                                            <strong><span class="filter-seq-badge">#${idx + 1}</span>${esc(hm.team1)} ${esc(hm.s1)} vs ${esc(hm.team2)} ${esc(hm.s2)}</strong>
                                            <span class="ai-muted" style="font-size:9px;">M#${esc(hm.matchNo)}</span>
                                        </div>
                                        <div style="font-size:10px;color:#E5C76B;margin-top:2px;">🏆 ${esc(hm.winner)} • ${esc(hm.venue)}</div>
                                    </div>`).join('')}
                            </div>` : ''}
                    </div>` : ''}
                </section>

                <!-- 7. LAST 5 RESULTS — BOTH SIDES (PDF Page 9) -->
                <section class="ai-card mr-sec" id="mrSecLast5">
                    <div class="mr-sec-head"><span class="mr-sec-num">07</span><strong>Last 5 Results — Both Sides</strong><span class="mr-sec-tag">TAP TO OPEN</span></div>
                    <div class="mr-l5-grid">
                        ${last5ColHtml(state.teamA, last5A)}
                        ${last5ColHtml(state.teamB, last5B)}
                    </div>
                </section>

                <!-- 8. AUTO PROBABLE XI (#1–11) & TEAM NOTES (PDF Page 10) -->
                <section class="ai-card mr-sec" id="mrSecXI">
                    <div class="mr-sec-head"><span class="mr-sec-num">08</span><strong>Probable XI & Team Notes</strong><span class="mr-sec-tag">LATEST XI</span></div>
                    <div class="mr-xi-grid">
                        ${xiListHtml(state.teamA, probA)}
                        ${xiListHtml(state.teamB, probB)}
                    </div>
                </section>

                <!-- 9. THE BOTTOM LINE — FINAL VERDICT (PDF Page 11) -->
                <section class="ai-card mr-sec mr-verdict-card" id="mrSecVerdict">
                    <div class="mr-sec-head"><span class="mr-sec-num">09</span><strong>The Bottom Line — Analyst Verdict</strong><span class="mr-sec-tag">VERDICT</span></div>

                    <div class="mr-verdict-note">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;flex-wrap:wrap;">
                            <span class="mr-mini-lbl">ANALYST NOTE</span>
                            <button type="button" class="ai-chat-mode-btn ${hasGeminiApiKey() ? 'is-ai' : ''}" id="mrGeminiVerdictBtn" ${state.geminiBusy ? 'disabled' : ''}>
                                ${state.geminiBusy ? '⏳ Writing Gemini Verdict...' : (hasGeminiApiKey() ? '✨ Gemini Analyst Note' : '🔑 Add AI Key')}
                            </button>
                        </div>
                        ${activeGeminiVerdict ? `
                            <ul style="margin-left:15px;font-size:11.5px;color:#F5F5F5;line-height:1.45;display:flex;flex-direction:column;gap:4px;">
                                ${activeGeminiVerdict.bullets.map(b => `<li>${esc(b)}</li>`).join('')}
                            </ul>
                        ` : `
                            <div style="font-size:11.5px;color:#E2E8F0;line-height:1.5;">
                                <strong>${esc(favTeam)}</strong> hold a <strong>${favPct}%</strong> statistical edge in ${esc(scopeLabel)}.
                                ${tc?.h2h?.total ? `Direct H2H stands at ${tc.teamA.name} ${tc.h2h.teamAWins}–${tc.h2h.teamBWins} ${tc.teamB.name}.` : ''}
                                Venue Par is <strong>${analysis.venue.parScore ?? '-'}</strong> (Chase Win ${analysis.venue.chaseWinPct ?? '-'}%).
                                ${keyBattle ? `Headline battle: <strong>${esc(keyBattle.bowlerName)} vs ${esc(keyBattle.batterName)}</strong> (${esc(keyBattle.metricText)}).` : ''}
                                ${activeWeather ? `Weather watch: ${esc(activeWeather.summary)} (${activeWeather.maxRain}% max rain).` : ''}
                            </div>
                        `}
                    </div>

                    ${(momA || momB) ? `
                    <div class="mr-mom-grid">
                        ${[momA ? { p: momA, team: state.teamA } : null, momB ? { p: momB, team: state.teamB } : null].filter(Boolean).map(item => `
                            <div class="mr-mom-card" ${playerClickAttr(item.p)}>
                                <div class="mr-mini-lbl">MOM CONTENDER • ${esc(item.team)}</div>
                                <div class="mr-kp-name" style="margin-top:3px;"><strong>${esc(item.p.name)}</strong>${item.p.verified ? `<span class="pl-set-sign is-sm">${VERIFIED_SVG}</span>` : ''}</div>
                                <div class="mr-mom-bullets">
                                    ${item.p.runs > 0 ? `<div>• ${item.p.runs} runs in ${item.p.batInns}i (SR ${item.p.sr !== null ? item.p.sr.toFixed(0) : '-'}, HS ${item.p.hs})</div>` : ''}
                                    ${item.p.wkts > 0 ? `<div>• ${item.p.wkts} wkts in ${item.p.bowlInns}i (Eco ${item.p.econ !== null ? item.p.econ.toFixed(2) : '-'})</div>` : ''}
                                    <div>• Role: ${esc(item.p.role || (item.p.bowlType === 'spin' ? 'Spinner' : (item.p.bowlType === 'pace' ? 'Faster' : 'Batter')))}</div>
                                </div>
                            </div>`).join('')}
                    </div>` : ''}

                    <div class="mr-outcome-3">
                        <div class="mr-mini-box"><span class="mr-mini-lbl">PREDICTED WINNER</span><strong class="gold">${esc(favTeam)}</strong><small>${favPct}% model lean</small></div>
                        <div class="mr-mini-box"><span class="mr-mini-lbl">KEY BATTLE</span><strong class="cyan">${keyBattle ? `${esc(keyBattle.bowlerName.split(' ').pop())} v ${esc(keyBattle.batterName.split(' ').pop())}` : '-'}</strong><small>${keyBattle ? esc(keyBattle.metricText) : 'Need scorecards'}</small></div>
                        <div class="mr-mini-box"><span class="mr-mini-lbl">X-FACTOR</span><strong class="emerald">${xFactor ? esc(xFactor.name) : '-'}</strong><small>${xFactor ? (xFactor.wkts > 0 ? `${xFactor.wkts}w • ${xFactor.runs}r` : `${xFactor.runs}r • SR ${xFactor.sr?.toFixed(0) || '-'}`) : '-'}</small></div>
                    </div>

                    <div class="mr-disclaimer">
                        ℹ️ Saari analysis aapke saved PitchStats DB data par based hai. Toss, final Playing XI aur live pitch conditions ke baad predictions change ho sakti hain.
                    </div>
                </section>
            </div>`;

            bindEvents(pool, activeVenueSlice, analysis, pointsRows, headlineDuels, activeWeather, currentVerdictKey);
        } catch (err) {
            console.error('Match Report Hub render error:', err);
            containerEl.innerHTML = `<div class="ai-card" style="padding:14px;"><div class="ai-kicker">MATCH REPORT NOTICE</div><div style="margin-top:6px;font-size:12px;color:#F5B942;">Report render error: ${esc(err?.message || err)}</div></div>`;
        }
    }

    function bindEvents(pool, activeVenueSlice, analysis, pointsRows, headlineDuels, activeWeather, currentVerdictKey) {
        const selA = containerEl.querySelector('#mrTeamA');
        const selB = containerEl.querySelector('#mrTeamB');
        const selV = containerEl.querySelector('#mrVenueSel');
        const swapBtn = containerEl.querySelector('#mrSwapTeamsBtn');

        if (selA) selA.addEventListener('change', (e) => { state.teamA = e.target.value; render(); });
        if (selB) selB.addEventListener('change', (e) => { state.teamB = e.target.value; render(); });
        if (selV) selV.addEventListener('change', (e) => { state.venue = e.target.value; state.weatherError = ''; render(); });
        if (swapBtn) swapBtn.addEventListener('click', () => {
            const tmp = state.teamA;
            state.teamA = state.teamB;
            state.teamB = tmp;
            render();
        });

        containerEl.querySelectorAll('[data-mr-toss]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.tossMode = btn.getAttribute('data-mr-toss') || 'neutral';
                render();
            });
        });

        containerEl.querySelectorAll('[data-mr-mside]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.matchupSide = btn.getAttribute('data-mr-mside') === 'B' ? 'B' : 'A';
                render();
            });
        });

        containerEl.querySelectorAll('[data-mr-jump]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = document.getElementById(btn.getAttribute('data-mr-jump'));
                if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });

        containerEl.querySelectorAll('[data-mr-match]').forEach(card => {
            const mid = card.getAttribute('data-mr-match');
            if (!mid) return;
            card.addEventListener('click', () => {
                if (typeof onOpenMatchPreview === 'function') onOpenMatchPreview(mid);
            });
        });

        containerEl.querySelectorAll('[data-mr-player]').forEach(el => {
            const key = el.getAttribute('data-mr-player');
            if (!key) return;
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const arg = /^\d+$/.test(key) ? Number(key) : key;
                if (typeof onOpenPlayerProfile === 'function') onOpenPlayerProfile(arg);
            });
        });

        const wBtn = containerEl.querySelector('#mrFetchWeatherBtn');
        if (wBtn) {
            wBtn.addEventListener('click', () => {
                fetchLiveWeather(state.venue || activeVenueSlice[0]?.venue || '');
            });
        }

        const gemBtn = containerEl.querySelector('#mrGeminiVerdictBtn');
        if (gemBtn) {
            gemBtn.addEventListener('click', async () => {
                if (state.geminiBusy) return;
                if (!hasGeminiApiKey()) {
                    state.geminiVerdict = {
                        key: currentVerdictKey,
                        modelUsed: 'KEY NEEDED',
                        bullets: ['Free Gemini Analyst Note ke liye kisi match ke "🏏 Players" modal mein "🔑 Add AI Key" save karein.']
                    };
                    render();
                    return;
                }
                state.geminiBusy = true;
                render();
                const ctxPayload = {
                    fixture: `${state.teamA} vs ${state.teamB}`,
                    venue: state.venue || 'All Venues',
                    league: state.activeFilters.league || 'All Leagues',
                    sampleMatches: activeVenueSlice.length,
                    parScore: analysis.venue.parScore,
                    avg1st: analysis.venue.avg1st,
                    avg2nd: analysis.venue.avg2nd,
                    bat1stWinPct: analysis.venue.bat1stWinPct,
                    chaseWinPct: analysis.venue.chaseWinPct,
                    winProb: analysis.winProbability?.available ? `${analysis.winProbability.labelA} ${analysis.winProbability.probA}% vs ${analysis.winProbability.labelB} ${analysis.winProbability.probB}%` : null,
                    h2h: analysis.teams?.h2h ? `${analysis.teams.h2h.teamAWins}-${analysis.teams.h2h.teamBWins} (n=${analysis.teams.h2h.total})` : null,
                    topDuels: headlineDuels.slice(0, 3).map(d => `${d.bowlerName} vs ${d.batterName} (${d.status}, ${d.metricText})`),
                    pointsTop3: pointsRows.slice(0, 3).map(r => `${r.name}: ${r.pts}pts (NRR ${r.nrr.toFixed(2)})`),
                    weather: activeWeather ? `${activeWeather.summary}, max rain ${activeWeather.maxRain}%` : null
                };
                const res = await askGeminiCricketAnalyst(
                    'Write a sharp 4-bullet Hinglish pre-match analyst bottom line strictly using the verified PitchStats JSON provided (never invent numbers). Cover toss strategy, key duel, phase/pitch edge, and final lean.',
                    ctxPayload
                );
                state.geminiBusy = false;
                if (res.ok) {
                    state.geminiVerdict = { key: currentVerdictKey, bullets: res.bullets, modelUsed: res.modelUsed };
                } else {
                    state.geminiVerdict = { key: currentVerdictKey, bullets: [res.reason || 'Gemini AI unavailable — try again in 10s.'], modelUsed: 'RETRY' };
                }
                render();
            });
        }
    }

    return {
        update({ allMatches, filteredMatches, activeFilters }) {
            state.allMatches = Array.isArray(allMatches) ? allMatches : [];
            state.filteredMatches = Array.isArray(filteredMatches) ? filteredMatches : [];
            state.activeFilters = activeFilters || {};
            render();
        },
        refresh: render
    };
}
