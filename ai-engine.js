/**
 * PitchStats Pro — AI Cricket Analysis, Prediction & Trading Intelligence Engine
 * 100% Client-Side Deterministic Statistical Engine (Zero Fake Data, Zero API Cost)
 * Strictly separates ACTUAL STATISTICS from AI PROJECTIONS.
 */

export const CricketAIEngine = (() => {
    // --- Utility Helpers ---
    const isNum = (v) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v));
    const toNum = (v, fallback = null) => (isNum(v) ? Number(v) : fallback);
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
    const round1 = (v) => (v === null || isNaN(v) ? null : Math.round(v * 10) / 10);
    const round2 = (v) => (v === null || isNaN(v) ? null : Math.round(v * 100) / 100);
    const round0 = (v) => (v === null || isNaN(v) ? null : Math.round(v));

    /**
     * Converts cricket overs notation (e.g. 14.3 -> 14.5 overs, 19.5 -> 19.833)
     * Rejects invalid ball counts > 5 by capping fractional part safely.
     */
    function cricketOversToDecimal(ov) {
        const n = toNum(ov, 0);
        if (n <= 0) return 0;
        const whole = Math.floor(n);
        const balls = Math.round((n - whole) * 10);
        if (balls >= 6) return whole + 1;
        return whole + (balls / 6);
    }

    function decimalOversToBalls(decOv) {
        return Math.max(0, Math.round(decOv * 6));
    }

    function getFormatMaxOvers(format) {
        if (format === 'ODI') return 50;
        if (format === 'T10') return 10;
        if (format === 'Test') return 90;
        return 20;
    }

    function getSessRunsRaw(val) {
        if (val === null || val === undefined || val === '') return null;
        if (typeof val === 'object') return toNum(val.runs, null);
        const n = toNum(val, null);
        return (n !== null && n >= 0) ? n : null;
    }

    function getSessWktsRaw(inn, wktKey, runKey) {
        if (!inn) return null;
        const direct = toNum(inn[wktKey], null);
        if (direct !== null && direct >= 0 && direct <= 10) return direct;
        if (typeof inn[runKey] === 'object' && inn[runKey] !== null) {
            const nested = toNum(inn[runKey].wkts, null);
            if (nested !== null && nested >= 0 && nested <= 10) return nested;
        }
        return null;
    }

    function mean(arr) {
        if (!arr || arr.length === 0) return null;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
    }

    function median(arr) {
        if (!arr || arr.length === 0) return null;
        const s = [...arr].sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
    }

    function percentile(arr, p) {
        if (!arr || arr.length === 0) return null;
        const s = [...arr].sort((a, b) => a - b);
        if (s.length === 1) return s[0];
        const idx = (p / 100) * (s.length - 1);
        const lo = Math.floor(idx);
        const hi = Math.ceil(idx);
        return s[lo] + (s[hi] - s[lo]) * (idx - lo);
    }

    function stdDev(arr) {
        if (!arr || arr.length < 2) return 0;
        const m = mean(arr);
        const variance = arr.reduce((sum, x) => sum + Math.pow(x - m, 2), 0) / arr.length;
        return Math.sqrt(variance);
    }

    function isUnlistedPitch(val) {
        const clean = String(val ?? '').trim().toLowerCase();
        return clean === '' || clean === '-' || clean === 'pitch' || clean === 'n/a' || clean === 'na' || clean === 'none' || clean === 'no pitch #';
    }

    function parseMatchNo(m) {
        const num = parseInt(String(m?.matchNo || '').replace(/[^0-9]/g, ''), 10);
        return isNaN(num) ? Number.MAX_SAFE_INTEGER : num;
    }

    function sortMatchesChronological(matches) {
        return [...matches].sort((a, b) => {
            const na = parseMatchNo(a);
            const nb = parseMatchNo(b);
            if (na !== nb) return na - nb;
            const ta = a.createdAt?.seconds || 0;
            const tb = b.createdAt?.seconds || 0;
            return ta - tb;
        });
    }

    /**
     * CRITICAL DATA ACCURACY FUNCTION:
     * Never confuse cumulative runs (6o, 10o, 15o, 20o totals) with individual phase runs
     * (1-6o, 7-10o, 11-15o, 16-20o brackets).
     * PitchStats Pro UI labels entries as individual brackets (1-6o, 7-10o, 11-15o, 16-20o),
     * but older Firestore records might contain cumulative scores.
     * This validator detects legacy cumulative records deterministically and converts them
     * to pure individual phase runs before any phase math runs.
     */
    function normalizeInningsPhases(inn) {
        if (!inn) {
            return {
                mode: 'empty',
                p1_6: null, p7_10: null, p11_15: null, p16_20: null,
                middle_7_15: null,
                w1_6: null, w7_10: null, w11_15: null, w16_20: null,
                wMiddle_7_15: null
            };
        }

        const r6 = getSessRunsRaw(inn.ov6);
        const r10 = getSessRunsRaw(inn.ov10);
        const r15 = getSessRunsRaw(inn.ov15);
        const r20 = getSessRunsRaw(inn.ov20);
        const totalRuns = toNum(inn.runs, 0);

        const w6 = getSessWktsRaw(inn, 'ov6Wkt', 'ov6');
        const w10 = getSessWktsRaw(inn, 'ov10Wkt', 'ov10');
        const w15 = getSessWktsRaw(inn, 'ov15Wkt', 'ov15');
        const w20 = getSessWktsRaw(inn, 'ov20Wkt', 'ov20');

        const presentRuns = [r6, r10, r15, r20].filter(v => v !== null && v > 0);
        const sumPresent = presentRuns.reduce((a, b) => a + b, 0);

        // Heuristic detection for legacy cumulative entries:
        // Strictly monotonic non-decreasing across >= 3 checkpoints AND sum drastically exceeds totalRuns
        let isCumulativeRuns = false;
        if (presentRuns.length >= 3 && totalRuns > 0) {
            const mono = (r6 === null || r10 === null || r10 >= r6) &&
                         (r10 === null || r15 === null || r15 >= r10) &&
                         (r15 === null || r20 === null || r20 >= r15);
            const lastMatchesTotal = (r20 !== null && Math.abs(r20 - totalRuns) <= 8) ||
                                     (r20 === null && r15 !== null && r15 > totalRuns * 0.65);
            if (mono && sumPresent > totalRuns * 1.55 && lastMatchesTotal) {
                isCumulativeRuns = true;
            }
        }

        let p1_6 = r6 && r6 > 0 ? r6 : null;
        let p7_10 = r10 && r10 > 0 ? r10 : null;
        let p11_15 = r15 && r15 > 0 ? r15 : null;
        let p16_20 = r20 && r20 > 0 ? r20 : null;

        if (isCumulativeRuns) {
            p1_6 = r6 !== null ? r6 : null;
            p7_10 = (r10 !== null && r6 !== null && r10 >= r6) ? (r10 - r6) : null;
            p11_15 = (r15 !== null && r10 !== null && r15 >= r10) ? (r15 - r10) : null;
            p16_20 = (r20 !== null && r15 !== null && r20 >= r15) ? (r20 - r15) : null;
        }

        // Same defensive check for wickets
        const totalWkts = toNum(inn.wkts, 0);
        const presentWkts = [w6, w10, w15, w20].filter(v => v !== null);
        const sumWkts = presentWkts.reduce((a, b) => a + b, 0);
        let isCumulativeWkts = false;
        if (presentWkts.length >= 3 && totalWkts > 0) {
            const monoW = (w6 === null || w10 === null || w10 >= w6) &&
                          (w10 === null || w15 === null || w15 >= w10) &&
                          (w15 === null || w20 === null || w20 >= w15);
            if (monoW && sumWkts > totalWkts + 2 && (w20 === totalWkts || (w20 === null && w15 === totalWkts))) {
                isCumulativeWkts = true;
            }
        }

        let nw6 = w6, nw10 = w10, nw15 = w15, nw20 = w20;
        if (isCumulativeWkts) {
            nw6 = w6;
            nw10 = (w10 !== null && w6 !== null && w10 >= w6) ? (w10 - w6) : null;
            nw15 = (w15 !== null && w10 !== null && w15 >= w10) ? (w15 - w10) : null;
            nw20 = (w20 !== null && w15 !== null && w20 >= w15) ? (w20 - w15) : null;
        }

        // Combine Middle Overs (7-15) ONLY when BOTH 7-10 and 11-15 are actually recorded
        const middle_7_15 = (p7_10 !== null && p11_15 !== null) ? (p7_10 + p11_15) : null;
        const wMiddle_7_15 = (nw10 !== null && nw15 !== null) ? (nw10 + nw15) : null;

        return {
            mode: isCumulativeRuns ? 'converted_cumulative' : 'bracket_phase',
            p1_6, p7_10, p11_15, p16_20, middle_7_15,
            w1_6: nw6, w7_10: nw10, w11_15: nw15, w16_20: nw20, wMiddle_7_15: wMiddle_7_15
        };
    }

    function computeConfidence(sampleSize, dataCompleteness = 1) {
        if (sampleSize <= 0) return { level: 'None', score: 0, badgeClass: 'conf-none', note: 'No historical matches in sample.' };
        let baseScore = 0;
        if (sampleSize >= 20) baseScore = 90;
        else if (sampleSize >= 12) baseScore = 80;
        else if (sampleSize >= 7) baseScore = 68;
        else if (sampleSize >= 4) baseScore = 54;
        else baseScore = 28 + sampleSize * 6;

        const finalScore = round0(clamp(baseScore * (0.65 + 0.35 * clamp(dataCompleteness, 0, 1)), 15, 95));
        if (sampleSize < 4 || finalScore < 45) {
            return {
                level: 'Low',
                score: finalScore,
                badgeClass: 'conf-low',
                note: `Small sample size (${sampleSize} match${sampleSize === 1 ? '' : 'es'}) — treat projections as directional only.`
            };
        }
        if (sampleSize < 10 || finalScore < 72) {
            return {
                level: 'Moderate',
                score: finalScore,
                badgeClass: 'conf-med',
                note: `Moderate sample (${sampleSize} matches) — reliable baseline with normal T20 variance.`
            };
        }
        return {
            level: 'High',
            score: finalScore,
            badgeClass: 'conf-high',
            note: `Strong sample (${sampleSize} matches) with validated innings splits.`
        };
    }

    function getMatchOutcome(m) {
        const w = String(m.winner || '');
        if (w.includes('(Chase)')) return 'chase';
        if (w.includes('Won')) return 'bat1st';
        if (w.toLowerCase().includes('tied')) return 'tied';
        const r1 = toNum(m.inn1?.runs, 0);
        const r2 = toNum(m.inn2?.runs, 0);
        if (r1 > 0 && r2 > 0) {
            if (r1 > r2) return 'bat1st';
            if (r2 > r1) return 'chase';
            return 'tied';
        }
        return 'pending';
    }

    // =========================================================================
    // FEATURE 3: VENUE INTELLIGENCE
    // =========================================================================
    function analyzeVenue(scopedMatches) {
        const sorted = sortMatchesChronological(scopedMatches);
        const n = sorted.length;
        if (n === 0) {
            return {
                sampleSize: 0,
                confidence: computeConfidence(0),
                avg1st: null, avg2nd: null, high1st: null, low1st: null, high2nd: null, low2nd: null,
                bat1stWins: 0, chaseWins: 0, ties: 0, decidedCount: 0,
                bat1stWinPct: null, chaseWinPct: null,
                parScore: null, parSampleSize: 0,
                trendSeries: [], recentTrendDelta: null, recentTrendLabel: 'Insufficient Data'
            };
        }

        const inn1Runs = [], inn2Runs = [], winning1stRuns = [];
        let bat1stWins = 0, chaseWins = 0, ties = 0;

        const trendSeries = sorted.map((m, idx) => {
            const r1 = toNum(m.inn1?.runs, null);
            const r2 = toNum(m.inn2?.runs, null);
            if (r1 !== null && r1 > 0) inn1Runs.push(r1);
            if (r2 !== null && r2 > 0) inn2Runs.push(r2);

            const out = getMatchOutcome(m);
            if (out === 'bat1st') {
                bat1stWins++;
                if (r1 !== null && r1 > 0) winning1stRuns.push(r1);
            } else if (out === 'chase') {
                chaseWins++;
            } else if (out === 'tied') {
                ties++;
            }

            return {
                idx: idx + 1,
                matchNo: m.matchNo || `${idx + 1}`,
                label: `${m.team1 || 'T1'} vs ${m.team2 || 'T2'}`,
                inn1: r1 && r1 > 0 ? r1 : null,
                inn2: r2 && r2 > 0 ? r2 : null,
                outcome: out
            };
        });

        const decidedCount = bat1stWins + chaseWins;
        const avg1st = round1(mean(inn1Runs));
        const avg2nd = round1(mean(inn2Runs));
        const med1st = median(inn1Runs);
        const avgWin1st = mean(winning1stRuns);

        // Historical Par Score: blend of winning 1st-innings average & overall 1st-innings median
        let parScore = null;
        if (winning1stRuns.length >= 2 && med1st !== null) {
            parScore = round0(avgWin1st * 0.6 + med1st * 0.4);
        } else if (avg1st !== null) {
            parScore = round0(avg1st + (decidedCount > 0 && chaseWins > bat1stWins ? 6 : 0));
        }

        // Recent scoring trend: compare recent window vs earlier matches
        let recentTrendDelta = null;
        let recentTrendLabel = 'Stable (Need ≥4 matches)';
        if (inn1Runs.length >= 4) {
            const split = Math.min(5, Math.floor(inn1Runs.length / 2));
            const recentAvg = mean(inn1Runs.slice(-split));
            const earlierAvg = mean(inn1Runs.slice(0, inn1Runs.length - split));
            recentTrendDelta = round1(recentAvg - earlierAvg);
            if (recentTrendDelta >= 10) recentTrendLabel = `Trending Higher (+${recentTrendDelta} runs recently)`;
            else if (recentTrendDelta <= -10) recentTrendLabel = `Slowing Down (${recentTrendDelta} runs recently)`;
            else recentTrendLabel = `Consistent Scoring (${recentTrendDelta >= 0 ? '+' : ''}${recentTrendDelta} runs)`;
        }

        return {
            sampleSize: n,
            confidence: computeConfidence(n, inn1Runs.length / n),
            avg1st,
            avg2nd,
            median1st: round1(med1st),
            std1st: round1(stdDev(inn1Runs)),
            high1st: inn1Runs.length ? Math.max(...inn1Runs) : null,
            low1st: inn1Runs.length ? Math.min(...inn1Runs) : null,
            high2nd: inn2Runs.length ? Math.max(...inn2Runs) : null,
            low2nd: inn2Runs.length ? Math.min(...inn2Runs) : null,
            bat1stWins,
            chaseWins,
            ties,
            decidedCount,
            bat1stWinPct: decidedCount > 0 ? round1((bat1stWins / decidedCount) * 100) : null,
            chaseWinPct: decidedCount > 0 ? round1((chaseWins / decidedCount) * 100) : null,
            parScore,
            parSampleSize: winning1stRuns.length,
            trendSeries: trendSeries.slice(-14), // Clean chart density on mobile
            recentTrendDelta,
            recentTrendLabel
        };
    }

    // =========================================================================
    // FEATURE 2: PITCH ANALYSIS
    // =========================================================================
    function analyzePitch(scopedMatches, baselineMatches) {
        const n = scopedMatches.length;
        if (n === 0) {
            return {
                sampleSize: 0,
                confidence: computeConfidence(0),
                advantageLabel: 'No Data',
                advantageScore: 0,
                paceWktsTotal: 0, spinWktsTotal: 0,
                pacePct: null, spinPct: null,
                paceInn1Avg: null, spinInn1Avg: null, paceInn2Avg: null, spinInn2Avg: null,
                bowlingBiasLabel: 'No Bowling Breakdown',
                freshVsUsed: { available: false, label: 'No multi-match pitch history', details: 'Log Pitch No. or Same-Pitch Playlist across matches to compare Fresh vs Used degradation.' },
                inningsAdvantage: { label: 'Insufficient Data', scoreDelta: null, wktDelta: null },
                expectedConditions: 'No Data',
                conditionTags: []
            };
        }

        let r1Sum = 0, r1Cnt = 0, r2Sum = 0, r2Cnt = 0;
        let w1Sum = 0, w2Sum = 0;
        let p1 = 0, s1 = 0, p2 = 0, s2 = 0, bowlerSample = 0;
        const condCounts = {};

        scopedMatches.forEach(m => {
            const r1 = toNum(m.inn1?.runs, 0), r2 = toNum(m.inn2?.runs, 0);
            if (r1 > 0) { r1Sum += r1; r1Cnt++; }
            if (r2 > 0) { r2Sum += r2; r2Cnt++; }
            w1Sum += toNum(m.inn1?.wkts, 0);
            w2Sum += toNum(m.inn2?.wkts, 0);

            const mp1 = toNum(m.inn1?.pacers, 0), ms1 = toNum(m.inn1?.spinners, 0);
            const mp2 = toNum(m.inn2?.pacers, 0), ms2 = toNum(m.inn2?.spinners, 0);
            p1 += mp1; s1 += ms1; p2 += mp2; s2 += ms2;
            if ((mp1 + ms1 + mp2 + ms2) > 0) bowlerSample++;

            if (m.pitchCondition) {
                condCounts[m.pitchCondition] = (condCounts[m.pitchCondition] || 0) + 1;
            }
        });

        const avg1 = r1Cnt > 0 ? r1Sum / r1Cnt : null;
        const avg2 = r2Cnt > 0 ? r2Sum / r2Cnt : null;
        const avgW1 = w1Sum / n;
        const avgW2 = w2Sum / n;
        const avgTotalWkts = avgW1 + avgW2;

        // Baseline comparison from broader database (same format)
        const baseInn1 = baselineMatches.map(m => toNum(m.inn1?.runs, 0)).filter(x => x > 0);
        const baseAvg1 = baseInn1.length >= 3 ? mean(baseInn1) : 165;
        const runDiffVsBase = avg1 !== null ? avg1 - baseAvg1 : 0;

        // Batting vs Bowling Advantage Index (-100 strong bowling to +100 strong batting)
        const advantageScore = round0(clamp((runDiffVsBase * 2.2) + ((12.5 - avgTotalWkts) * 6), -100, 100));
        let advantageLabel = 'Balanced Surface';
        if (advantageScore >= 25) advantageLabel = 'Strong Batting Advantage';
        else if (advantageScore >= 10) advantageLabel = 'Slight Batting Edge';
        else if (advantageScore <= -25) advantageLabel = 'Strong Bowling Advantage';
        else if (advantageScore <= -10) advantageLabel = 'Slight Bowling Edge';

        // Pace vs Spin
        const paceTotal = p1 + p2;
        const spinTotal = s1 + s2;
        const totalPS = paceTotal + spinTotal;
        const pacePct = totalPS > 0 ? round1((paceTotal / totalPS) * 100) : null;
        const spinPct = totalPS > 0 ? round1((spinTotal / totalPS) * 100) : null;

        let bowlingBiasLabel = 'Pace/Spin Wickets Not Logged';
        if (totalPS > 0) {
            if (pacePct >= 66) bowlingBiasLabel = `Pace Dominant (${pacePct}% Pace)`;
            else if (spinPct >= 46) bowlingBiasLabel = `Spin Friendly (${spinPct}% Spin)`;
            else bowlingBiasLabel = `Balanced Pace & Spin (${pacePct}%P / ${spinPct}%S)`;
        }

        // Fresh vs Used Pitch Analysis using pitchTrack or venue+pitchNo sequences
        const stripGroups = {};
        sortMatchesChronological(scopedMatches).forEach(m => {
            const key = m.pitchTrack
                ? `track:${m.pitchTrack.trim().toLowerCase()}`
                : (!isUnlistedPitch(m.pitchNo) ? `pitch:${String(m.venue || '').toLowerCase()}#${String(m.pitchNo).toLowerCase()}` : null);
            if (!key) return;
            if (!stripGroups[key]) stripGroups[key] = [];
            stripGroups[key].push(m);
        });

        const freshRuns = [], usedRuns = [], freshSpinPct = [], usedSpinPct = [];
        Object.values(stripGroups).forEach(list => {
            if (list.length < 2) return;
            list.forEach((m, i) => {
                const r1 = toNum(m.inn1?.runs, 0);
                const sp = toNum(m.inn1?.spinners, 0) + toNum(m.inn2?.spinners, 0);
                const pc = toNum(m.inn1?.pacers, 0) + toNum(m.inn2?.pacers, 0);
                const spShare = (sp + pc) > 0 ? (sp / (sp + pc)) * 100 : null;
                if (i === 0) {
                    if (r1 > 0) freshRuns.push(r1);
                    if (spShare !== null) freshSpinPct.push(spShare);
                } else {
                    if (r1 > 0) usedRuns.push(r1);
                    if (spShare !== null) usedSpinPct.push(spShare);
                }
            });
        });

        let freshVsUsed;
        if (freshRuns.length > 0 && usedRuns.length > 0) {
            const fAvg = round1(mean(freshRuns));
            const uAvg = round1(mean(usedRuns));
            const delta = round1(uAvg - fAvg);
            const fSpin = freshSpinPct.length ? round1(mean(freshSpinPct)) : null;
            const uSpin = usedSpinPct.length ? round1(mean(usedSpinPct)) : null;
            freshVsUsed = {
                available: true,
                freshAvg: fAvg,
                usedAvg: uAvg,
                delta,
                freshSpinPct: fSpin,
                usedSpinPct: uSpin,
                freshCount: freshRuns.length,
                usedCount: usedRuns.length,
                label: delta <= -8 ? `Used Pitch Slows (${delta} runs)` : (delta >= 8 ? `Used Pitch Plays True (+${delta} runs)` : `Minimal Wear (${delta >= 0 ? '+' : ''}${delta} runs)`),
                details: `Fresh strip avg: ${fAvg} (${freshRuns.length}m) vs Used strip avg: ${uAvg} (${usedRuns.length}m)` +
                         (fSpin !== null && uSpin !== null ? ` • Spin share ${fSpin}% → ${uSpin}%` : '')
            };
        } else {
            const taggedConds = Object.entries(condCounts).sort((a, b) => b[1] - a[1]);
            freshVsUsed = {
                available: false,
                label: taggedConds.length ? `Tagged: ${taggedConds[0][0]}` : 'No Repeated Strip Sequence',
                details: 'Requires ≥2 matches logged on the same Pitch No. or Same-Pitch Playlist to measure Fresh vs Used degradation.'
            };
        }

        // 1st vs 2nd Innings Advantage
        const scoreDelta = (avg1 !== null && avg2 !== null) ? round1(avg2 - avg1) : null;
        const wktDelta = round1(avgW2 - avgW1);
        let innAdvLabel = 'Balanced Across Innings';
        if (scoreDelta !== null) {
            if (scoreDelta >= 6 || wktDelta <= -0.8) innAdvLabel = '2nd Innings Batting Easier (Chase / Dew Bias)';
            else if (scoreDelta <= -10 || wktDelta >= 0.9) innAdvLabel = '1st Innings Batting Advantage (Pitch Deteriorates)';
        }

        // Expected Scoring Conditions Summary
        let expectedConditions = 'Balanced Contest';
        const topCond = Object.entries(condCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (topCond) {
            expectedConditions = `${topCond} (${advantageLabel})`;
        } else if (avg1 !== null) {
            if (avg1 >= 185) expectedConditions = 'High-Scoring Batting Deck (185+ Par)';
            else if (avg1 >= 165) expectedConditions = 'Good Batting Strip with Fair Bowler Support';
            else if (avg1 >= 145) expectedConditions = 'Sporting / Tactical Surface (145–165)';
            else expectedConditions = 'Low-Scoring / Bowler-Dominated Surface (<145)';
        }

        return {
            sampleSize: n,
            bowlerSampleSize: bowlerSample,
            confidence: computeConfidence(n, bowlerSample / n),
            advantageScore,
            advantageLabel,
            baselineAvg1: round1(baseAvg1),
            paceWktsTotal: paceTotal,
            spinWktsTotal: spinTotal,
            pacePct,
            spinPct,
            paceInn1Avg: bowlerSample ? round1(p1 / bowlerSample) : null,
            spinInn1Avg: bowlerSample ? round1(s1 / bowlerSample) : null,
            paceInn2Avg: bowlerSample ? round1(p2 / bowlerSample) : null,
            spinInn2Avg: bowlerSample ? round1(s2 / bowlerSample) : null,
            bowlingBiasLabel,
            freshVsUsed,
            inningsAdvantage: {
                label: innAdvLabel,
                scoreDelta,
                wktDelta,
                avgW1: round1(avgW1),
                avgW2: round1(avgW2)
            },
            expectedConditions,
            conditionTags: Object.entries(condCounts).map(([k, v]) => ({ label: k, count: v }))
        };
    }

    // =========================================================================
    // FEATURE 4: PHASE-WISE ANALYSIS (Strict Separation of Phase vs Cumulative)
    // =========================================================================
    function aggregatePhases(matches) {
        const makeBucket = () => ({
            ppRuns: [], ppWkts: [],
            m7_10Runs: [], m7_10Wkts: [],
            m11_15Runs: [], m11_15Wkts: [],
            midRuns: [], midWkts: [],
            deathRuns: [], deathWkts: []
        });

        const inn1 = makeBucket();
        const inn2 = makeBucket();
        let legacyConvertedCount = 0;

        matches.forEach(m => {
            [['inn1', inn1], ['inn2', inn2]].forEach(([key, b]) => {
                const norm = normalizeInningsPhases(m[key]);
                if (norm.mode === 'converted_cumulative') legacyConvertedCount++;
                if (norm.p1_6 !== null) b.ppRuns.push(norm.p1_6);
                if (norm.w1_6 !== null) b.ppWkts.push(norm.w1_6);
                if (norm.p7_10 !== null) b.m7_10Runs.push(norm.p7_10);
                if (norm.w7_10 !== null) b.m7_10Wkts.push(norm.w7_10);
                if (norm.p11_15 !== null) b.m11_15Runs.push(norm.p11_15);
                if (norm.w11_15 !== null) b.m11_15Wkts.push(norm.w11_15);
                if (norm.middle_7_15 !== null) b.midRuns.push(norm.middle_7_15);
                if (norm.wMiddle_7_15 !== null) b.midWkts.push(norm.wMiddle_7_15);
                if (norm.p16_20 !== null) b.deathRuns.push(norm.p16_20);
                if (norm.w16_20 !== null) b.deathWkts.push(norm.w16_20);
            });
        });

        const summarize = (runsArr, wktsArr, oversCount) => {
            const avgR = round1(mean(runsArr));
            const avgW = round2(mean(wktsArr));
            const rr = avgR !== null ? round2(avgR / oversCount) : null;
            return {
                avgRuns: avgR,
                avgWkts: avgW,
                runRate: rr,
                runSample: runsArr.length,
                wktSample: wktsArr.length,
                overs: oversCount,
                boundaries: null // Strictly NOT invented — not in Firestore schema
            };
        };

        const buildInnSummary = (b) => ({
            powerplay: summarize(b.ppRuns, b.ppWkts, 6),
            middle: summarize(b.midRuns, b.midWkts, 9),
            middle7_10: summarize(b.m7_10Runs, b.m7_10Wkts, 4),
            middle11_15: summarize(b.m11_15Runs, b.m11_15Wkts, 5),
            death: summarize(b.deathRuns, b.deathWkts, 5)
        });

        return {
            inn1: buildInnSummary(inn1),
            inn2: buildInnSummary(inn2),
            legacyConvertedCount
        };
    }

    function analyzePhases(scopedMatches, baselineMatches) {
        const n = scopedMatches.length;
        const scoped = aggregatePhases(scopedMatches);
        const baseline = aggregatePhases(baselineMatches);

        const diff = (val, baseVal) => (val !== null && baseVal !== null) ? round1(val - baseVal) : null;

        const maxPhaseSample = Math.max(
            scoped.inn1.powerplay.runSample,
            scoped.inn1.middle.runSample,
            scoped.inn1.death.runSample
        );

        return {
            sampleSize: n,
            phaseSampleSize: maxPhaseSample,
            confidence: computeConfidence(maxPhaseSample, n > 0 ? maxPhaseSample / n : 0),
            legacyConvertedCount: scoped.legacyConvertedCount,
            boundariesAvailable: false,
            boundariesNote: 'Boundary (4s/6s) counts are not stored in current scorecard fields — omitted to preserve 100% data accuracy.',
            inn1: scoped.inn1,
            inn2: scoped.inn2,
            vsBaselineInn1: {
                powerplayDelta: diff(scoped.inn1.powerplay.avgRuns, baseline.inn1.powerplay.avgRuns),
                middleDelta: diff(scoped.inn1.middle.avgRuns, baseline.inn1.middle.avgRuns),
                deathDelta: diff(scoped.inn1.death.avgRuns, baseline.inn1.death.avgRuns)
            },
            vsBaselineInn2: {
                powerplayDelta: diff(scoped.inn2.powerplay.avgRuns, baseline.inn2.powerplay.avgRuns),
                middleDelta: diff(scoped.inn2.middle.avgRuns, baseline.inn2.middle.avgRuns),
                deathDelta: diff(scoped.inn2.death.avgRuns, baseline.inn2.death.avgRuns)
            }
        };
    }

    // =========================================================================
    // FEATURE 6: TEAM COMPARISON
    // =========================================================================
    function buildTeamProfile(teamName, allMatches, formatFilter) {
        if (!teamName) return null;
        const tLow = teamName.trim().toLowerCase();
        const matches = sortMatchesChronological(allMatches.filter(m => {
            const fmtOk = (!formatFilter || formatFilter === 'All' || m.format === formatFilter);
            const t1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const t2 = String(m.team2 || '').trim().toLowerCase() === tLow;
            return fmtOk && (t1 || t2);
        }));

        const n = matches.length;
        if (n === 0) return { name: teamName, sampleSize: 0 };

        let wins = 0, losses = 0, ties = 0;
        let bat1Count = 0, bat1Wins = 0, chaseCount = 0, chaseWins = 0;
        const runsFor = [], runsAgainst = [], wktsLost = [], wktsTaken = [];
        const ppBat = [], midBat = [], deathBat = [], deathCollapsedRuns = [];
        let bowlPaceWkts = 0, bowlSpinWkts = 0, batPaceWktsConceded = 0, batSpinWktsConceded = 0;
        const form = [];

        matches.forEach(m => {
            const isT1 = String(m.team1 || '').trim().toLowerCase() === tLow;
            const myInn = isT1 ? m.inn1 : m.inn2;
            const oppInn = isT1 ? m.inn2 : m.inn1;
            const out = getMatchOutcome(m);

            let res = 'T';
            if (isT1) {
                bat1Count++;
                if (out === 'bat1st') { wins++; bat1Wins++; res = 'W'; }
                else if (out === 'chase') { losses++; res = 'L'; }
                else if (out === 'tied') { ties++; res = 'T'; }
            } else {
                chaseCount++;
                if (out === 'chase') { wins++; chaseWins++; res = 'W'; }
                else if (out === 'bat1st') { losses++; res = 'L'; }
                else if (out === 'tied') { ties++; res = 'T'; }
            }
            if (out !== 'pending') form.push(res);

            const myR = toNum(myInn?.runs, 0), oppR = toNum(oppInn?.runs, 0);
            const myW = toNum(myInn?.wkts, 0), oppW = toNum(oppInn?.wkts, 0);
            if (myR > 0) runsFor.push(myR);
            if (oppR > 0) runsAgainst.push(oppR);
            wktsLost.push(myW);
            wktsTaken.push(oppW);

            // Bowling attack wickets taken = wickets recorded in opponent's batting innings
            bowlPaceWkts += toNum(oppInn?.pacers, 0);
            bowlSpinWkts += toNum(oppInn?.spinners, 0);
            // Batting vulnerability = pace/spin wickets recorded in own batting innings
            batPaceWktsConceded += toNum(myInn?.pacers, 0);
            batSpinWktsConceded += toNum(myInn?.spinners, 0);

            const norm = normalizeInningsPhases(myInn);
            if (norm.p1_6 !== null) ppBat.push(norm.p1_6);
            if (norm.middle_7_15 !== null) midBat.push(norm.middle_7_15);
            if (norm.p16_20 !== null) {
                deathBat.push(norm.p16_20);
                if (myW >= 5) deathCollapsedRuns.push(norm.p16_20);
            }
        });

        const decided = wins + losses;
        const winPct = decided > 0 ? round1((wins / decided) * 100) : null;
        const avgBat = round1(mean(runsFor));
        const avgBowlConceded = round1(mean(runsAgainst));
        const avgWktsLost = round1(mean(wktsLost));
        const avgWktsTaken = round1(mean(wktsTaken));

        // Batting depth proxy: runs per wicket lost + lower-order death resilience
        const runsPerWkt = (avgBat !== null && avgWktsLost > 0) ? round1(avgBat / Math.max(1, avgWktsLost)) : null;
        const recent5 = form.slice(-5);
        const recent5Wins = recent5.filter(x => x === 'W').length;

        // Strength ratings (0-100) relative to realistic T20 scale
        const batRating = avgBat !== null ? round0(clamp(((avgBat - 115) / 95) * 100, 15, 98)) : null;
        const bowlRating = avgBowlConceded !== null
            ? round0(clamp((((205 - avgBowlConceded) / 85) * 70) + ((avgWktsTaken / 10) * 30), 15, 98))
            : null;
        const depthRating = runsPerWkt !== null
            ? round0(clamp(((runsPerWkt - 14) / 30) * 100, 15, 98))
            : null;

        return {
            name: teamName,
            sampleSize: n,
            wins, losses, ties, decided, winPct,
            bat1Record: `${bat1Wins}/${bat1Count}`,
            chaseRecord: `${chaseWins}/${chaseCount}`,
            avgBat,
            avgBowlConceded,
            netRunDiff: (avgBat !== null && avgBowlConceded !== null) ? round1(avgBat - avgBowlConceded) : null,
            avgWktsLost,
            avgWktsTaken,
            runsPerWkt,
            batRating,
            bowlRating,
            depthRating,
            recentForm: recent5,
            recentFormWinPct: recent5.length ? round0((recent5Wins / recent5.length) * 100) : null,
            phases: {
                pp: round1(mean(ppBat)),
                middle: round1(mean(midBat)),
                death: round1(mean(deathBat)),
                deathUnderPressure: round1(mean(deathCollapsedRuns))
            },
            paceSpin: {
                bowlPacePerMatch: round2(bowlPaceWkts / n),
                bowlSpinPerMatch: round2(bowlSpinWkts / n),
                concededPacePerMatch: round2(batPaceWktsConceded / n),
                concededSpinPerMatch: round2(batSpinWktsConceded / n),
                bowlPaceTotal: bowlPaceWkts,
                bowlSpinTotal: bowlSpinWkts
            }
        };
    }

    function compareTeams(teamAName, teamBName, allMatches, formatFilter, pitchAnalysis) {
        if (!teamAName || !teamBName || teamAName.toLowerCase() === teamBName.toLowerCase()) {
            return {
                available: false,
                reason: 'Select two distinct teams in the Match Setup bar to unlock Team Comparison, H2H, and Matchup Win Probability.'
            };
        }

        const teamA = buildTeamProfile(teamAName, allMatches, formatFilter);
        const teamB = buildTeamProfile(teamBName, allMatches, formatFilter);

        // Head-to-Head
        const aLow = teamAName.trim().toLowerCase();
        const bLow = teamBName.trim().toLowerCase();
        const h2hMatches = sortMatchesChronological(allMatches.filter(m => {
            const fmtOk = (!formatFilter || formatFilter === 'All' || m.format === formatFilter);
            const t1 = String(m.team1 || '').trim().toLowerCase();
            const t2 = String(m.team2 || '').trim().toLowerCase();
            return fmtOk && ((t1 === aLow && t2 === bLow) || (t1 === bLow && t2 === aLow));
        }));

        let aH2HWins = 0, bH2HWins = 0, h2hTies = 0;
        h2hMatches.forEach(m => {
            const out = getMatchOutcome(m);
            const t1IsA = String(m.team1 || '').trim().toLowerCase() === aLow;
            if (out === 'bat1st') { if (t1IsA) aH2HWins++; else bH2HWins++; }
            else if (out === 'chase') { if (t1IsA) bH2HWins++; else aH2HWins++; }
            else if (out === 'tied') h2hTies++;
        });

        // Matchup Advantages (purely data-derived)
        const advantages = [];
        if (teamA.avgBat !== null && teamB.avgBat !== null) {
            const diff = round1(teamA.avgBat - teamB.avgBat);
            if (Math.abs(diff) >= 6) {
                advantages.push(`${diff > 0 ? teamA.name : teamB.name} hold a +${Math.abs(diff)} run batting average edge.`);
            }
        }
        if (teamA.avgBowlConceded !== null && teamB.avgBowlConceded !== null) {
            const diff = round1(teamB.avgBowlConceded - teamA.avgBowlConceded);
            if (Math.abs(diff) >= 6) {
                advantages.push(`${diff > 0 ? teamA.name : teamB.name} concede ${Math.abs(diff)} fewer runs/match on average.`);
            }
        }
        if (pitchAnalysis?.spinPct !== null && pitchAnalysis.spinPct >= 42 && teamA.sampleSize > 0 && teamB.sampleSize > 0) {
            const spinDiff = round2(teamA.paceSpin.bowlSpinPerMatch - teamB.paceSpin.bowlSpinPerMatch);
            if (Math.abs(spinDiff) >= 0.4) {
                advantages.push(`Spin-pitch alignment: ${spinDiff > 0 ? teamA.name : teamB.name} take +${Math.abs(spinDiff)} more spin wkts/match.`);
            }
        }
        if (pitchAnalysis?.pacePct !== null && pitchAnalysis.pacePct >= 62 && teamA.sampleSize > 0 && teamB.sampleSize > 0) {
            const paceDiff = round2(teamA.paceSpin.bowlPacePerMatch - teamB.paceSpin.bowlPacePerMatch);
            if (Math.abs(paceDiff) >= 0.4) {
                advantages.push(`Pace-pitch alignment: ${paceDiff > 0 ? teamA.name : teamB.name} take +${Math.abs(paceDiff)} more pace wkts/match.`);
            }
        }
        if (h2hMatches.length >= 2 && aH2HWins !== bH2HWins) {
            advantages.push(`Head-to-Head edge: ${aH2HWins > bH2HWins ? teamA.name : teamB.name} lead ${Math.max(aH2HWins, bH2HWins)}–${Math.min(aH2HWins, bH2HWins)}.`);
        }

        const minSample = Math.min(teamA.sampleSize, teamB.sampleSize);
        return {
            available: true,
            teamA,
            teamB,
            h2h: {
                total: h2hMatches.length,
                teamAWins: aH2HWins,
                teamBWins: bH2HWins,
                ties: h2hTies,
                recent: h2hMatches.slice(-5).reverse()
            },
            advantages,
            confidence: computeConfidence(minSample)
        };
    }

    // =========================================================================
    // FEATURE 5: SCORE PREDICTION
    // =========================================================================
    function predictScore(scopedMatches, venueAnalysis, phaseAnalysis, teamComp, tossMode) {
        const inn1Scores = scopedMatches.map(m => toNum(m.inn1?.runs, 0)).filter(x => x > 0);
        const n = inn1Scores.length;
        if (n === 0) {
            return {
                available: false,
                sampleSize: 0,
                confidence: computeConfidence(0)
            };
        }

        const baseAvg = mean(inn1Scores);
        const sd = stdDev(inn1Scores) || 14; // Minimum natural T20 dispersion if n=1

        // Team-adjusted 1st innings projection (Bayesian shrinkage prevents overfitting small samples)
        let teamAdj = 0;
        let battingTeamLabel = 'Venue Average (No Team Selected)';
        if (teamComp?.available) {
            const batTeam = tossMode === 'teamB_bat1' ? teamComp.teamB : (tossMode === 'teamA_bat1' ? teamComp.teamA : null);
            const bowlTeam = tossMode === 'teamB_bat1' ? teamComp.teamA : (tossMode === 'teamA_bat1' ? teamComp.teamB : null);

            if (batTeam && bowlTeam && batTeam.avgBat !== null && bowlTeam.avgBowlConceded !== null) {
                const wBat = batTeam.sampleSize / (batTeam.sampleSize + 5);
                const wBowl = bowlTeam.sampleSize / (bowlTeam.sampleSize + 5);
                const batDelta = (batTeam.avgBat - baseAvg) * wBat * 0.45;
                const bowlDelta = (bowlTeam.avgBowlConceded - baseAvg) * wBowl * 0.45;
                teamAdj = clamp(batDelta + bowlDelta, -22, 22);
                battingTeamLabel = `${batTeam.name} batting 1st vs ${bowlTeam.name}`;
            } else if (teamComp.teamA.avgBat !== null && teamComp.teamB.avgBat !== null) {
                const combinedBat = (teamComp.teamA.avgBat + teamComp.teamB.avgBat) / 2;
                const w = Math.min(teamComp.teamA.sampleSize, teamComp.teamB.sampleSize) / (Math.min(teamComp.teamA.sampleSize, teamComp.teamB.sampleSize) + 6);
                teamAdj = clamp((combinedBat - baseAvg) * w * 0.35, -15, 15);
                battingTeamLabel = `Pre-Toss Blend (${teamComp.teamA.name} / ${teamComp.teamB.name})`;
            }
        }

        const expected1st = round0(baseAvg + teamAdj);
        const rangeHalf = Math.max(8, Math.round(sd * 0.65));
        const rangeLow = Math.max(60, expected1st - rangeHalf);
        const rangeHigh = expected1st + rangeHalf;

        // Scenarios derived from real historical percentiles (or SD fallback if n < 4)
        const minScenario = n >= 4 ? round0(percentile(inn1Scores, 15) + teamAdj * 0.7) : Math.max(60, round0(expected1st - sd * 1.15));
        const normalScenario = expected1st;
        const highScenario = n >= 4 ? round0(percentile(inn1Scores, 85) + teamAdj * 0.7) : round0(expected1st + sd * 1.15);

        // Phase-wise projections reconciled to equal Expected 1st Innings Score
        const ppBase = phaseAnalysis.inn1.powerplay.avgRuns;
        const midBase = phaseAnalysis.inn1.middle.avgRuns;
        const deathBase = phaseAnalysis.inn1.death.avgRuns;

        let phaseProjections = null;
        if (ppBase !== null && midBase !== null && deathBase !== null && (ppBase + midBase + deathBase) > 0) {
            const rawSum = ppBase + midBase + deathBase;
            const ppProj = round0((ppBase / rawSum) * expected1st);
            const midProj = round0((midBase / rawSum) * expected1st);
            const deathProj = Math.max(0, expected1st - ppProj - midProj);
            phaseProjections = {
                available: true,
                powerplay: ppProj,
                middle: midProj,
                death: deathProj,
                sampleSize: Math.min(
                    phaseAnalysis.inn1.powerplay.runSample,
                    phaseAnalysis.inn1.middle.runSample,
                    phaseAnalysis.inn1.death.runSample
                ),
                source: 'Reconciled from actual venue phase splits'
            };
        } else {
            phaseProjections = {
                available: false,
                note: 'Log complete 1–6o, 7–10o, 11–15o, and 16–20o runs in scorecards to unlock exact phase-reconciled projections.'
            };
        }

        return {
            available: true,
            sampleSize: n,
            confidence: computeConfidence(n),
            battingTeamLabel,
            expected1st,
            teamAdjustment: round1(teamAdj),
            range: { low: rangeLow, high: rangeHigh },
            scenarios: {
                minimum: Math.min(minScenario, rangeLow),
                normal: normalScenario,
                high: Math.max(highScenario, rangeHigh)
            },
            parScore: venueAnalysis.parScore,
            phaseProjections
        };
    }

    // =========================================================================
    // FEATURE 7: WIN PROBABILITY
    // =========================================================================
    function sigmoid(z) {
        return 1 / (1 + Math.exp(-z));
    }

    function calculateWinProbability(venueAnalysis, pitchAnalysis, teamComp, tossMode) {
        // Case 1: No two teams selected -> show pure Batting 1st vs Chasing Win Probability
        if (!teamComp || !teamComp.available) {
            const bat1 = venueAnalysis.bat1stWinPct;
            const chase = venueAnalysis.chaseWinPct;
            if (bat1 === null || chase === null) {
                return {
                    mode: 'venue_only',
                    available: false,
                    confidence: computeConfidence(0),
                    reasoning: ['No decided matches found in the current filter.']
                };
            }
            return {
                mode: 'venue_only',
                available: true,
                labelA: 'Batting 1st',
                labelB: 'Chasing (2nd)',
                probA: round1(bat1),
                probB: round1(chase),
                tossImpactPct: round1(Math.abs(bat1 - chase) / 2),
                bat1stAdvantagePct: round1(bat1 - 50),
                confidence: computeConfidence(venueAnalysis.decidedCount),
                sampleSize: venueAnalysis.decidedCount,
                reasoning: [
                    `Based on ${venueAnalysis.decidedCount} decided matches: Batting 1st won ${venueAnalysis.bat1stWins} (${bat1}%) vs Chasing ${venueAnalysis.chaseWins} (${chase}%).`,
                    'Select Team A and Team B above to compute head-to-head team win probabilities.'
                ]
            };
        }

        // Case 2: Full Team A vs Team B Statistical Model
        const A = teamComp.teamA;
        const B = teamComp.teamB;
        const reasoning = [];
        let logit = 0;

        // 1. Overall Win Rate & Net Run Differential (Bayesian smoothed)
        if (A.sampleSize > 0 && B.sampleSize > 0) {
            const aSmoothedWin = (A.wins + 2.5) / (A.decided + 5);
            const bSmoothedWin = (B.wins + 2.5) / (B.decided + 5);
            const winDiff = aSmoothedWin - bSmoothedWin;
            const cWin = winDiff * 2.2;
            logit += cWin;
            reasoning.push(`Historical Win Rate (smoothed): ${A.name} ${A.wins}/${A.decided} vs ${B.name} ${B.wins}/${B.decided} (${cWin >= 0 ? '+' : ''}${round1(cWin * 12)}% lean).`);

            if (A.netRunDiff !== null && B.netRunDiff !== null) {
                const nrdWeight = Math.min(A.sampleSize, B.sampleSize) / (Math.min(A.sampleSize, B.sampleSize) + 4);
                const cNrd = clamp((A.netRunDiff - B.netRunDiff) * 0.022 * nrdWeight, -0.55, 0.55);
                logit += cNrd;
                reasoning.push(`Net Scoring Margin: ${A.name} (${A.netRunDiff >= 0 ? '+' : ''}${A.netRunDiff}) vs ${B.name} (${B.netRunDiff >= 0 ? '+' : ''}${B.netRunDiff}).`);
            }
        } else {
            reasoning.push(`Limited team match history (${A.name}: ${A.sampleSize}m, ${B.name}: ${B.sampleSize}m) — baseline anchored near 50/50.`);
        }

        // 2. Recent Form (Last 5)
        if (A.recentFormWinPct !== null && B.recentFormWinPct !== null) {
            const cForm = ((A.recentFormWinPct - B.recentFormWinPct) / 100) * 0.55;
            logit += cForm;
            if (Math.abs(cForm) >= 0.08) {
                reasoning.push(`Recent 5-Match Form: ${A.name} (${A.recentForm.join('')}) vs ${B.name} (${B.recentForm.join('')}).`);
            }
        }

        // 3. Head-to-Head Edge
        if (teamComp.h2h.total > 0) {
            const h2hDiff = (teamComp.h2h.teamAWins - teamComp.h2h.teamBWins) / (teamComp.h2h.total + 3);
            const cH2H = h2hDiff * 0.9;
            logit += cH2H;
            reasoning.push(`Head-to-Head: ${A.name} ${teamComp.h2h.teamAWins}–${teamComp.h2h.teamBWins} ${B.name} (${teamComp.h2h.total}m).`);
        }

        // 4. Venue Toss / Batting-First vs Chasing Impact
        let tossLogit = 0;
        let tossImpactPct = 0;
        if (venueAnalysis.decidedCount >= 2 && venueAnalysis.bat1stWinPct !== null) {
            const venueWeight = venueAnalysis.decidedCount / (venueAnalysis.decidedCount + 5);
            const bat1Edge = ((venueAnalysis.bat1stWinPct - 50) / 50) * 0.75 * venueWeight;
            if (tossMode === 'teamA_bat1') {
                tossLogit = bat1Edge;
                reasoning.push(`Toss Impact (${A.name} Bat 1st): Venue 1st-bat win rate is ${venueAnalysis.bat1stWinPct}% (${venueAnalysis.decidedCount}m).`);
            } else if (tossMode === 'teamB_bat1') {
                tossLogit = -bat1Edge;
                reasoning.push(`Toss Impact (${B.name} Bat 1st / ${A.name} Chase): Venue chase win rate is ${venueAnalysis.chaseWinPct}% (${venueAnalysis.decidedCount}m).`);
            } else {
                reasoning.push(`Pre-Toss Neutral: Venue bias is ${venueAnalysis.bat1stWinPct}% Bat 1st vs ${venueAnalysis.chaseWinPct}% Chase.`);
            }
            const probWithoutToss = sigmoid(logit) * 100;
            const probWithToss = sigmoid(logit + Math.abs(bat1Edge)) * 100;
            tossImpactPct = round1(Math.abs(probWithToss - probWithoutToss));
        }

        // 5. Pitch Bowling-Style Alignment
        if (pitchAnalysis?.spinPct !== null && A.sampleSize > 0 && B.sampleSize > 0) {
            const spinWeight = (pitchAnalysis.spinPct - 35) / 40; // Positive on spin-heavy tracks
            const cPitch = clamp((A.paceSpin.bowlSpinPerMatch - B.paceSpin.bowlSpinPerMatch) * spinWeight * 0.14, -0.25, 0.25);
            if (Math.abs(cPitch) >= 0.05) {
                logit += cPitch;
                reasoning.push(`Pitch-Attack Matchup: Surface is ${pitchAnalysis.spinPct}% spin — slight edge to ${cPitch > 0 ? A.name : B.name}.`);
            }
        }

        const finalProbA = round1(clamp(sigmoid(logit + tossLogit) * 100, 5, 95));
        const finalProbB = round1(100 - finalProbA);

        const combinedSample = Math.min(
            Math.max(A.sampleSize, 0) + Math.max(B.sampleSize, 0),
            venueAnalysis.sampleSize + A.sampleSize + B.sampleSize
        );
        const effSample = Math.min(venueAnalysis.sampleSize || 1, Math.min(A.sampleSize, B.sampleSize));

        return {
            mode: 'matchup',
            available: true,
            labelA: A.name,
            labelB: B.name,
            probA: finalProbA,
            probB: finalProbB,
            preTossProbA: round1(clamp(sigmoid(logit) * 100, 5, 95)),
            tossMode,
            tossImpactPct,
            bat1stAdvantagePct: venueAnalysis.bat1stWinPct !== null ? round1(venueAnalysis.bat1stWinPct - 50) : null,
            sampleSize: combinedSample,
            confidence: computeConfidence(effSample),
            reasoning
        };
    }

    // =========================================================================
    // FEATURE 8 & 9: LIVE MATCH ANALYSIS + ADVANCED TRADING INTELLIGENCE
    // =========================================================================
    function getExpectedAtOver(decOvers, maxOvers, innPhaseStats, fallbackTotal) {
        // Builds piecewise cumulative expected runs & wickets from actual venue phase stats
        const pp = innPhaseStats?.powerplay?.avgRuns;
        const m1 = innPhaseStats?.middle7_10?.avgRuns;
        const m2 = innPhaseStats?.middle11_15?.avgRuns;
        const dth = innPhaseStats?.death?.avgRuns;

        const wPP = innPhaseStats?.powerplay?.avgWkts ?? 1.5;
        const wM1 = innPhaseStats?.middle7_10?.avgWkts ?? 1.1;
        const wM2 = innPhaseStats?.middle11_15?.avgWkts ?? 1.5;
        const wDth = innPhaseStats?.death?.avgWkts ?? 2.4;

        let segs;
        if (maxOvers === 20 && pp !== null && m1 !== null && m2 !== null && dth !== null) {
            segs = [
                { start: 0, end: 6, runs: pp, wkts: wPP },
                { start: 6, end: 10, runs: m1, wkts: wM1 },
                { start: 10, end: 15, runs: m2, wkts: wM2 },
                { start: 15, end: 20, runs: dth, wkts: wDth }
            ];
        } else {
            const total = fallbackTotal || (maxOvers === 50 ? 275 : 165);
            if (maxOvers === 20) {
                segs = [
                    { start: 0, end: 6, runs: total * 0.295, wkts: 1.5 },
                    { start: 6, end: 10, runs: total * 0.185, wkts: 1.1 },
                    { start: 10, end: 15, runs: total * 0.245, wkts: 1.5 },
                    { start: 15, end: 20, runs: total * 0.275, wkts: 2.4 }
                ];
            } else {
                segs = [{ start: 0, end: maxOvers, runs: total, wkts: 7.0 }];
            }
        }

        let expRuns = 0, expWkts = 0, remExpRuns = 0;
        const totalCurveRuns = segs.reduce((a, s) => a + s.runs, 0);

        segs.forEach(s => {
            const span = s.end - s.start;
            if (decOvers >= s.end) {
                expRuns += s.runs;
                expWkts += s.wkts;
            } else if (decOvers > s.start) {
                const frac = (decOvers - s.start) / span;
                expRuns += s.runs * frac;
                expWkts += s.wkts * frac;
                remExpRuns += s.runs * (1 - frac);
            } else {
                remExpRuns += s.runs;
            }
        });

        // Current phase metadata
        let currentPhase = 'Powerplay (1–6)';
        let currentPhaseExpectedRR = segs[0].runs / (segs[0].end - segs[0].start);
        let currentPhaseWktRate = segs[0].wkts / (segs[0].end - segs[0].start);
        for (const s of segs) {
            if (decOvers <= s.end) {
                if (s.start === 0) currentPhase = 'Powerplay (1–6)';
                else if (s.start === 6) currentPhase = 'Early Middle (7–10)';
                else if (s.start === 10) currentPhase = 'Late Middle (11–15)';
                else currentPhase = 'Death Overs (16–20)';
                currentPhaseExpectedRR = s.runs / (s.end - s.start);
                currentPhaseWktRate = s.wkts / (s.end - s.start);
                break;
            }
        }

        return {
            expRuns,
            expWkts,
            remExpRuns,
            totalCurveRuns,
            currentPhase,
            currentPhaseExpectedRR,
            currentPhaseWktRate,
            segments: segs
        };
    }

    function parseMarketOddsToDecimal(rawInput) {
        if (rawInput === null || rawInput === undefined || String(rawInput).trim() === '') return null;
        const val = Number(rawInput);
        if (isNaN(val) || val <= 0) return null;
        // Support Indian Bhav / Paise notation (e.g., 65 -> 1.65 decimal) if >= 10 and <= 99,
        // or Decimal Odds (e.g., 1.85, 2.40). Values between 1.01 and 9.99 are decimal.
        if (val >= 1.01 && val < 10) return round2(val);
        if (val >= 10 && val <= 99) return round2(1 + val / 100);
        if (val >= 100) return round2(1 + val / 100);
        return null;
    }

    function analyzeLiveAndTrading(liveInput, venueAnalysis, phaseAnalysis, scorePred, winProb, format) {
        if (!liveInput || !liveInput.enabled) {
            return { enabled: false };
        }

        const maxOvers = getFormatMaxOvers(format || 'T20');
        const innings = liveInput.innings === 2 ? 2 : 1;
        const runs = Math.max(0, toNum(liveInput.runs, 0));
        const wkts = clamp(toNum(liveInput.wkts, 0), 0, 10);
        const decOvers = clamp(cricketOversToDecimal(liveInput.overs), 0, maxOvers);
        const target = innings === 2 ? toNum(liveInput.target, null) : null;
        const recentRuns3Ov = toNum(liveInput.recentRuns, null);
        const recentWkts3Ov = toNum(liveInput.recentWkts, null);

        const ballsBowled = decimalOversToBalls(decOvers);
        const totalBalls = maxOvers * 6;
        const ballsRemaining = Math.max(0, totalBalls - ballsBowled);
        const oversRemaining = ballsRemaining / 6;

        const innPhases = innings === 2 ? phaseAnalysis.inn2 : phaseAnalysis.inn1;
        const fallbackTotal = scorePred?.expected1st || venueAnalysis?.avg1st || 165;
        const curve = getExpectedAtOver(decOvers, maxOvers, innPhases, fallbackTotal);

        const crr = decOvers > 0 ? round2(runs / decOvers) : 0;
        const expRR = decOvers > 0 ? round2(curve.expRuns / decOvers) : round2(curve.currentPhaseExpectedRR);
        const runDelta = round1(runs - curve.expRuns);
        const wktDelta = round1(wkts - curve.expWkts);

        // Wicket-in-hand resource multiplier (DLS-inspired non-linear decay)
        const wktsRemaining = Math.max(0, 10 - wkts);
        const wktFactor = wkts >= 10 ? 0 : clamp(0.32 + 0.78 * Math.pow(wktsRemaining / 10, 0.58), 0.25, 1.08);

        // Scoring tempo multiplier (blends current scoring pace smoothly with venue remaining expectation)
        const paceRatio = (decOvers >= 3 && curve.expRuns > 10)
            ? clamp(runs / curve.expRuns, 0.68, 1.38)
            : 1.0;
        const blendPace = 0.55 + 0.45 * paceRatio;

        const projectedRemaining = (wkts >= 10 || oversRemaining <= 0)
            ? 0
            : curve.remExpRuns * wktFactor * blendPace;

        const projectedScore = round0(runs + projectedRemaining);

        // 2nd Innings Chase Metrics
        let runsNeeded = null, rrr = null, chaseDifficulty = null;
        if (innings === 2 && target !== null && target > 0) {
            runsNeeded = Math.max(0, target - runs);
            rrr = oversRemaining > 0 ? round2(runsNeeded / oversRemaining) : (runsNeeded === 0 ? 0 : 99.9);
            const expRemRR = oversRemaining > 0 ? (curve.remExpRuns / oversRemaining) : 0;
            chaseDifficulty = round2(rrr - expRemRR);
        }

        // Momentum Analysis (-100 to +100)
        const recentRR = (recentRuns3Ov !== null && decOvers >= 1) ? (recentRuns3Ov / Math.min(3, decOvers)) : crr;
        const accelDelta = round2(recentRR - curve.currentPhaseExpectedRR);
        let momentumRaw = ((crr - expRR) * 14) + (accelDelta * 10) - (wktDelta * 14);
        if (recentWkts3Ov !== null) momentumRaw -= recentWkts3Ov * 16;
        const momentumScore = round0(clamp(momentumRaw, -100, 100));

        let momentumLabel = 'Neutral / Balanced';
        if (momentumScore >= 35) momentumLabel = 'Strong Batting Surge';
        else if (momentumScore >= 12) momentumLabel = 'Batting Control';
        else if (momentumScore <= -35) momentumLabel = 'Bowling Dominance / Collapse Pressure';
        else if (momentumScore <= -12) momentumLabel = 'Bowling Squeeze';

        // Wicket-Loss Risk & Batting Collapse Indicators
        const collapseFlags = [];
        let riskPoints = 20;
        if (decOvers <= 6 && wkts >= 3) {
            collapseFlags.push(`Powerplay collapse (${wkts} wkts down inside 6 ov)`);
            riskPoints += 32;
        }
        if (wktDelta >= 1.5) {
            collapseFlags.push(`+${wktDelta} more wickets lost than venue average at ${liveInput.overs} ov`);
            riskPoints += 22;
        }
        if (recentWkts3Ov !== null && recentWkts3Ov >= 2) {
            collapseFlags.push(`Wicket cluster: ${recentWkts3Ov} wickets fell in last 3 overs`);
            riskPoints += 28;
        }
        if (wkts >= 6 && oversRemaining >= 4) {
            collapseFlags.push(`Lower order / tail exposed (${wkts} down with ${round1(oversRemaining)} ov left)`);
            riskPoints += 25;
        }
        if (innings === 2 && rrr !== null && rrr >= 12 && oversRemaining >= 2) {
            collapseFlags.push(`High scoreboard pressure (RRR ${rrr} forces high-risk shots)`);
            riskPoints += 18;
        }
        if (curve.currentPhaseWktRate >= 0.42) {
            riskPoints += 12;
        }
        const wicketRiskScore = clamp(round0(riskPoints), 5, 98);
        let wicketRiskLabel = 'Low';
        if (wicketRiskScore >= 72) wicketRiskLabel = 'Critical';
        else if (wicketRiskScore >= 50) wicketRiskLabel = 'Elevated';
        else if (wicketRiskScore >= 30) wicketRiskLabel = 'Moderate';

        // Live Updated Win Probability (for Batting Team vs Bowling Team)
        const preProbBat = (() => {
            if (!winProb?.available) return 50;
            if (winProb.mode === 'venue_only') return innings === 1 ? winProb.probA : winProb.probB;
            if (winProb.tossMode === 'teamB_bat1') return innings === 1 ? winProb.probB : winProb.probA;
            return innings === 1 ? winProb.probA : winProb.probB;
        })();

        const preLogit = Math.log(clamp(preProbBat, 5, 95) / (100 - clamp(preProbBat, 5, 95)));
        let liveLogit = preLogit;
        const parBenchmark = scorePred?.parScore || venueAnalysis?.parScore || fallbackTotal;

        if (innings === 1) {
            const projVsPar = projectedScore - parBenchmark;
            const progressWeight = clamp(decOvers / maxOvers, 0.12, 1);
            liveLogit = preLogit * (1 - progressWeight * 0.45) + (projVsPar * 0.055 * (0.45 + 0.55 * progressWeight));
        } else if (target !== null && target > 0) {
            if (runs >= target) {
                liveLogit = 6;
            } else if (wkts >= 10 || ballsRemaining === 0) {
                liveLogit = -6;
            } else {
                const marginProj = projectedScore - target;
                const progressWeight = clamp(decOvers / maxOvers, 0.15, 1);
                const wktPenalty = wkts >= 7 ? (wkts - 6) * 0.48 : 0;
                liveLogit = preLogit * (1 - progressWeight * 0.65) + (marginProj * 0.085) - wktPenalty;
            }
        }

        const liveBatWinProb = round1(clamp(sigmoid(liveLogit) * 100, 1, 99));
        const liveBowlWinProb = round1(100 - liveBatWinProb);

        // Market Odds Comparison (Trading Intelligence)
        const decOddsBat = parseMarketOddsToDecimal(liveInput.oddsBat);
        const decOddsBowl = parseMarketOddsToDecimal(liveInput.oddsBowl);
        let marketComparison = { available: false };

        if (decOddsBat !== null || decOddsBowl !== null) {
            const rawImpBat = decOddsBat ? (100 / decOddsBat) : null;
            const rawImpBowl = decOddsBowl ? (100 / decOddsBowl) : null;
            let impliedBat = rawImpBat, impliedBowl = rawImpBowl, overroundPct = null;

            if (rawImpBat !== null && rawImpBowl !== null) {
                const sumImp = rawImpBat + rawImpBowl;
                overroundPct = round1(sumImp - 100);
                impliedBat = round1((rawImpBat / sumImp) * 100);
                impliedBowl = round1((rawImpBowl / sumImp) * 100);
            } else if (rawImpBat !== null) {
                impliedBat = round1(rawImpBat);
                impliedBowl = round1(100 - impliedBat);
            } else {
                impliedBowl = round1(rawImpBowl);
                impliedBat = round1(100 - impliedBowl);
            }

            const fairOddsBat = round2(100 / clamp(liveBatWinProb, 2, 98));
            const fairOddsBowl = round2(100 / clamp(liveBowlWinProb, 2, 98));
            const edgeBat = round1(liveBatWinProb - impliedBat);
            const edgeBowl = round1(liveBowlWinProb - impliedBowl);

            let mispricingSignal = 'Aligned with Statistical Fair Value';
            const absEdge = Math.abs(edgeBat);
            const lowConf = (venueAnalysis.sampleSize < 4);

            if (lowConf) {
                mispricingSignal = `Statistical divergence (${edgeBat >= 0 ? '+' : ''}${edgeBat}%), but LOW sample confidence — do not rely blindly.`;
            } else if (absEdge >= 7) {
                const side = edgeBat > 0 ? 'Batting Side' : 'Bowling Side';
                mispricingSignal = `Potential Market Discrepancy: Model rates ${side} +${absEdge}% higher than market implied probability (informational variance, not guaranteed).`;
            } else if (absEdge >= 3.5) {
                const side = edgeBat > 0 ? 'Batting Side' : 'Bowling Side';
                mispricingSignal = `Mild Variance: ${side} shows +${absEdge}% model-vs-market gap.`;
            }

            marketComparison = {
                available: true,
                decOddsBat, decOddsBowl,
                impliedBat, impliedBowl,
                overroundPct,
                fairOddsBat, fairOddsBowl,
                edgeBat, edgeBowl,
                mispricingSignal
            };
        }

        return {
            enabled: true,
            innings,
            runs, wkts, overs: liveInput.overs, decOvers: round2(decOvers),
            oversRemaining: round1(oversRemaining),
            ballsRemaining,
            target, runsNeeded,
            crr, expRR, rrr,
            chaseDifficulty,
            currentPhase: curve.currentPhase,
            expectedAtOver: { runs: round1(curve.expRuns), wkts: round1(curve.expWkts) },
            performanceDelta: { runs: runDelta, wkts: wktDelta },
            projectedScore,
            parBenchmark,
            momentum: { score: momentumScore, label: momentumLabel, accelDelta },
            wicketRisk: { score: wicketRiskScore, label: wicketRiskLabel, collapseFlags },
            liveWinProb: {
                battingTeam: liveBatWinProb,
                bowlingTeam: liveBowlWinProb,
                preMatchBatting: preProbBat,
                shiftFromPreMatch: round1(liveBatWinProb - preProbBat)
            },
            trajectory: {
                segments: curve.segments,
                currentDecOver: round2(decOvers),
                currentRuns: runs,
                projectedFinal: projectedScore,
                maxOvers
            },
            marketComparison
        };
    }

    // =========================================================================
    // FEATURE 10: HISTORICAL MATCH SIMILARITY ENGINE
    // =========================================================================
    function findSimilarMatches(allMatches, context, liveAnalysis) {
        if (!allMatches || allMatches.length === 0) {
            return { matches: [], summary: null };
        }

        const format = context.format && context.format !== 'All' ? context.format : null;
        const venueLow = String(context.venue || '').trim().toLowerCase();
        const condLow = String(context.pitchCondition || '').trim().toLowerCase();
        const trackLow = String(context.pitchTrack || '').trim().toLowerCase();
        const tALow = String(context.teamA || '').trim().toLowerCase();
        const tBLow = String(context.teamB || '').trim().toLowerCase();

        const candidates = allMatches.filter(m => !format || m.format === format);
        if (candidates.length === 0) return { matches: [], summary: null };

        // Determine nearest phase checkpoint if live mode is active
        let liveCheckpoint = null;
        if (liveAnalysis?.enabled && liveAnalysis.decOvers >= 3) {
            const ov = liveAnalysis.decOvers;
            if (ov <= 8) liveCheckpoint = { key: 'p1_6', overs: 6, label: '6o' };
            else if (ov <= 12.5) liveCheckpoint = { key: 'cum10', overs: 10, label: '10o' };
            else liveCheckpoint = { key: 'cum15', overs: 15, label: '15o' };
        }

        const scored = candidates.map(m => {
            let score = 0;
            let maxPossible = 0;
            const reasons = [];

            // 1. Venue similarity (35 pts)
            if (venueLow) {
                maxPossible += 35;
                if (String(m.venue || '').trim().toLowerCase().includes(venueLow)) {
                    score += 35;
                    reasons.push('Same Venue');
                }
            }

            // 2. Pitch Track / Condition similarity (20 pts)
            if (trackLow || condLow) {
                maxPossible += 20;
                if (trackLow && String(m.pitchTrack || '').trim().toLowerCase().includes(trackLow)) {
                    score += 20;
                    reasons.push('Same Pitch Playlist');
                } else if (condLow && condLow !== 'all' && String(m.pitchCondition || '').trim().toLowerCase() === condLow) {
                    score += 18;
                    reasons.push(`Same Condition (${m.pitchCondition})`);
                }
            }

            // 3. Team overlap (25 pts)
            if (tALow || tBLow) {
                maxPossible += 25;
                const mt1 = String(m.team1 || '').trim().toLowerCase();
                const mt2 = String(m.team2 || '').trim().toLowerCase();
                const hasA = tALow && (mt1 === tALow || mt2 === tALow);
                const hasB = tBLow && (mt1 === tBLow || mt2 === tBLow);
                if (hasA && hasB) {
                    score += 25;
                    reasons.push('Exact H2H Matchup');
                } else if (hasA || hasB) {
                    score += 13;
                    reasons.push(`Involves ${hasA ? context.teamA : context.teamB}`);
                }
            }

            // 4. Live Game-State Situation Similarity (30 pts) OR Scoring Range Similarity (20 pts)
            if (liveCheckpoint) {
                const innKey = liveAnalysis.innings === 2 ? 'inn2' : 'inn1';
                const norm = normalizeInningsPhases(m[innKey]);
                let histRunsAtCp = null;
                if (liveCheckpoint.key === 'p1_6') histRunsAtCp = norm.p1_6;
                else if (liveCheckpoint.key === 'cum10' && norm.p1_6 !== null && norm.p7_10 !== null) histRunsAtCp = norm.p1_6 + norm.p7_10;
                else if (liveCheckpoint.key === 'cum15' && norm.p1_6 !== null && norm.middle_7_15 !== null) histRunsAtCp = norm.p1_6 + norm.middle_7_15;

                if (histRunsAtCp !== null) {
                    maxPossible += 30;
                    const scaledLiveRuns = (liveAnalysis.runs / Math.max(1, liveAnalysis.decOvers)) * liveCheckpoint.overs;
                    const diff = Math.abs(histRunsAtCp - scaledLiveRuns);
                    const pts = clamp(30 - diff * 1.1, 0, 30);
                    score += pts;
                    if (pts >= 18) reasons.push(`Similar ${liveCheckpoint.label} score (${histRunsAtCp})`);
                }
            } else if (context.expectedScore) {
                const r1 = toNum(m.inn1?.runs, 0);
                if (r1 > 0) {
                    maxPossible += 20;
                    const diff = Math.abs(r1 - context.expectedScore);
                    const pts = clamp(20 - diff * 0.65, 0, 20);
                    score += pts;
                    if (pts >= 13) reasons.push(`Similar scoring band (${r1})`);
                }
            }

            const similarityPct = maxPossible > 0 ? round0((score / maxPossible) * 100) : 50;
            return {
                match: m,
                similarityPct,
                reasons: reasons.length ? reasons : ['Same Format Baseline'],
                outcome: getMatchOutcome(m)
            };
        });

        const topMatches = scored
            .filter(x => x.similarityPct >= 35)
            .sort((a, b) => b.similarityPct - a.similarityPct)
            .slice(0, 5);

        if (topMatches.length === 0) {
            return { matches: [], summary: null };
        }

        const bat1Wins = topMatches.filter(x => x.outcome === 'bat1st').length;
        const chaseWins = topMatches.filter(x => x.outcome === 'chase').length;
        const avg1st = round0(mean(topMatches.map(x => toNum(x.match.inn1?.runs, 0)).filter(v => v > 0)));
        const avg2nd = round0(mean(topMatches.map(x => toNum(x.match.inn2?.runs, 0)).filter(v => v > 0)));

        return {
            matches: topMatches,
            summary: {
                count: topMatches.length,
                bat1Wins,
                chaseWins,
                avg1st,
                avg2nd,
                patternNote: chaseWins > bat1Wins
                    ? `${chaseWins} of ${topMatches.length} most similar historical games were won chasing (Avg 1st: ${avg1st ?? '-'}).`
                    : (bat1Wins > chaseWins
                        ? `${bat1Wins} of ${topMatches.length} most similar historical games were won batting first (Avg 1st: ${avg1st ?? '-'}).`
                        : `Even split (${bat1Wins} Bat 1st / ${chaseWins} Chase) across top ${topMatches.length} historical matches.`)
            }
        };
    }

    // =========================================================================
    // FEATURE 1: AI MATCH INTELLIGENCE (MASTER ORCHESTRATOR)
    // =========================================================================
    function runFullAnalysis({ allMatches = [], scopedMatches = [], context = {}, liveInput = { enabled: false } }) {
        const format = context.format || 'All';
        const baselineMatches = format === 'All'
            ? allMatches
            : allMatches.filter(m => m.format === format);

        const activeSlice = scopedMatches.length > 0 ? scopedMatches : baselineMatches;

        const venue = analyzeVenue(activeSlice);
        const pitch = analyzePitch(activeSlice, baselineMatches);
        const phases = analyzePhases(activeSlice, baselineMatches);
        const teams = compareTeams(context.teamA, context.teamB, allMatches, format, pitch);
        const scorePrediction = predictScore(activeSlice, venue, phases, teams, context.tossMode || 'neutral');
        const winProbability = calculateWinProbability(venue, pitch, teams, context.tossMode || 'neutral');
        const liveTrading = analyzeLiveAndTrading(liveInput, venue, phases, scorePrediction, winProbability, format === 'All' ? 'T20' : format);
        const similarity = findSimilarMatches(allMatches, {
            ...context,
            expectedScore: scorePrediction?.expected1st
        }, liveTrading);

        // Synthesize strictly tagged Executive Insights (Actual vs AI Projection)
        const insights = [];
        if (venue.sampleSize === 0) {
            insights.push({
                type: 'WARNING',
                text: 'No historical scorecards match the selected filters. Broaden Venue/League/Pitch filters or add scorecards.'
            });
        } else {
            if (venue.avg1st !== null) {
                insights.push({
                    type: 'ACTUAL',
                    text: `Across ${venue.sampleSize} historical match${venue.sampleSize === 1 ? '' : 'es'}, 1st innings averages ${venue.avg1st} (2nd: ${venue.avg2nd ?? '-'}). ${venue.decidedCount > 0 ? `Chase win rate: ${venue.chaseWinPct}% (${venue.chaseWins}/${venue.decidedCount}).` : ''}`
                });
            }
            if (pitch.pacePct !== null) {
                insights.push({
                    type: 'ACTUAL',
                    text: `Bowling split (${pitch.bowlerSampleSize}m): ${pitch.bowlingBiasLabel}. ${pitch.inningsAdvantage.label}.`
                });
            }
            if (scorePrediction.available) {
                insights.push({
                    type: 'PROJECTION',
                    text: `Projected 1st Innings Score: ${scorePrediction.expected1st} (Range ${scorePrediction.range.low}–${scorePrediction.range.high}, Par ~${scorePrediction.parScore ?? '-'}).`
                });
            }
            if (winProbability.available) {
                const fav = winProbability.probA >= winProbability.probB ? winProbability.labelA : winProbability.labelB;
                const favPct = Math.max(winProbability.probA, winProbability.probB);
                insights.push({
                    type: 'PROJECTION',
                    text: `Model leans ${fav} (${favPct}%) — Confidence: ${winProbability.confidence.level}.`
                });
            }
            if (liveTrading.enabled) {
                insights.push({
                    type: 'PROJECTION',
                    text: `LIVE (${liveTrading.runs}/${liveTrading.wkts} in ${liveTrading.overs} ov): Projected ${liveTrading.projectedScore} | Momentum: ${liveTrading.momentum.label} | Wicket Risk: ${liveTrading.wicketRisk.label}.`
                });
            }
            if (phases.legacyConvertedCount > 0) {
                insights.push({
                    type: 'ACTUAL',
                    text: `Data Integrity Guard auto-normalized ${phases.legacyConvertedCount} legacy cumulative innings record(s) into pure phase runs.`
                });
            }
        }

        return {
            generatedAt: new Date().toISOString(),
            sampleSize: activeSlice.length,
            totalDatabaseSize: allMatches.length,
            usingFallbackBaseline: scopedMatches.length === 0 && baselineMatches.length > 0,
            overallConfidence: venue.confidence,
            insights,
            venue,
            pitch,
            phases,
            scorePrediction,
            teams,
            winProbability,
            liveTrading,
            similarity
        };
    }

    return {
        runFullAnalysis,
        normalizeInningsPhases,
        cricketOversToDecimal,
        parseMarketOddsToDecimal,
        computeConfidence
    };
})();
