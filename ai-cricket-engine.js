/**
 * PitchStats Pro — AI Cricket Analysis, Prediction & Trading Intelligence Engine
 * Pure client-side statistical ES module (zero external APIs, zero fake data).
 * Strictly separates actual observed statistics from model predictions.
 */

export const FORMAT_BASELINES = {
    T20: {
        maxOvers: 20,
        avgScore: 164,
        stdDev: 24,
        rpo: 8.2,
        avgWkts: 6.4,
        phases: {
            powerplay: { overs: 6, rpo: 8.0, wkts: 1.5 },
            mid1: { overs: 4, rpo: 7.4, wkts: 1.2 },
            mid2: { overs: 5, rpo: 8.0, wkts: 1.5 },
            middle: { overs: 9, rpo: 7.73, wkts: 2.7 },
            death: { overs: 5, rpo: 9.6, wkts: 2.2 }
        }
    },
    ODI: {
        maxOvers: 50,
        avgScore: 272,
        stdDev: 38,
        rpo: 5.44,
        avgWkts: 7.5,
        phases: {
            powerplay: { overs: 10, rpo: 5.2, wkts: 1.6 },
            mid1: { overs: 10, rpo: 4.9, wkts: 1.4 },
            mid2: { overs: 20, rpo: 5.3, wkts: 2.2 },
            middle: { overs: 30, rpo: 5.17, wkts: 3.6 },
            death: { overs: 10, rpo: 7.1, wkts: 2.3 }
        }
    },
    Test: {
        maxOvers: 90,
        avgScore: 310,
        stdDev: 75,
        rpo: 3.3,
        avgWkts: 9.5,
        phases: {
            powerplay: { overs: 6, rpo: 3.1, wkts: 0.7 },
            mid1: { overs: 4, rpo: 3.2, wkts: 0.4 },
            mid2: { overs: 5, rpo: 3.3, wkts: 0.5 },
            middle: { overs: 9, rpo: 3.26, wkts: 0.9 },
            death: { overs: 5, rpo: 3.5, wkts: 0.6 }
        }
    }
};

// ============================================================================
// 1. STRICT VALIDATION & NORMALIZATION UTILITIES
// ============================================================================

export function safeNum(val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'object') {
        const inner = val.runs ?? val.value ?? null;
        return inner === null || inner === '' || isNaN(Number(inner)) ? null : Number(inner);
    }
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

export function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

export function round(val, decimals = 1) {
    if (!Number.isFinite(val)) return null;
    const f = Math.pow(10, decimals);
    return Math.round(val * f) / f;
}

export function mean(arr) {
    const valid = arr.filter(v => Number.isFinite(v));
    if (!valid.length) return null;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
}

export function median(arr) {
    const valid = arr.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (!valid.length) return null;
    const mid = Math.floor(valid.length / 2);
    return valid.length % 2 !== 0 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

export function stdDev(arr) {
    const valid = arr.filter(v => Number.isFinite(v));
    if (valid.length < 2) return null;
    const avg = mean(valid);
    const variance = valid.reduce((sum, v) => sum + Math.pow(v - avg, 2), 0) / valid.length;
    return Math.sqrt(variance);
}

export function oversToBalls(ov) {
    const n = safeNum(ov);
    if (n === null || n <= 0) return 0;
    const whole = Math.floor(n);
    const rawBalls = Math.round((n - whole) * 10);
    return whole * 6 + clamp(rawBalls, 0, 5);
}

export function ballsToOvers(balls) {
    const b = Math.max(0, Math.round(Number(balls) || 0));
    return Number(`${Math.floor(b / 6)}.${b % 6}`);
}

export function isUnlistedPitch(val) {
    const clean = String(val ?? '').trim().toLowerCase();
    return clean === '' || clean === '-' || clean === 'pitch' || clean === 'n/a' || clean === 'na' || clean === 'none' || clean === 'no pitch #';
}

export function cleanTeamName(name) {
    const s = String(name ?? '').trim();
    if (!s || s === '-' || s === 'Team 1' || s === 'Team 2') return null;
    return s;
}

export function getMatchOrderValue(m) {
    const num = parseInt(String(m?.matchNo || '').replace(/[^0-9]/g, ''), 10);
    if (!isNaN(num)) return num;
    if (m?.createdAt?.seconds) return m.createdAt.seconds;
    return 0;
}

export function getConfidence(sampleSize, completenessRatio = 1) {
    const n = Math.max(0, Number(sampleSize) || 0);
    if (n === 0) {
        return {
            level: 'NONE',
            label: 'No Data',
            score: 0,
            sampleSize: 0,
            isLowConfidence: true,
            warning: 'No historical matches available for this scope.'
        };
    }
    let baseScore;
    let level;
    let label;
    let warning = null;

    if (n < 3) {
        baseScore = 22;
        level = 'VERY_LOW';
        label = 'Very Low';
        warning = `Very small sample (n=${n}). Treat as directional only.`;
    } else if (n < 6) {
        baseScore = 46;
        level = 'LOW';
        label = 'Low';
        warning = `Small sample (n=${n}). Higher statistical variance expected.`;
    } else if (n < 12) {
        baseScore = 72;
        level = 'MEDIUM';
        label = 'Moderate';
    } else {
        baseScore = Math.min(95, 82 + Math.floor(Math.log2(n)));
        level = 'HIGH';
        label = 'High';
    }

    const adjusted = Math.round(clamp(baseScore * (0.65 + 0.35 * clamp(completenessRatio, 0, 1)), 5, 96));
    return {
        level,
        label,
        score: adjusted,
        sampleSize: n,
        isLowConfidence: level === 'NONE' || level === 'VERY_LOW' || level === 'LOW',
        warning
    };
}

/**
 * Strictly normalizes a single innings' phase runs and wickets.
 * GUARANTEES cumulative runs are never confused with individual phase runs.
 */
export function normalizeInnings(inn, format = 'T20') {
    const runs = Math.max(0, safeNum(inn?.runs) ?? 0);
    const wkts = clamp(safeNum(inn?.wkts) ?? 0, 0, 10);
    const overs = Math.max(0, safeNum(inn?.overs) ?? 0);
    const balls = oversToBalls(overs);
    const pacers = Math.max(0, safeNum(inn?.pacers) ?? 0);
    const spinners = Math.max(0, safeNum(inn?.spinners) ?? 0);

    const rawR = {
        ov6: (() => { const v = safeNum(inn?.ov6); return v !== null && v > 0 ? v : null; })(),
        ov10: (() => { const v = safeNum(inn?.ov10); return v !== null && v > 0 ? v : null; })(),
        ov15: (() => { const v = safeNum(inn?.ov15); return v !== null && v > 0 ? v : null; })(),
        ov20: (() => { const v = safeNum(inn?.ov20); return v !== null && v > 0 ? v : null; })()
    };

    const rawW = {
        ov6: (() => { const v = safeNum(inn?.ov6Wkt); return v !== null && v >= 0 ? v : null; })(),
        ov10: (() => { const v = safeNum(inn?.ov10Wkt); return v !== null && v >= 0 ? v : null; })(),
        ov15: (() => { const v = safeNum(inn?.ov15Wkt); return v !== null && v >= 0 ? v : null; })(),
        ov20: (() => { const v = safeNum(inn?.ov20Wkt); return v !== null && v >= 0 ? v : null; })()
    };

    let phaseMode = 'individual';
    let p6 = rawR.ov6;
    let p10 = rawR.ov10;
    let p15 = rawR.ov15;
    let p20 = rawR.ov20;
    let dataFlag = null;

    const presentRuns = [rawR.ov6, rawR.ov10, rawR.ov15, rawR.ov20].filter(v => v !== null);
    if (presentRuns.length >= 3 && runs > 0) {
        const sumPresent = presentRuns.reduce((a, b) => a + b, 0);
        const strictlyIncreasing =
            (rawR.ov6 !== null && rawR.ov10 !== null ? rawR.ov10 > rawR.ov6 : true) &&
            (rawR.ov10 !== null && rawR.ov15 !== null ? rawR.ov15 > rawR.ov10 : true) &&
            (rawR.ov15 !== null && rawR.ov20 !== null ? rawR.ov20 >= rawR.ov15 : true);

        const lastEntered = rawR.ov20 ?? rawR.ov15 ?? rawR.ov10;
        const looksCumulative =
            strictlyIncreasing &&
            sumPresent > runs * 1.45 &&
            lastEntered !== null &&
            Math.abs(lastEntered - runs) <= Math.max(15, runs * 0.15);

        if (looksCumulative) {
            phaseMode = 'converted_from_cumulative';
            p6 = rawR.ov6;
            p10 = (rawR.ov10 !== null && rawR.ov6 !== null) ? Math.max(0, rawR.ov10 - rawR.ov6) : null;
            p15 = (rawR.ov15 !== null && rawR.ov10 !== null) ? Math.max(0, rawR.ov15 - rawR.ov10) : null;
            p20 = (rawR.ov20 !== null && rawR.ov15 !== null) ? Math.max(0, rawR.ov20 - rawR.ov15) : null;
        } else if (presentRuns.length === 4 && Math.abs(sumPresent - runs) > Math.max(12, runs * 0.15)) {
            dataFlag = 'phase_sum_mismatch';
        }
    }

    const phaseBalls = (startOv, endOv) => {
        if (balls <= 0) return (endOv - startOv) * 6;
        const startB = startOv * 6;
        const endB = endOv * 6;
        if (balls <= startB) return 0;
        return Math.min(balls, endB) - startB;
    };

    const b6 = phaseBalls(0, 6);
    const b10 = phaseBalls(6, 10);
    const b15 = phaseBalls(10, 15);
    const b20 = phaseBalls(15, 20);
    const bMid = b10 + b15;

    const pMid = (p10 !== null && p15 !== null) ? p10 + p15 : null;
    const wMid = (rawW.ov10 !== null && rawW.ov15 !== null) ? rawW.ov10 + rawW.ov15 : null;

    const cum6 = p6;
    const cum10 = (p6 !== null && p10 !== null) ? p6 + p10 : null;
    const cum15 = (cum10 !== null && p15 !== null) ? cum10 + p15 : null;
    const cum20 = (cum15 !== null && p20 !== null) ? cum15 + p20 : (runs > 0 ? runs : null);

    const calcRpo = (r, b) => (r !== null && b > 0) ? round((r / b) * 6, 2) : null;
    const overallRpo = balls > 0 ? round((runs / balls) * 6, 2) : (runs > 0 && format === 'T20' ? round(runs / 20, 2) : null);

    return {
        runs,
        wkts,
        overs,
        balls,
        rpo: overallRpo,
        pacers,
        spinners,
        phaseMode,
        dataFlag,
        phases: {
            powerplay: { runs: p6, wkts: rawW.ov6, balls: b6, completed: balls === 0 || balls >= 36, rpo: calcRpo(p6, b6) },
            mid1: { runs: p10, wkts: rawW.ov10, balls: b10, completed: balls === 0 || balls >= 60, rpo: calcRpo(p10, b10) },
            mid2: { runs: p15, wkts: rawW.ov15, balls: b15, completed: balls === 0 || balls >= 90, rpo: calcRpo(p15, b15) },
            middle: { runs: pMid, wkts: wMid, balls: bMid, completed: balls === 0 || balls >= 90, rpo: calcRpo(pMid, bMid) },
            death: { runs: p20, wkts: rawW.ov20, balls: b20, completed: balls === 0 || balls >= 114, rpo: calcRpo(p20, b20) }
        },
        cumulative: { ov6: cum6, ov10: cum10, ov15: cum15, ov20: cum20 }
    };
}

export function normalizeMatch(m) {
    const format = FORMAT_BASELINES[m?.format] ? m.format : 'T20';
    const winnerStr = String(m?.winner || '');
    const isDecided = winnerStr.includes('Won');
    const isChaseWin = isDecided && winnerStr.includes('(Chase)');
    const isDefendWin = isDecided && !isChaseWin;
    const isTie = winnerStr.toLowerCase().includes('tied');

    return {
        id: m?.id || '',
        matchNo: m?.matchNo || '-',
        orderVal: getMatchOrderValue(m),
        format,
        leagueType: m?.leagueType || 'Domestic',
        leagueName: String(m?.leagueName || 'Unknown League').trim(),
        venue: String(m?.venue || 'Unknown Venue').trim(),
        pitchNo: isUnlistedPitch(m?.pitchNo) ? '' : String(m.pitchNo).trim(),
        pitchTrack: String(m?.pitchTrack || '').trim(),
        pitchCondition: String(m?.pitchCondition || '').trim(),
        team1: cleanTeamName(m?.team1) || 'Team 1',
        team2: cleanTeamName(m?.team2) || 'Team 2',
        winner: winnerStr,
        result: isDefendWin ? 'BAT_FIRST' : (isChaseWin ? 'CHASE' : (isTie ? 'TIE' : 'PENDING')),
        inn1: normalizeInnings(m?.inn1, format),
        inn2: normalizeInnings(m?.inn2, format),
        raw: m
    };
}

export function normalizeDataset(matches) {
    if (!Array.isArray(matches)) return [];
    return matches
        .map(normalizeMatch)
        .sort((a, b) => a.orderVal - b.orderVal);
}

// ============================================================================
// 2. VENUE INTELLIGENCE
// ============================================================================

export function analyzeVenue(normalizedMatches, format = 'T20') {
    const n = normalizedMatches.length;
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;

    if (n === 0) {
        return {
            isPrediction: false,
            sampleSize: 0,
            confidence: getConfidence(0),
            avgFirstInnings: null,
            avgSecondInnings: null,
            medianFirstInnings: null,
            stdDevFirstInnings: null,
            minFirstInnings: null,
            maxFirstInnings: null,
            batFirstWins: 0,
            chaseWins: 0,
            decidedMatches: 0,
            batFirstWinPct: null,
            chaseWinPct: null,
            historicalParScore: null,
            parMethod: 'No data available',
            avgWinningFirstInnings: null,
            avgChasedTarget: null,
            scoreSeries: [],
            recentTrend: { available: false, label: 'No data' }
        };
    }

    const r1s = normalizedMatches.map(m => m.inn1.runs).filter(r => r > 0);
    const r2s = normalizedMatches.map(m => m.inn2.runs).filter(r => r > 0);
    const scoreSeries = normalizedMatches
        .filter(m => m.inn1.runs > 0)
        .slice(-14)
        .map(m => ({ matchNo: m.matchNo, inn1: m.inn1.runs, inn2: m.inn2.runs, result: m.result }));

    let batFirstWins = 0;
    let chaseWins = 0;
    const defendedWinScores = [];
    const chasedTargets = [];

    normalizedMatches.forEach(m => {
        if (m.result === 'BAT_FIRST') {
            batFirstWins++;
            if (m.inn1.runs > 0) defendedWinScores.push(m.inn1.runs);
        } else if (m.result === 'CHASE') {
            chaseWins++;
            if (m.inn1.runs > 0) chasedTargets.push(m.inn1.runs);
        }
    });

    const decided = batFirstWins + chaseWins;
    const avg1 = mean(r1s);
    const avg2 = mean(r2s);
    const med1 = median(r1s);
    const sd1 = stdDev(r1s);
    const avgDefWin = mean(defendedWinScores);
    const avgChased = mean(chasedTargets);

    let parScore = null;
    let parMethod = 'Insufficient data';
    if (avgDefWin !== null && avgChased !== null) {
        parScore = Math.round((avgDefWin + avgChased) / 2);
        parMethod = `Midpoint of avg defended (${Math.round(avgDefWin)}, n=${defendedWinScores.length}) & avg chased (${Math.round(avgChased)}, n=${chasedTargets.length})`;
    } else if (avgDefWin !== null) {
        parScore = Math.round(avgDefWin);
        parMethod = `Avg defended winning total (n=${defendedWinScores.length})`;
    } else if (avgChased !== null) {
        parScore = Math.round(avgChased + 8);
        parMethod = `Avg chased target + 8 buffer (n=${chasedTargets.length})`;
    } else if (avg1 !== null) {
        parScore = Math.round(avg1);
        parMethod = `Avg 1st innings score (n=${r1s.length})`;
    }

    let recentTrend = { available: false, label: 'Need ≥4 matches for trend', recentAvg: null, delta: null, direction: 'FLAT' };
    if (r1s.length >= 4) {
        const windowSize = Math.min(5, Math.max(2, Math.floor(r1s.length / 2)));
        const recentSlice = r1s.slice(-windowSize);
        const recentAvg = mean(recentSlice);
        const delta = round(recentAvg - avg1, 1);
        const direction = delta >= 7 ? 'RISING' : (delta <= -7 ? 'FALLING' : 'STABLE');
        recentTrend = {
            available: true,
            windowSize,
            recentAvg: Math.round(recentAvg),
            delta,
            direction,
            label: direction === 'RISING'
                ? `Scoring trending UP (+${delta} runs in last ${windowSize}m)`
                : (direction === 'FALLING'
                    ? `Scoring trending DOWN (${delta} runs in last ${windowSize}m)`
                    : `Stable scoring (${delta >= 0 ? '+' : ''}${delta} runs in last ${windowSize}m)`)
        };
    }

    return {
        isPrediction: false,
        sampleSize: n,
        confidence: getConfidence(n, r1s.length / Math.max(1, n)),
        avgFirstInnings: avg1 !== null ? Math.round(avg1) : null,
        avgSecondInnings: avg2 !== null ? Math.round(avg2) : null,
        medianFirstInnings: med1 !== null ? Math.round(med1) : null,
        stdDevFirstInnings: sd1 !== null ? round(sd1, 1) : null,
        minFirstInnings: r1s.length ? Math.min(...r1s) : null,
        maxFirstInnings: r1s.length ? Math.max(...r1s) : null,
        batFirstWins,
        chaseWins,
        decidedMatches: decided,
        batFirstWinPct: decided > 0 ? round((batFirstWins / decided) * 100, 1) : null,
        chaseWinPct: decided > 0 ? round((chaseWins / decided) * 100, 1) : null,
        historicalParScore: parScore,
        parMethod,
        avgWinningFirstInnings: avgDefWin !== null ? Math.round(avgDefWin) : null,
        avgChasedTarget: avgChased !== null ? Math.round(avgChased) : null,
        defendedSample: defendedWinScores.length,
        chasedSample: chasedTargets.length,
        vsFormatBaseline: avg1 !== null ? round(avg1 - base.avgScore, 1) : null,
        scoreSeries,
        recentTrend
    };
}

// ============================================================================
// 3. PITCH ANALYSIS
// ============================================================================

export function analyzePitch(normalizedMatches, format = 'T20', context = {}) {
    const n = normalizedMatches.length;
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;

    if (n === 0) {
        return {
            isPrediction: false,
            sampleSize: 0,
            confidence: getConfidence(0),
            battingVsBowling: { verdict: 'No Data', battingIndex: 50, detail: 'No matches found.' },
            paceVsSpin: { available: false, verdict: 'No Data' },
            freshVsUsed: { status: 'UNKNOWN', label: 'No pitch data available' },
            inningsAdvantage: { edge: 'NEUTRAL', verdict: 'No Data', detail: 'No decided matches.' },
            scoringConditions: { tier: 'Unknown', tags: [] }
        };
    }

    const r1s = normalizedMatches.map(m => m.inn1.runs).filter(r => r > 0);
    const w1s = normalizedMatches.map(m => m.inn1.wkts);
    const w2s = normalizedMatches.map(m => m.inn2.wkts);
    const rpos1 = normalizedMatches.map(m => m.inn1.rpo).filter(v => v !== null);
    const rpos2 = normalizedMatches.map(m => m.inn2.rpo).filter(v => v !== null);

    const avg1 = mean(r1s) ?? base.avgScore;
    const avgRpo1 = mean(rpos1) ?? (avg1 / base.maxOvers);
    const avgRpo2 = mean(rpos2);
    const avgWktsPerInn = mean([...w1s, ...w2s]) ?? base.avgWkts;

    const rpoDiff = avgRpo1 - base.rpo;
    const wktDiff = base.avgWkts - avgWktsPerInn;
    const batIndex = Math.round(clamp(50 + rpoDiff * 14 + wktDiff * 5, 10, 95));
    let batVerdict = 'Balanced Contest';
    if (batIndex >= 68) batVerdict = 'Strong Batting Advantage';
    else if (batIndex >= 57) batVerdict = 'Slight Batting Edge';
    else if (batIndex <= 32) batVerdict = 'Strong Bowling Advantage';
    else if (batIndex <= 43) batVerdict = 'Slight Bowling Edge';

    let p1 = 0, s1 = 0, p2 = 0, s2 = 0, bowlDataMatches = 0;
    normalizedMatches.forEach(m => {
        const tot = m.inn1.pacers + m.inn1.spinners + m.inn2.pacers + m.inn2.spinners;
        if (tot > 0) bowlDataMatches++;
        p1 += m.inn1.pacers;
        s1 += m.inn1.spinners;
        p2 += m.inn2.pacers;
        s2 += m.inn2.spinners;
    });
    const totP = p1 + p2;
    const totS = s1 + s2;
    const totBowled = totP + totS;

    let paceVsSpin = {
        available: false,
        verdict: 'Pace/Spin wickets not logged',
        sampleMatches: 0
    };

    if (totBowled > 0) {
        const pacePct = round((totP / totBowled) * 100, 1);
        const spinPct = round(100 - pacePct, 1);
        const inn1SpinPct = (p1 + s1) > 0 ? round((s1 / (p1 + s1)) * 100, 1) : null;
        const inn2SpinPct = (p2 + s2) > 0 ? round((s2 / (p2 + s2)) * 100, 1) : null;
        const spinShift2nd = (inn1SpinPct !== null && inn2SpinPct !== null) ? round(inn2SpinPct - inn1SpinPct, 1) : null;

        let verdict = 'Even Pace & Spin Support';
        if (pacePct >= 62) verdict = 'Pace Dominant Surface';
        else if (pacePct >= 55) verdict = 'Pace-Leaning Surface';
        else if (spinPct >= 62) verdict = 'Spin Dominant Surface';
        else if (spinPct >= 55) verdict = 'Spin-Leaning Surface';

        paceVsSpin = {
            available: true,
            sampleMatches: bowlDataMatches,
            totalPaceWkts: totP,
            totalSpinWkts: totS,
            pacePct,
            spinPct,
            inn1PaceAvg: round(p1 / Math.max(1, bowlDataMatches), 1),
            inn1SpinAvg: round(s1 / Math.max(1, bowlDataMatches), 1),
            inn2PaceAvg: round(p2 / Math.max(1, bowlDataMatches), 1),
            inn2SpinAvg: round(s2 / Math.max(1, bowlDataMatches), 1),
            inn1SpinPct,
            inn2SpinPct,
            spinShift2nd,
            verdict
        };
    }

    let freshVsUsed = {
        status: 'UNTRACKED',
        label: 'Untracked (tag Pitch # or Same-Pitch Playlist to measure strip wear)',
        matchesOnStrip: 0,
        wearIndicator: null
    };

    const activeTrack = String(context.track || '').trim().toLowerCase();
    const activePitch = String(context.pitch || '').trim().toLowerCase();
    let stripMatches = [];

    if (activeTrack) {
        stripMatches = normalizedMatches.filter(m => m.pitchTrack.toLowerCase().includes(activeTrack));
    } else if (activePitch && activePitch !== 'no pitch #') {
        stripMatches = normalizedMatches.filter(m => m.pitchNo.toLowerCase() === activePitch);
    } else {
        const uniqueTracks = [...new Set(normalizedMatches.map(m => m.pitchTrack).filter(Boolean))];
        const uniquePitches = [...new Set(normalizedMatches.map(m => m.pitchNo).filter(Boolean))];
        if (uniqueTracks.length === 1) {
            stripMatches = normalizedMatches.filter(m => m.pitchTrack === uniqueTracks[0]);
        } else if (uniquePitches.length === 1) {
            stripMatches = normalizedMatches.filter(m => m.pitchNo === uniquePitches[0]);
        }
    }

    if (stripMatches.length === 1) {
        freshVsUsed = {
            status: 'FRESH',
            label: 'Fresh Strip (1st logged match on this pitch/playlist)',
            matchesOnStrip: 1,
            wearIndicator: 'Baseline match — no prior wear logged on this strip.'
        };
    } else if (stripMatches.length >= 2) {
        const firstM = stripMatches[0];
        const latestM = stripMatches[stripMatches.length - 1];
        const scoreDrop = latestM.inn1.runs - firstM.inn1.runs;
        const firstSpinTot = firstM.inn1.spinners + firstM.inn2.spinners;
        const firstBowlTot = firstSpinTot + firstM.inn1.pacers + firstM.inn2.pacers;
        const latestSpinTot = latestM.inn1.spinners + latestM.inn2.spinners;
        const latestBowlTot = latestSpinTot + latestM.inn1.pacers + latestM.inn2.pacers;
        const spinChange = (firstBowlTot > 0 && latestBowlTot > 0)
            ? round((latestSpinTot / latestBowlTot - firstSpinTot / firstBowlTot) * 100, 1)
            : null;

        let wearText = `${stripMatches.length} matches logged on same strip; 1st Inn shift ${scoreDrop >= 0 ? '+' : ''}${scoreDrop} runs from Match #1.`;
        if (spinChange !== null && spinChange >= 10) {
            wearText += ` Spin share rose +${spinChange}% (surface gripping/wearing).`;
        } else if (scoreDrop <= -15) {
            wearText += ' Scoring slowed significantly (used/tired surface).';
        }
        freshVsUsed = {
            status: 'USED',
            label: `Used Strip (${stripMatches.length} matches logged on same surface)`,
            matchesOnStrip: stripMatches.length,
            scoreShiftFromFirst: scoreDrop,
            spinShareShift: spinChange,
            wearIndicator: wearText
        };
    }

    const venueStats = analyzeVenue(normalizedMatches, format);
    let inningsVerdict = 'Balanced (Toss Neutral)';
    let inningsEdge = 'NEUTRAL';
    if (venueStats.decidedMatches >= 2) {
        if (venueStats.chaseWinPct >= 58) {
            inningsVerdict = `Chasing Advantage (${venueStats.chaseWinPct}% chase wins)`;
            inningsEdge = 'CHASE';
        } else if (venueStats.batFirstWinPct >= 58) {
            inningsVerdict = `Batting First Advantage (${venueStats.batFirstWinPct}% defend wins)`;
            inningsEdge = 'BAT_FIRST';
        } else {
            inningsVerdict = `Balanced (${venueStats.batFirstWinPct}% Defend vs ${venueStats.chaseWinPct}% Chase)`;
        }
    }
    const rpoShift2nd = (avgRpo1 !== null && avgRpo2 !== null) ? round(avgRpo2 - avgRpo1, 2) : null;

    const condCounts = {};
    normalizedMatches.forEach(m => {
        if (m.pitchCondition) condCounts[m.pitchCondition] = (condCounts[m.pitchCondition] || 0) + 1;
    });
    const topTags = Object.entries(condCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([tag, count]) => ({ tag, count, pct: Math.round((count / n) * 100) }));

    let scoringTier = 'Par / Balanced Scoring';
    if (format === 'T20') {
        if (avg1 >= 182) scoringTier = 'High-Scoring / Flat Batting Deck';
        else if (avg1 >= 168) scoringTier = 'Above-Par Batting Friendly';
        else if (avg1 <= 145) scoringTier = 'Low-Scoring / Challenging Surface';
        else if (avg1 <= 156) scoringTier = 'Slightly Bowler-Friendly';
    } else if (avg1 >= base.avgScore + 20) {
        scoringTier = 'High-Scoring Surface';
    } else if (avg1 <= base.avgScore - 20) {
        scoringTier = 'Low-Scoring / Bowler-Friendly';
    }

    return {
        isPrediction: false,
        sampleSize: n,
        confidence: getConfidence(n, bowlDataMatches / Math.max(1, n)),
        battingVsBowling: {
            verdict: batVerdict,
            battingIndex: batIndex,
            avgFirstInningsRpo: round(avgRpo1, 2),
            avgWktsPerInnings: round(avgWktsPerInn, 1),
            detail: `1st Inn RPO ${round(avgRpo1, 2)} (format baseline ${base.rpo}) • ${round(avgWktsPerInn, 1)} wkts/inn`
        },
        paceVsSpin,
        freshVsUsed,
        inningsAdvantage: {
            edge: inningsEdge,
            verdict: inningsVerdict,
            rpoShift2nd,
            avg1stWkts: round(mean(w1s), 1),
            avg2ndWkts: round(mean(w2s), 1)
        },
        scoringConditions: {
            tier: scoringTier,
            expectedAvg1st: Math.round(avg1),
            tags: topTags
        }
    };
}

// ============================================================================
// 4. PHASE-WISE ANALYSIS
// ============================================================================

function aggregatePhases(normalizedMatches, innKey = 'inn1') {
    const keys = ['powerplay', 'mid1', 'mid2', 'middle', 'death'];
    const labels = {
        powerplay: 'Powerplay (1–6)',
        mid1: 'Early Mid (7–10)',
        mid2: 'Late Mid (11–15)',
        middle: 'Middle (7–15)',
        death: 'Death (16–20)'
    };
    const stdOvers = { powerplay: 6, mid1: 4, mid2: 5, middle: 9, death: 5 };

    const out = {};
    keys.forEach(k => {
        const completedRuns = [];
        const allRpos = [];
        const wkts = [];
        let convertedCount = 0;

        normalizedMatches.forEach(m => {
            const inn = m[innKey];
            const ph = inn?.phases?.[k];
            if (!ph) return;
            if (inn.phaseMode === 'converted_from_cumulative') convertedCount++;
            if (ph.runs !== null) {
                if (ph.completed) completedRuns.push(ph.runs);
                if (ph.rpo !== null) allRpos.push(ph.rpo);
            }
            if (ph.wkts !== null && ph.completed) {
                wkts.push(ph.wkts);
            }
        });

        const avgR = mean(completedRuns);
        const avgRpo = mean(allRpos);
        const avgW = mean(wkts);

        out[k] = {
            key: k,
            label: labels[k],
            standardOvers: stdOvers[k],
            avgRuns: avgR !== null ? round(avgR, 1) : null,
            minRuns: completedRuns.length ? Math.min(...completedRuns) : null,
            maxRuns: completedRuns.length ? Math.max(...completedRuns) : null,
            avgWkts: avgW !== null ? round(avgW, 2) : null,
            rpo: avgRpo !== null ? round(avgRpo, 2) : null,
            sampleRuns: completedRuns.length,
            sampleWkts: wkts.length,
            boundaries: {
                available: false,
                note: 'Not tracked in scorecard DB'
            },
            convertedLegacyCount: convertedCount
        };
    });

    return out;
}

export function analyzePhases(filteredMatches, allFormatMatches, format = 'T20') {
    const inn1 = aggregatePhases(filteredMatches, 'inn1');
    const inn2 = aggregatePhases(filteredMatches, 'inn2');
    const baselineInn1 = aggregatePhases(allFormatMatches, 'inn1');
    const baselineInn2 = aggregatePhases(allFormatMatches, 'inn2');
    const formatRef = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;

    const comparison = {};
    ['powerplay', 'middle', 'death'].forEach(k => {
        const cur = inn1[k];
        const ref = baselineInn1[k];
        const refRpo = ref?.rpo ?? formatRef.phases[k].rpo;
        const refRuns = ref?.avgRuns ?? round(formatRef.phases[k].rpo * formatRef.phases[k].overs, 1);

        comparison[k] = {
            label: cur.label,
            scopeRuns: cur.avgRuns,
            baselineRuns: refRuns,
            deltaRuns: (cur.avgRuns !== null && refRuns !== null) ? round(cur.avgRuns - refRuns, 1) : null,
            scopeRpo: cur.rpo,
            baselineRpo: refRpo,
            deltaRpo: (cur.rpo !== null && refRpo !== null) ? round(cur.rpo - refRpo, 2) : null,
            scopeWkts: cur.avgWkts,
            baselineWkts: ref?.avgWkts ?? formatRef.phases[k].wkts,
            deltaWkts: (cur.avgWkts !== null && ref?.avgWkts !== null) ? round(cur.avgWkts - ref.avgWkts, 2) : null
        };
    });

    const expectedFirstInningsPhases = {};
    ['powerplay', 'mid1', 'mid2', 'middle', 'death'].forEach(k => {
        const cur = inn1[k];
        const ref = baselineInn1[k];
        const priorRuns = ref?.avgRuns ?? round(formatRef.phases[k].rpo * formatRef.phases[k].overs, 1);
        const priorWkts = ref?.avgWkts ?? formatRef.phases[k].wkts;
        const shrinkK = 4;
        const nR = cur.sampleRuns;
        const nW = cur.sampleWkts;

        const expRuns = cur.avgRuns !== null
            ? round((cur.avgRuns * nR + priorRuns * shrinkK) / (nR + shrinkK), 1)
            : priorRuns;
        const expWkts = cur.avgWkts !== null
            ? round((cur.avgWkts * nW + priorWkts * shrinkK) / (nW + shrinkK), 2)
            : priorWkts;

        expectedFirstInningsPhases[k] = {
            label: cur.label,
            expectedRuns: expRuns,
            expectedWkts: expWkts,
            expectedRpo: round(expRuns / cur.standardOvers, 2),
            basedOnSamples: nR
        };
    });

    const maxPhaseSample = Math.max(inn1.powerplay.sampleRuns, inn1.middle.sampleRuns, inn1.death.sampleRuns);
    const legacyConvertedTotal = Math.max(
        inn1.powerplay.convertedLegacyCount,
        inn2.powerplay.convertedLegacyCount
    );

    return {
        isPrediction: false,
        sampleSize: filteredMatches.length,
        phaseSampleSize: maxPhaseSample,
        legacyConvertedTotal,
        confidence: getConfidence(maxPhaseSample),
        inn1,
        inn2,
        baselineInn1,
        baselineInn2,
        comparison,
        expectedFirstInningsPhases
    };
}

// ============================================================================
// 5. TEAM PROFILE & COMPARISON ENGINE
// ============================================================================

export function buildTeamProfile(teamName, normalizedMatches, format = 'T20') {
    const q = String(teamName || '').trim().toLowerCase();
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;
    if (!q) return null;

    const teamMatches = normalizedMatches.filter(
        m => m.team1.toLowerCase() === q || m.team2.toLowerCase() === q
    );
    const n = teamMatches.length;

    if (n === 0) {
        return {
            name: teamName,
            sampleSize: 0,
            confidence: getConfidence(0),
            wins: 0,
            losses: 0,
            decided: 0,
            winPct: null,
            defend: { played: 0, wins: 0, winPct: null, avgRuns: null },
            chase: { played: 0, wins: 0, winPct: null, avgRuns: null },
            batting: { avgRuns: null, avgRpo: null, avgWktsLost: null, strengthIndex: 50, depthIndex: 50, phases: {} },
            bowling: { avgRunsConceded: null, avgRpoConceded: null, avgWktsTaken: null, strengthIndex: 50, paceSharePct: null, spinSharePct: null },
            recentForm: { sequence: [], wins: 0, played: 0, winPct: null },
            paceSpinProfile: { batLostToPace: 0, batLostToSpin: 0, batSpinVulnPct: null, bowlPaceWkts: 0, bowlSpinWkts: 0, bowlSpinSharePct: null }
        };
    }

    let wins = 0, losses = 0, decided = 0;
    let defPlayed = 0, defWins = 0, chPlayed = 0, chWins = 0;
    const defRuns = [], chRuns = [], batRuns = [], batRpos = [], batWktsLost = [];
    const bowlRuns = [], bowlRpos = [], bowlWktsTaken = [];
    let batLostPace = 0, batLostSpin = 0, bowlPace = 0, bowlSpin = 0;
    let collapseInnings = 0;
    const formSeq = [];

    const batPhaseCollector = { powerplay: [], mid1: [], mid2: [], middle: [], death: [] };
    const batPhaseWkts = { powerplay: [], middle: [], death: [] };
    const bowlPhaseCollector = { powerplay: [], middle: [], death: [] };

    teamMatches.forEach(m => {
        const isBatFirst = m.team1.toLowerCase() === q;
        const batInn = isBatFirst ? m.inn1 : m.inn2;
        const bowlInn = isBatFirst ? m.inn2 : m.inn1;

        let matchResult = 'NR';
        if (m.result === 'BAT_FIRST') {
            decided++;
            if (isBatFirst) { wins++; defWins++; matchResult = 'W'; }
            else { losses++; matchResult = 'L'; }
        } else if (m.result === 'CHASE') {
            decided++;
            if (!isBatFirst) { wins++; chWins++; matchResult = 'W'; }
            else { losses++; matchResult = 'L'; }
        } else if (m.result === 'TIE') {
            matchResult = 'T';
        }
        formSeq.push({ matchNo: m.matchNo, opponent: isBatFirst ? m.team2 : m.team1, role: isBatFirst ? 'DEF' : 'CHS', result: matchResult, score: `${batInn.runs}/${batInn.wkts}` });

        if (isBatFirst) {
            defPlayed++;
            if (batInn.runs > 0) defRuns.push(batInn.runs);
        } else {
            chPlayed++;
            if (batInn.runs > 0) chRuns.push(batInn.runs);
        }

        if (batInn.runs > 0) batRuns.push(batInn.runs);
        if (batInn.rpo !== null) batRpos.push(batInn.rpo);
        batWktsLost.push(batInn.wkts);

        if (bowlInn.runs > 0) bowlRuns.push(bowlInn.runs);
        if (bowlInn.rpo !== null) bowlRpos.push(bowlInn.rpo);
        bowlWktsTaken.push(bowlInn.wkts);

        batLostPace += batInn.pacers;
        batLostSpin += batInn.spinners;
        bowlPace += bowlInn.pacers;
        bowlSpin += bowlInn.spinners;

        const hasPhaseCollapse = ['powerplay', 'mid1', 'mid2', 'death'].some(pk => (batInn.phases[pk]?.wkts ?? 0) >= 3);
        if (hasPhaseCollapse || batInn.wkts >= 9) collapseInnings++;

        ['powerplay', 'mid1', 'mid2', 'middle', 'death'].forEach(pk => {
            if (batInn.phases[pk]?.completed && batInn.phases[pk]?.runs !== null) {
                batPhaseCollector[pk].push(batInn.phases[pk].runs);
            }
        });
        ['powerplay', 'middle', 'death'].forEach(pk => {
            if (batInn.phases[pk]?.completed && batInn.phases[pk]?.wkts !== null) {
                batPhaseWkts[pk].push(batInn.phases[pk].wkts);
            }
            if (bowlInn.phases[pk]?.completed && bowlInn.phases[pk]?.runs !== null) {
                bowlPhaseCollector[pk].push(bowlInn.phases[pk].runs);
            }
        });
    });

    const avgBatRpo = mean(batRpos) ?? base.rpo;
    const avgBowlRpo = mean(bowlRpos) ?? base.rpo;
    const avgWktsLost = mean(batWktsLost) ?? base.avgWkts;
    const avgWktsTaken = mean(bowlWktsTaken) ?? base.avgWkts;

    const shrink = n / (n + 3);
    const batStrength = Math.round(clamp(50 + shrink * ((avgBatRpo - base.rpo) * 14 + (base.avgWkts - avgWktsLost) * 4), 15, 95));
    const bowlStrength = Math.round(clamp(50 + shrink * ((base.rpo - avgBowlRpo) * 14 + (avgWktsTaken - base.avgWkts) * 5), 15, 95));

    const deathAvg = mean(batPhaseCollector.death);
    const deathBase = base.phases.death.rpo * base.phases.death.overs;
    const collapseRate = collapseInnings / n;
    const depthIndex = Math.round(clamp(
        50 + shrink * ((base.avgWkts - avgWktsLost) * 7 + (0.35 - collapseRate) * 35 + (deathAvg !== null ? (deathAvg - deathBase) * 0.8 : 0)),
        15,
        95
    ));

    const last5 = formSeq.slice(-5);
    const last5Decided = last5.filter(x => x.result === 'W' || x.result === 'L');
    const last5Wins = last5Decided.filter(x => x.result === 'W').length;

    const totBowlType = bowlPace + bowlSpin;
    const totBatLostType = batLostPace + batLostSpin;

    return {
        name: teamMatches[0].team1.toLowerCase() === q ? teamMatches[0].team1 : teamMatches[0].team2,
        sampleSize: n,
        confidence: getConfidence(n),
        wins,
        losses,
        decided,
        winPct: decided > 0 ? round((wins / decided) * 100, 1) : null,
        defend: {
            played: defPlayed,
            wins: defWins,
            winPct: defPlayed > 0 ? round((defWins / defPlayed) * 100, 1) : null,
            avgRuns: defRuns.length ? Math.round(mean(defRuns)) : null
        },
        chase: {
            played: chPlayed,
            wins: chWins,
            winPct: chPlayed > 0 ? round((chWins / chPlayed) * 100, 1) : null,
            avgRuns: chRuns.length ? Math.round(mean(chRuns)) : null
        },
        batting: {
            avgRuns: batRuns.length ? Math.round(mean(batRuns)) : null,
            avgRpo: batRpos.length ? round(mean(batRpos), 2) : null,
            avgWktsLost: round(avgWktsLost, 1),
            collapseRatePct: round(collapseRate * 100, 1),
            strengthIndex: batStrength,
            depthIndex,
            depthNote: 'Derived from wickets preserved, collapse rate & death-over output (lineup roster not in DB)',
            phases: {
                powerplay: { avgRuns: round(mean(batPhaseCollector.powerplay), 1), avgWkts: round(mean(batPhaseWkts.powerplay), 1), n: batPhaseCollector.powerplay.length },
                mid1: { avgRuns: round(mean(batPhaseCollector.mid1), 1), n: batPhaseCollector.mid1.length },
                mid2: { avgRuns: round(mean(batPhaseCollector.mid2), 1), n: batPhaseCollector.mid2.length },
                middle: { avgRuns: round(mean(batPhaseCollector.middle), 1), avgWkts: round(mean(batPhaseWkts.middle), 1), n: batPhaseCollector.middle.length },
                death: { avgRuns: round(mean(batPhaseCollector.death), 1), avgWkts: round(mean(batPhaseWkts.death), 1), n: batPhaseCollector.death.length }
            }
        },
        bowling: {
            avgRunsConceded: bowlRuns.length ? Math.round(mean(bowlRuns)) : null,
            avgRpoConceded: bowlRpos.length ? round(mean(bowlRpos), 2) : null,
            avgWktsTaken: round(avgWktsTaken, 1),
            strengthIndex: bowlStrength,
            paceSharePct: totBowlType > 0 ? round((bowlPace / totBowlType) * 100, 1) : null,
            spinSharePct: totBowlType > 0 ? round((bowlSpin / totBowlType) * 100, 1) : null,
            phasesConceded: {
                powerplay: { avgRuns: round(mean(bowlPhaseCollector.powerplay), 1), n: bowlPhaseCollector.powerplay.length },
                middle: { avgRuns: round(mean(bowlPhaseCollector.middle), 1), n: bowlPhaseCollector.middle.length },
                death: { avgRuns: round(mean(bowlPhaseCollector.death), 1), n: bowlPhaseCollector.death.length }
            }
        },
        recentForm: {
            sequence: last5,
            wins: last5Wins,
            played: last5Decided.length,
            winPct: last5Decided.length > 0 ? round((last5Wins / last5Decided.length) * 100, 1) : null
        },
        paceSpinProfile: {
            batLostToPace: batLostPace,
            batLostToSpin: batLostSpin,
            batSpinVulnPct: totBatLostType > 0 ? round((batLostSpin / totBatLostType) * 100, 1) : null,
            bowlPaceWkts: bowlPace,
            bowlSpinWkts: bowlSpin,
            bowlSpinSharePct: totBowlType > 0 ? round((bowlSpin / totBowlType) * 100, 1) : null
        }
    };
}

export function compareTeams(teamAName, teamBName, allNormalizedMatches, format = 'T20', venueMatches = null) {
    const formatMatches = allNormalizedMatches.filter(m => !format || format === 'All' || m.format === format);
    const profA = buildTeamProfile(teamAName, formatMatches, format);
    const profB = buildTeamProfile(teamBName, formatMatches, format);

    if (!profA || !profB) {
        return { available: false, reason: 'Select two valid teams to compare.' };
    }

    const qA = profA.name.toLowerCase();
    const qB = profB.name.toLowerCase();

    const h2hMatches = formatMatches.filter(m =>
        (m.team1.toLowerCase() === qA && m.team2.toLowerCase() === qB) ||
        (m.team1.toLowerCase() === qB && m.team2.toLowerCase() === qA)
    );

    let h2hWinsA = 0, h2hWinsB = 0, h2hDecided = 0;
    const h2hScoresA = [], h2hScoresB = [];
    h2hMatches.forEach(m => {
        const aBat1 = m.team1.toLowerCase() === qA;
        const sA = aBat1 ? m.inn1.runs : m.inn2.runs;
        const sB = aBat1 ? m.inn2.runs : m.inn1.runs;
        if (sA > 0) h2hScoresA.push(sA);
        if (sB > 0) h2hScoresB.push(sB);

        if (m.result === 'BAT_FIRST') {
            h2hDecided++;
            if (aBat1) h2hWinsA++; else h2hWinsB++;
        } else if (m.result === 'CHASE') {
            h2hDecided++;
            if (!aBat1) h2hWinsA++; else h2hWinsB++;
        }
    });

    const venueA = venueMatches ? buildTeamProfile(profA.name, venueMatches, format) : null;
    const venueB = venueMatches ? buildTeamProfile(profB.name, venueMatches, format) : null;

    const advantages = [];
    if (profA.sampleSize > 0 && profB.sampleSize > 0) {
        const batDiff = profA.batting.strengthIndex - profB.batting.strengthIndex;
        if (Math.abs(batDiff) >= 6) {
            const leader = batDiff > 0 ? profA.name : profB.name;
            advantages.push({
                category: 'Batting Power',
                leader,
                detail: `${leader} holds a +${Math.abs(batDiff)} batting index edge (${profA.batting.avgRpo ?? '-'} vs ${profB.batting.avgRpo ?? '-'} RPO).`
            });
        }
        const bowlDiff = profA.bowling.strengthIndex - profB.bowling.strengthIndex;
        if (Math.abs(bowlDiff) >= 6) {
            const leader = bowlDiff > 0 ? profA.name : profB.name;
            advantages.push({
                category: 'Bowling Control',
                leader,
                detail: `${leader} holds a +${Math.abs(bowlDiff)} bowling index edge (${profA.bowling.avgRpoConceded ?? '-'} vs ${profB.bowling.avgRpoConceded ?? '-'} RPO conceded).`
            });
        }
        if (profA.paceSpinProfile.bowlSpinSharePct >= 48 && profB.paceSpinProfile.batSpinVulnPct >= 48) {
            advantages.push({
                category: 'Spin Matchup',
                leader: profA.name,
                detail: `${profA.name} spin attack (${profA.paceSpinProfile.bowlSpinSharePct}% of wkts) targets ${profB.name}'s spin vulnerability (${profB.paceSpinProfile.batSpinVulnPct}% wkts lost to spin).`
            });
        }
        if (profB.paceSpinProfile.bowlSpinSharePct >= 48 && profA.paceSpinProfile.batSpinVulnPct >= 48) {
            advantages.push({
                category: 'Spin Matchup',
                leader: profB.name,
                detail: `${profB.name} spin attack (${profB.paceSpinProfile.bowlSpinSharePct}% of wkts) targets ${profA.name}'s spin vulnerability (${profA.paceSpinProfile.batSpinVulnPct}% wkts lost to spin).`
            });
        }
        if (profA.recentForm.winPct !== null && profB.recentForm.winPct !== null && Math.abs(profA.recentForm.winPct - profB.recentForm.winPct) >= 20) {
            const leader = profA.recentForm.winPct > profB.recentForm.winPct ? profA.name : profB.name;
            advantages.push({
                category: 'Recent Form',
                leader,
                detail: `${leader} carries stronger last-5 form (${profA.recentForm.wins}/${profA.recentForm.played} vs ${profB.recentForm.wins}/${profB.recentForm.played}).`
            });
        }
        if (h2hDecided >= 2 && h2hWinsA !== h2hWinsB) {
            const leader = h2hWinsA > h2hWinsB ? profA.name : profB.name;
            advantages.push({
                category: 'Head-to-Head',
                leader,
                detail: `${leader} leads H2H ${Math.max(h2hWinsA, h2hWinsB)}–${Math.min(h2hWinsA, h2hWinsB)} (n=${h2hDecided}).`
            });
        }
    }

    return {
        available: true,
        teamA: profA,
        teamB: profB,
        venueRecordA: venueA && venueA.sampleSize > 0 ? venueA : null,
        venueRecordB: venueB && venueB.sampleSize > 0 ? venueB : null,
        headToHead: {
            played: h2hMatches.length,
            decided: h2hDecided,
            winsA: h2hWinsA,
            winsB: h2hWinsB,
            avgScoreA: h2hScoresA.length ? Math.round(mean(h2hScoresA)) : null,
            avgScoreB: h2hScoresB.length ? Math.round(mean(h2hScoresB)) : null,
            recentMatches: h2hMatches.slice(-5).reverse()
        },
        advantages,
        confidence: getConfidence(Math.min(profA.sampleSize, profB.sampleSize))
    };
}

// ============================================================================
// 6. SCORE PREDICTION ENGINE
// ============================================================================

export function predictScore({ venueMatches, allFormatMatches, battingTeamProfile = null, bowlingTeamProfile = null, format = 'T20' }) {
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;
    const venueStats = analyzeVenue(venueMatches, format);
    const dbStats = analyzeVenue(allFormatMatches, format);
    const phaseData = analyzePhases(venueMatches, allFormatMatches, format);

    const priorAvg = dbStats.avgFirstInnings ?? base.avgScore;
    const priorSd = dbStats.stdDevFirstInnings ?? base.stdDev;

    const vN = venueStats.sampleSize;
    const venueAnchor = venueStats.avgFirstInnings !== null
        ? (venueStats.avgFirstInnings * vN + priorAvg * 3) / (vN + 3)
        : priorAvg;

    let batAdj = 0;
    if (battingTeamProfile && battingTeamProfile.sampleSize > 0 && battingTeamProfile.batting.avgRuns !== null) {
        const tmRef = battingTeamProfile.defend.avgRuns ?? battingTeamProfile.batting.avgRuns;
        const w = battingTeamProfile.sampleSize / (battingTeamProfile.sampleSize + 5);
        batAdj = clamp((tmRef - priorAvg) * 0.45 * w, -18, 18);
    }

    let bowlAdj = 0;
    if (bowlingTeamProfile && bowlingTeamProfile.sampleSize > 0 && bowlingTeamProfile.bowling.avgRunsConceded !== null) {
        const w = bowlingTeamProfile.sampleSize / (bowlingTeamProfile.sampleSize + 5);
        bowlAdj = clamp((bowlingTeamProfile.bowling.avgRunsConceded - priorAvg) * 0.40 * w, -16, 16);
    }

    const trendAdj = venueStats.recentTrend?.available ? clamp(venueStats.recentTrend.delta * 0.2, -6, 6) : 0;

    const expected = Math.round(clamp(venueAnchor + batAdj + bowlAdj + trendAdj, format === 'T20' ? 95 : 140, format === 'T20' ? 255 : 420));

    const effectiveSd = venueStats.stdDevFirstInnings !== null && vN >= 3
        ? (venueStats.stdDevFirstInnings * vN + priorSd * 3) / (vN + 3)
        : priorSd;

    const tightBand = Math.round(clamp(effectiveSd * 0.52, 8, 22));
    const wideBand = Math.round(clamp(effectiveSd * 1.12, 16, 42));

    const rawPP = phaseData.expectedFirstInningsPhases.powerplay.expectedRuns;
    const rawMid1 = phaseData.expectedFirstInningsPhases.mid1.expectedRuns;
    const rawMid2 = phaseData.expectedFirstInningsPhases.mid2.expectedRuns;
    const rawDeath = phaseData.expectedFirstInningsPhases.death.expectedRuns;
    const rawSum = Math.max(1, rawPP + rawMid1 + rawMid2 + rawDeath);
    const scale = expected / rawSum;

    const ppProj = Math.round(rawPP * scale);
    const mid1Proj = Math.round(rawMid1 * scale);
    const mid2Proj = Math.round(rawMid2 * scale);
    const deathProj = Math.max(10, expected - (ppProj + mid1Proj + mid2Proj));
    const midProj = mid1Proj + mid2Proj;

    const parScore = venueStats.historicalParScore ?? expected;
    const effectiveSample = vN + (battingTeamProfile?.sampleSize || 0) + (bowlingTeamProfile?.sampleSize || 0);

    return {
        isPrediction: true,
        sampleSize: vN,
        confidence: getConfidence(vN > 0 ? vN : Math.floor(effectiveSample / 2)),
        expectedFirstInnings: expected,
        expectedRange: { low: expected - tightBand, high: expected + tightBand },
        scenarios: {
            minimum: { score: Math.max(60, expected - wideBand), label: 'Low / Collapse' },
            normal: { score: expected, label: 'Expected Normal' },
            highScoring: { score: expected + wideBand, label: 'High / Surge' }
        },
        phaseProjections: {
            powerplay: { label: '1–6 Ov', runs: ppProj, rpo: round(ppProj / 6, 2) },
            mid1: { label: '7–10 Ov', runs: mid1Proj, rpo: round(mid1Proj / 4, 2) },
            mid2: { label: '11–15 Ov', runs: mid2Proj, rpo: round(mid2Proj / 5, 2) },
            middle: { label: '7–15 Ov', runs: midProj, rpo: round(midProj / 9, 2) },
            death: { label: '16–20 Ov', runs: deathProj, rpo: round(deathProj / 5, 2) }
        },
        parScore,
        parNote: venueStats.parMethod || 'Estimated from model baseline',
        breakdown: {
            venueAnchor: round(venueAnchor, 1),
            battingAdj: round(batAdj, 1),
            bowlingAdj: round(bowlAdj, 1),
            trendAdj: round(trendAdj, 1),
            effectiveStdDev: round(effectiveSd, 1)
        }
    };
}

// ============================================================================
// 7. WIN PROBABILITY ENGINE
// ============================================================================

function sigmoid(x) {
    return 1 / (1 + Math.exp(-x));
}

export function calculateWinProbability({
    teamComparison,
    venueStats,
    pitchStats,
    battingFirstTeam = null
}) {
    if (!teamComparison || !teamComparison.available) {
        return {
            isPrediction: true,
            available: false,
            reason: 'Select both Team A and Team B to calculate win probabilities.'
        };
    }

    const A = teamComparison.teamA;
    const B = teamComparison.teamB;
    const h2h = teamComparison.headToHead;

    const computeLogit = (batFirst) => {
        let logit = 0;
        const factors = [];

        const rateA = (A.wins + 1) / (A.decided + 2);
        const rateB = (B.wins + 1) / (B.decided + 2);
        const wrWeight = clamp(Math.min(A.decided, B.decided) / 8, 0.2, 1);
        const wrDelta = (rateA - rateB) * 1.45 * wrWeight;
        logit += wrDelta;
        if (Math.abs(wrDelta) >= 0.04) {
            factors.push({
                factor: 'Overall Win Rate',
                impactLogit: round(wrDelta, 3),
                favors: wrDelta > 0 ? A.name : B.name,
                detail: `${A.name} ${A.winPct ?? '-'}% (n=${A.decided}) vs ${B.name} ${B.winPct ?? '-'}% (n=${B.decided})`
            });
        }

        const strA = (A.batting.strengthIndex + A.bowling.strengthIndex) / 2;
        const strB = (B.batting.strengthIndex + B.bowling.strengthIndex) / 2;
        const strDelta = ((strA - strB) / 25) * 0.95;
        logit += strDelta;
        if (Math.abs(strDelta) >= 0.04) {
            factors.push({
                factor: 'Composite Strength (Bat+Bowl)',
                impactLogit: round(strDelta, 3),
                favors: strDelta > 0 ? A.name : B.name,
                detail: `${A.name} ${round(strA, 1)} vs ${B.name} ${round(strB, 1)} composite index`
            });
        }

        if (A.recentForm.played > 0 && B.recentForm.played > 0) {
            const fA = (A.recentForm.wins + 0.5) / (A.recentForm.played + 1);
            const fB = (B.recentForm.wins + 0.5) / (B.recentForm.played + 1);
            const formDelta = (fA - fB) * 0.75;
            logit += formDelta;
            if (Math.abs(formDelta) >= 0.04) {
                factors.push({
                    factor: 'Recent Form (Last 5)',
                    impactLogit: round(formDelta, 3),
                    favors: formDelta > 0 ? A.name : B.name,
                    detail: `${A.name} ${A.recentForm.wins}/${A.recentForm.played}W vs ${B.name} ${B.recentForm.wins}/${B.recentForm.played}W`
                });
            }
        }

        if (h2h.decided > 0) {
            const h2hRateA = (h2h.winsA + 0.5) / (h2h.decided + 1);
            const h2hWeight = clamp(h2h.decided / 5, 0.25, 0.9);
            const h2hDelta = (h2hRateA - 0.5) * 1.1 * h2hWeight;
            logit += h2hDelta;
            if (Math.abs(h2hDelta) >= 0.03) {
                factors.push({
                    factor: 'Head-to-Head Record',
                    impactLogit: round(h2hDelta, 3),
                    favors: h2hDelta > 0 ? A.name : B.name,
                    detail: `${A.name} ${h2h.winsA}–${h2h.winsB} ${B.name} (n=${h2h.decided})`
                });
            }
        }

        const vA = teamComparison.venueRecordA;
        const vB = teamComparison.venueRecordB;
        if (vA && vB && vA.decided > 0 && vB.decided > 0) {
            const vrA = (vA.wins + 0.5) / (vA.decided + 1);
            const vrB = (vB.wins + 0.5) / (vB.decided + 1);
            const vDelta = (vrA - vrB) * 0.65;
            logit += vDelta;
            if (Math.abs(vDelta) >= 0.03) {
                factors.push({
                    factor: 'Venue Track Record',
                    impactLogit: round(vDelta, 3),
                    favors: vDelta > 0 ? A.name : B.name,
                    detail: `At venue: ${A.name} ${vA.wins}/${vA.decided}W vs ${B.name} ${vB.wins}/${vB.decided}W`
                });
            }
        }

        if (batFirst === 'A' || batFirst === 'B') {
            let tossLogit = 0;
            if (venueStats && venueStats.decidedMatches >= 2) {
                const venueDefendRate = (venueStats.batFirstWins + 1) / (venueStats.decidedMatches + 2);
                const venueBias = (venueDefendRate - 0.5) * 1.15;
                tossLogit += (batFirst === 'A' ? venueBias : -venueBias);
            }
            const defTeam = batFirst === 'A' ? A : B;
            const chTeam = batFirst === 'A' ? B : A;
            const defSuit = (defTeam.defend.wins + 0.5) / (defTeam.defend.played + 1);
            const chSuit = (chTeam.chase.wins + 0.5) / (chTeam.chase.played + 1);
            const roleEdge = (defSuit - chSuit) * 0.55;
            tossLogit += (batFirst === 'A' ? roleEdge : -roleEdge);

            logit += tossLogit;
            if (Math.abs(tossLogit) >= 0.03) {
                factors.push({
                    factor: 'Toss & Innings Role',
                    impactLogit: round(tossLogit, 3),
                    favors: tossLogit > 0 ? A.name : B.name,
                    detail: `${batFirst === 'A' ? A.name : B.name} batting 1st (Venue defend ${venueStats?.batFirstWinPct ?? 50}%, chase ${venueStats?.chaseWinPct ?? 50}%)`
                });
            }
        }

        if (pitchStats?.paceVsSpin?.available && A.paceSpinProfile.bowlSpinSharePct !== null && B.paceSpinProfile.bowlSpinSharePct !== null) {
            const pitchSpinBias = (pitchStats.paceVsSpin.spinPct - 50) / 50;
            const spinSkillDiff = (A.paceSpinProfile.bowlSpinSharePct - B.paceSpinProfile.bowlSpinSharePct) / 100;
            const pitchDelta = clamp(pitchSpinBias * spinSkillDiff * 0.6, -0.25, 0.25);
            logit += pitchDelta;
            if (Math.abs(pitchDelta) >= 0.04) {
                factors.push({
                    factor: 'Pitch-Bowling Matchup',
                    impactLogit: round(pitchDelta, 3),
                    favors: pitchDelta > 0 ? A.name : B.name,
                    detail: `Surface ${pitchStats.paceVsSpin.pacePct}% Pace / ${pitchStats.paceVsSpin.spinPct}% Spin alignment`
                });
            }
        }

        const probA = round(clamp(sigmoid(logit) * 100, 8, 92), 1);
        return { probA, probB: round(100 - probA, 1), logit, factors };
    };

    const neutral = computeLogit(null);
    const ifABatsFirst = computeLogit('A');
    const ifBBatsFirst = computeLogit('B');
    const active = battingFirstTeam === 'A' ? ifABatsFirst : (battingFirstTeam === 'B' ? ifBBatsFirst : neutral);

    const minSample = Math.min(A.sampleSize, B.sampleSize);
    const conf = getConfidence(minSample, (venueStats?.sampleSize > 0 ? 1 : 0.7));

    return {
        isPrediction: true,
        available: true,
        teamA: A.name,
        teamB: B.name,
        teamAProb: active.probA,
        teamBProb: active.probB,
        battingFirstTeam,
        tossImpact: {
            preTossA: neutral.probA,
            ifABatsFirstA: ifABatsFirst.probA,
            ifBBatsFirstA: ifBBatsFirst.probA,
            swingPct: round(Math.abs(ifABatsFirst.probA - ifBBatsFirst.probA), 1),
            preferredRole: ifABatsFirst.probA > ifBBatsFirst.probA
                ? `${A.name} gains +${round(ifABatsFirst.probA - neutral.probA, 1)}% batting 1st`
                : (ifBBatsFirst.probA > ifABatsFirst.probA
                    ? `${A.name} gains +${round(ifBBatsFirst.probA - neutral.probA, 1)}% chasing`
                    : 'Toss impact is near neutral')
        },
        battingFirstAdvantage: venueStats?.decidedMatches > 0
            ? { batFirstWinPct: venueStats.batFirstWinPct, chaseWinPct: venueStats.chaseWinPct, decided: venueStats.decidedMatches }
            : { batFirstWinPct: null, chaseWinPct: null, decided: 0 },
        confidence: conf,
        reasoning: active.factors.sort((x, y) => Math.abs(y.impactLogit) - Math.abs(x.impactLogit))
    };
}

// ============================================================================
// 8. LIVE MATCH ANALYSIS ENGINE
// ============================================================================

export function buildOverByOverCurve(phaseData, format = 'T20') {
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;
    const exp = phaseData?.expectedFirstInningsPhases;
    const rpoPP = exp?.powerplay?.expectedRpo ?? base.phases.powerplay.rpo;
    const rpoM1 = exp?.mid1?.expectedRpo ?? base.phases.mid1.rpo;
    const rpoM2 = exp?.mid2?.expectedRpo ?? base.phases.mid2.rpo;
    const rpoD = exp?.death?.expectedRpo ?? base.phases.death.rpo;

    const maxOv = base.maxOvers;
    const curve = [];
    let cum = 0;

    for (let ov = 1; ov <= maxOv; ov++) {
        let rpo;
        if (format === 'T20') {
            if (ov <= 6) rpo = rpoPP;
            else if (ov <= 10) rpo = rpoM1;
            else if (ov <= 15) rpo = rpoM2;
            else rpo = rpoD;
        } else {
            const pct = ov / maxOv;
            if (pct <= 0.2) rpo = rpoPP;
            else if (pct <= 0.5) rpo = rpoM1;
            else if (pct <= 0.8) rpo = rpoM2;
            else rpo = rpoD;
        }
        cum += rpo;
        curve.push({ over: ov, expectedOverRuns: round(rpo, 2), expectedCumRuns: round(cum, 1) });
    }
    return curve;
}

export function analyzeLiveMatch({
    format = 'T20',
    innings = 1,
    runs = 0,
    wickets = 0,
    overs = 0,
    target = null,
    recentOversRuns = null,
    recentOversWkts = null,
    preMatchProbBatTeam = 50,
    venueMatches = [],
    allFormatMatches = []
}) {
    const base = FORMAT_BASELINES[format] || FORMAT_BASELINES.T20;
    const totalBalls = base.maxOvers * 6;
    const ballsBowled = clamp(oversToBalls(overs), 0, totalBalls);
    const ballsRemaining = Math.max(0, totalBalls - ballsBowled);
    const curRuns = Math.max(0, Number(runs) || 0);
    const curWkts = clamp(Number(wickets) || 0, 0, 10);

    const phaseData = analyzePhases(venueMatches, allFormatMatches, format);
    const venueStats = analyzeVenue(venueMatches, format);
    const curve = buildOverByOverCurve(phaseData, format);

    const crr = ballsBowled > 0 ? round((curRuns / ballsBowled) * 6, 2) : 0;

    const exactOv = ballsBowled / 6;
    const fullOv = Math.floor(exactOv);
    const fracOv = exactOv - fullOv;
    const prevCum = fullOv > 0 ? (curve[fullOv - 1]?.expectedCumRuns ?? 0) : 0;
    const nextOverRuns = fullOv < curve.length ? (curve[fullOv]?.expectedOverRuns ?? base.rpo) : 0;
    const expectedRunsAtStage = round(prevCum + fracOv * nextOverRuns, 1);
    const expectedRunRate = ballsBowled > 0 ? round((expectedRunsAtStage / ballsBowled) * 6, 2) : round(base.rpo, 2);

    const expectedTotalPar = curve.length ? curve[curve.length - 1].expectedCumRuns : base.avgScore;
    const expectedWktsAtStage = round((ballsBowled / totalBalls) * (venueStats.sampleSize > 0 ? (mean(venueMatches.map(m => m.inn1.wkts)) ?? base.avgWkts) : base.avgWkts), 1);

    const wicketsInHand = Math.max(0, 10 - curWkts);
    const wktMultiplierTable = [0, 0.35, 0.52, 0.66, 0.78, 0.87, 0.94, 0.99, 1.03, 1.06, 1.08];
    const wktMult = wktMultiplierTable[wicketsInHand];

    const rawRemainingExp = Math.max(0, expectedTotalPar - expectedRunsAtStage);
    const tempoRatio = (ballsBowled >= 18 && expectedRunsAtStage > 0)
        ? clamp(curRuns / expectedRunsAtStage, 0.72, 1.32)
        : 1.0;
    const tempoBlend = 1 + (tempoRatio - 1) * 0.38;
    const projectedAdditional = curWkts >= 10 ? 0 : rawRemainingExp * wktMult * tempoBlend;
    const liveProjectedScore = Math.round(curRuns + projectedAdditional);

    let chaseMetrics = null;
    if (innings === 2 && target && Number(target) > 0) {
        const tgt = Number(target);
        const runsNeeded = Math.max(0, tgt - curRuns);
        const rrr = ballsRemaining > 0 ? round((runsNeeded / ballsRemaining) * 6, 2) : (runsNeeded > 0 ? 99.9 : 0);
        const parAtStageForTarget = round((expectedRunsAtStage / Math.max(1, expectedTotalPar)) * tgt, 1);
        const chaseDeltaVsPar = round(curRuns - parAtStageForTarget, 1);
        chaseMetrics = {
            target: tgt,
            runsNeeded,
            ballsRemaining,
            rrr,
            rrrMinusCrr: round(rrr - crr, 2),
            parAtStageForTarget,
            chaseDeltaVsPar
        };
    }

    const runsDeltaVsPar = round(curRuns - expectedRunsAtStage, 1);
    const wktsDeltaVsPar = round(curWkts - expectedWktsAtStage, 1);
    let momentumScore = clamp(50 + runsDeltaVsPar * 1.4 - wktsDeltaVsPar * 8, 5, 95);
    if (recentOversRuns !== null && safeNum(recentOversRuns) !== null) {
        const recentRpo = Number(recentOversRuns) / 2;
        momentumScore = clamp(momentumScore + (recentRpo - expectedRunRate) * 2.5, 5, 95);
    }
    if (recentOversWkts !== null && safeNum(recentOversWkts) !== null) {
        momentumScore = clamp(momentumScore - Number(recentOversWkts) * 10, 5, 95);
    }
    momentumScore = Math.round(momentumScore);

    let momentumLabel = 'ON_PAR';
    if (momentumScore >= 72) momentumLabel = 'SURGING';
    else if (momentumScore >= 58) momentumLabel = 'AHEAD';
    else if (momentumScore <= 28) momentumLabel = 'COLLAPSING';
    else if (momentumScore <= 42) momentumLabel = 'STALLING';

    const currentPhaseKey = exactOv < 6 ? 'powerplay' : (exactOv < 15 ? 'middle' : 'death');
    const phaseWktAvg = phaseData.expectedFirstInningsPhases[currentPhaseKey]?.expectedWkts ?? 1.8;
    let riskScore = 30 + (phaseWktAvg * 12) + Math.max(0, curWkts - expectedWktsAtStage) * 12;
    if (chaseMetrics && chaseMetrics.rrr > expectedRunRate + 2) {
        riskScore += (chaseMetrics.rrr - expectedRunRate) * 6;
    }
    if (curWkts >= 6) riskScore += 18;
    riskScore = Math.round(clamp(riskScore, 10, 96));

    const wicketRiskLevel = riskScore >= 75 ? 'CRITICAL' : (riskScore >= 55 ? 'HIGH' : (riskScore >= 38 ? 'MODERATE' : 'LOW'));

    const priorProb = clamp(Number(preMatchProbBatTeam) || 50, 8, 92) / 100;
    const priorLogit = Math.log(priorProb / (1 - priorProb));
    let liveBatWinProb;

    if (innings === 2 && chaseMetrics) {
        if (chaseMetrics.runsNeeded <= 0) {
            liveBatWinProb = 99.5;
        } else if (curWkts >= 10 || ballsRemaining <= 0) {
            liveBatWinProb = 0.5;
        } else {
            const capacitySurplus = projectedAdditional - chaseMetrics.runsNeeded;
            const progressWeight = clamp(ballsBowled / totalBalls, 0.08, 1);
            const liveLogit = priorLogit * (1 - progressWeight * 0.72) + (capacitySurplus / 16) * (0.65 + progressWeight * 0.75);
            liveBatWinProb = round(clamp(sigmoid(liveLogit) * 100, 1, 99), 1);
        }
    } else {
        const venuePar = venueStats.historicalParScore ?? expectedTotalPar;
        const surplus = liveProjectedScore - venuePar;
        const progressWeight = clamp(ballsBowled / totalBalls, 0.05, 0.85);
        const liveLogit = priorLogit * (1 - progressWeight * 0.45) + (surplus / 22) * (0.4 + progressWeight * 0.6);
        liveBatWinProb = round(clamp(sigmoid(liveLogit) * 100, 4, 96), 1);
    }

    return {
        isPrediction: true,
        innings,
        state: { runs: curRuns, wickets: curWkts, overs: ballsToOvers(ballsBowled), ballsBowled, ballsRemaining },
        crr,
        expectedRunRate,
        expectedRunsAtStage,
        expectedWktsAtStage,
        liveProjectedScore,
        chaseMetrics,
        momentum: {
            score: momentumScore,
            label: momentumLabel,
            runsDeltaVsPar,
            wktsDeltaVsPar
        },
        wicketLossRisk: {
            score: riskScore,
            level: wicketRiskLevel,
            currentPhase: currentPhaseKey
        },
        liveWinProbability: {
            battingTeamProb: liveBatWinProb,
            bowlingTeamProb: round(100 - liveBatWinProb, 1)
        },
        overCurve: curve,
        confidence: getConfidence(venueStats.sampleSize)
    };
}

// ============================================================================
// 9. ADVANCED TRADING INTELLIGENCE & ODDS MISPRICING DETECTOR
// ============================================================================

export function normalizeOddsInput(rawVal) {
    const n = safeNum(rawVal);
    if (n === null || n <= 0) return null;
    if (n > 1.01 && n < 15) return { decimal: round(n, 3), format: 'decimal' };
    if (n >= 15 && n <= 999) return { decimal: round(1 + n / 100, 3), format: 'paise_converted' };
    return null;
}

export function analyzeTradingSignals({
    modelProbA,
    teamAName = 'Team A',
    teamBName = 'Team B',
    confidence,
    oddsA = null,
    oddsB = null,
    liveAnalysis = null,
    phaseData = null
}) {
    const probA = clamp(Number(modelProbA) || 50, 1, 99);
    const probB = round(100 - probA, 1);

    const expectedVsActual = liveAnalysis
        ? {
            available: true,
            runsDelta: liveAnalysis.momentum.runsDeltaVsPar,
            wktsDelta: liveAnalysis.momentum.wktsDeltaVsPar,
            crrVsExpected: round(liveAnalysis.crr - liveAnalysis.expectedRunRate, 2),
            status: liveAnalysis.momentum.runsDeltaVsPar >= 8
                ? 'Outperforming Venue Par'
                : (liveAnalysis.momentum.runsDeltaVsPar <= -8 ? 'Underperforming Venue Par' : 'Tracking Venue Par')
        }
        : { available: false, status: 'Enable Live Mode above to track Expected vs Actual performance' };

    let acceleration = { available: false, label: 'Insufficient phase data' };
    if (phaseData?.expectedFirstInningsPhases) {
        const ppRpo = phaseData.expectedFirstInningsPhases.powerplay.expectedRpo;
        const midRpo = phaseData.expectedFirstInningsPhases.middle.expectedRpo;
        const deathRpo = phaseData.expectedFirstInningsPhases.death.expectedRpo;
        const deathLift = round(deathRpo - midRpo, 2);
        acceleration = {
            available: true,
            ppToMidDelta: round(midRpo - ppRpo, 2),
            midToDeathLift: deathLift,
            label: deathLift >= 1.8
                ? `High Death Surge (+${deathLift} RPO lift in 16–20o)`
                : (deathLift <= 0.6
                    ? `Flat / Slowing Finish (+${deathLift} RPO in 16–20o)`
                    : `Standard Acceleration (+${deathLift} RPO in 16–20o)`)
        };
    }

    let collapseIndicator = {
        active: false,
        severity: 0,
        level: 'NORMAL',
        reasons: ['Enable Live Mode to monitor real-time collapse indicators']
    };
    if (liveAnalysis) {
        const reasons = [];
        let sev = 0;
        if (liveAnalysis.momentum.wktsDeltaVsPar >= 2) {
            sev += 35;
            reasons.push(`+${liveAnalysis.momentum.wktsDeltaVsPar} wickets above venue par at ${liveAnalysis.state.overs} ov`);
        }
        if (liveAnalysis.state.wickets >= 5 && liveAnalysis.state.ballsBowled <= 72) {
            sev += 35;
            reasons.push(`${liveAnalysis.state.wickets} wickets down before 12 overs`);
        }
        if (liveAnalysis.momentum.runsDeltaVsPar <= -12) {
            sev += 20;
            reasons.push(`Scoring ${Math.abs(liveAnalysis.momentum.runsDeltaVsPar)} runs behind stage par`);
        }
        if (liveAnalysis.chaseMetrics && liveAnalysis.chaseMetrics.rrrMinusCrr >= 3.0) {
            sev += 25;
            reasons.push(`Required RR exceeds CRR by +${liveAnalysis.chaseMetrics.rrrMinusCrr}`);
        }
        sev = clamp(sev, 0, 100);
        collapseIndicator = {
            active: sev >= 45,
            severity: sev,
            level: sev >= 70 ? 'HIGH_COLLAPSE_RISK' : (sev >= 45 ? 'ELEVATED_PRESSURE' : 'STABLE'),
            reasons: reasons.length ? reasons : ['No active collapse triggers detected']
        };
    }

    const normA = normalizeOddsInput(oddsA);
    const normB = normalizeOddsInput(oddsB);
    let marketComparison = {
        available: false,
        note: 'Enter decimal odds (e.g. 1.85) or exchange paise (e.g. 85) to compare statistical probability vs market.'
    };

    if (normA || normB) {
        const rawImpA = normA ? (1 / normA.decimal) * 100 : null;
        const rawImpB = normB ? (1 / normB.decimal) * 100 : null;
        const overround = (rawImpA !== null && rawImpB !== null) ? round(rawImpA + rawImpB - 100, 2) : null;

        let fairMktA = rawImpA;
        let fairMktB = rawImpB;
        if (rawImpA !== null && rawImpB !== null && (rawImpA + rawImpB) > 0) {
            fairMktA = (rawImpA / (rawImpA + rawImpB)) * 100;
            fairMktB = (rawImpB / (rawImpA + rawImpB)) * 100;
        } else if (rawImpA !== null) {
            fairMktB = 100 - rawImpA;
        } else if (rawImpB !== null) {
            fairMktA = 100 - rawImpB;
        }

        const edgeA = round(probA - fairMktA, 1);
        const edgeB = round(probB - fairMktB, 1);
        const lowConf = confidence?.isLowConfidence ?? true;
        const threshold = lowConf ? 8.5 : 4.5;

        let signal = 'FAIRLY_PRICED';
        let signalText = 'Model probability aligns closely with fair market pricing.';
        if (edgeA >= threshold) {
            signal = 'POTENTIAL_MISPRICING_A';
            signalText = `Model prices ${teamAName} +${edgeA}% above market-implied probability${lowConf ? ' (caution: low sample confidence)' : ''}.`;
        } else if (edgeB >= threshold) {
            signal = 'POTENTIAL_MISPRICING_B';
            signalText = `Model prices ${teamBName} +${edgeB}% above market-implied probability${lowConf ? ' (caution: low sample confidence)' : ''}.`;
        }

        marketComparison = {
            available: true,
            oddsA: normA?.decimal ?? null,
            oddsB: normB?.decimal ?? null,
            rawImpliedA: rawImpA !== null ? round(rawImpA, 1) : null,
            rawImpliedB: rawImpB !== null ? round(rawImpB, 1) : null,
            fairMarketProbA: round(fairMktA, 1),
            fairMarketProbB: round(fairMktB, 1),
            overroundPct: overround,
            modelProbA: probA,
            modelProbB: probB,
            edgeA,
            edgeB,
            signal,
            signalText,
            disclaimer: 'Statistical divergence indicator only — never a guaranteed outcome or financial advice.'
        };
    }

    return {
        isPrediction: true,
        expectedVsActual,
        acceleration,
        collapseIndicator,
        marketComparison,
        overWiseTrends: liveAnalysis?.overCurve || (phaseData ? buildOverByOverCurve(phaseData) : [])
    };
}

// ============================================================================
// 10. HISTORICAL MATCH SIMILARITY ENGINE
// ============================================================================

export function findSimilarMatches(allNormalizedMatches, targetContext = {}, limit = 5) {
    if (!Array.isArray(allNormalizedMatches) || allNormalizedMatches.length === 0) {
        return { matches: [], summary: null };
    }

    const {
        format = 'T20',
        venue = '',
        pitchCondition = '',
        pitchTrack = '',
        teamA = '',
        teamB = '',
        expectedScore = null,
        pacePct = null,
        liveOvers = null,
        liveRuns = null,
        liveInnings = 1,
        excludeMatchId = null
    } = targetContext;

    const vLow = String(venue || '').trim().toLowerCase();
    const cLow = String(pitchCondition || '').trim().toLowerCase();
    const trkLow = String(pitchTrack || '').trim().toLowerCase();
    const aLow = String(teamA || '').trim().toLowerCase();
    const bLow = String(teamB || '').trim().toLowerCase();

    const pool = allNormalizedMatches.filter(m => {
        if (excludeMatchId && m.id === excludeMatchId) return false;
        if (format && format !== 'All' && m.format !== format) return false;
        return m.inn1.runs > 0;
    });

    const scored = pool.map(m => {
        let score = 0;
        let maxPossible = 0;
        const matchedFactors = [];

        if (vLow) {
            maxPossible += 30;
            if (m.venue.toLowerCase().includes(vLow) || vLow.includes(m.venue.toLowerCase())) {
                score += 30;
                matchedFactors.push('Same Venue');
            }
        }

        if (cLow && cLow !== 'all') {
            maxPossible += 12;
            if (m.pitchCondition.toLowerCase() === cLow) {
                score += 12;
                matchedFactors.push(m.pitchCondition);
            }
        }
        if (trkLow) {
            maxPossible += 8;
            if (m.pitchTrack.toLowerCase().includes(trkLow)) {
                score += 8;
                matchedFactors.push('Same Strip');
            }
        }

        if (expectedScore !== null && Number.isFinite(expectedScore)) {
            maxPossible += 24;
            const diff = Math.abs(m.inn1.runs - expectedScore);
            score += clamp(24 * (1 - diff / 45), 0, 24);
            if (diff <= 14) matchedFactors.push(`1st Inn ${m.inn1.runs}`);
        }

        const mTotBowl = m.inn1.pacers + m.inn1.spinners + m.inn2.pacers + m.inn2.spinners;
        if (pacePct !== null && mTotBowl > 0) {
            maxPossible += 12;
            const mPacePct = ((m.inn1.pacers + m.inn2.pacers) / mTotBowl) * 100;
            const diff = Math.abs(mPacePct - pacePct);
            score += clamp(12 * (1 - diff / 50), 0, 12);
            if (diff <= 15) matchedFactors.push('Pace/Spin Match');
        }

        if (aLow || bLow) {
            maxPossible += 14;
            const mt1 = m.team1.toLowerCase();
            const mt2 = m.team2.toLowerCase();
            const hasA = aLow && (mt1 === aLow || mt2 === aLow);
            const hasB = bLow && (mt1 === bLow || mt2 === bLow);
            if (hasA && hasB) {
                score += 14;
                matchedFactors.push('Exact H2H');
            } else if (hasA || hasB) {
                score += 7;
                matchedFactors.push('Shared Team');
            }
        }

        if (liveOvers !== null && liveRuns !== null && liveOvers >= 5) {
            const innObj = liveInnings === 2 ? m.inn2 : m.inn1;
            let histRunsAtCp = null;
            let cpLabel = '';
            if (liveOvers >= 5 && liveOvers <= 8 && innObj.cumulative.ov6 !== null) {
                histRunsAtCp = innObj.cumulative.ov6; cpLabel = '6o';
            } else if (liveOvers > 8 && liveOvers <= 12 && innObj.cumulative.ov10 !== null) {
                histRunsAtCp = innObj.cumulative.ov10; cpLabel = '10o';
            } else if (liveOvers > 12 && liveOvers <= 17 && innObj.cumulative.ov15 !== null) {
                histRunsAtCp = innObj.cumulative.ov15; cpLabel = '15o';
            }
            if (histRunsAtCp !== null) {
                maxPossible += 25;
                const diff = Math.abs(histRunsAtCp - liveRuns);
                score += clamp(25 * (1 - diff / 35), 0, 25);
                if (diff <= 12) matchedFactors.push(`Similar ${cpLabel} (${histRunsAtCp})`);
            }
        }

        if (maxPossible === 0) {
            return { match: m, similarityPct: 50, matchedFactors: ['Same Format'] };
        }

        const similarityPct = Math.round(clamp((score / maxPossible) * 100, 1, 99));
        return { match: m, similarityPct, matchedFactors };
    });

    const top = scored
        .sort((a, b) => b.similarityPct - a.similarityPct || b.match.orderVal - a.match.orderVal)
        .slice(0, limit);

    const topRaw = top.map(x => x.match);
    const bat1stWins = topRaw.filter(m => m.result === 'BAT_FIRST').length;
    const chaseWins = topRaw.filter(m => m.result === 'CHASE').length;
    const decided = bat1stWins + chaseWins;

    return {
        matches: top,
        summary: top.length > 0 ? {
            count: top.length,
            batFirstWins: bat1stWins,
            chaseWins,
            decided,
            batFirstWinPct: decided > 0 ? Math.round((bat1stWins / decided) * 100) : null,
            chaseWinPct: decided > 0 ? Math.round((chaseWins / decided) * 100) : null,
            avgFirstInnings: Math.round(mean(topRaw.map(m => m.inn1.runs)) ?? 0),
            avgSecondInnings: Math.round(mean(topRaw.map(m => m.inn2.runs).filter(r => r > 0)) ?? 0)
        } : null
    };
}

// ============================================================================
// 11. MASTER AI MATCH INTELLIGENCE ORCHESTRATOR
// ============================================================================

export function generateFullIntelligenceReport({
    allMatches = [],
    filteredMatches = null,
    context = {}
}) {
    const allNorm = normalizeDataset(allMatches);
    const activeFormat = context.format && context.format !== 'All' ? context.format : 'T20';
    const allFormatNorm = allNorm.filter(m => m.format === activeFormat);
    const scopeNorm = Array.isArray(filteredMatches) ? normalizeDataset(filteredMatches) : allFormatNorm;

    const venueStats = analyzeVenue(scopeNorm, activeFormat);
    const pitchStats = analyzePitch(scopeNorm, activeFormat, context);
    const phaseStats = analyzePhases(scopeNorm, allFormatNorm, activeFormat);

    let teamComparison = null;
    let winProbability = null;
    if (context.teamA && context.teamB && context.teamA.toLowerCase() !== context.teamB.toLowerCase()) {
        teamComparison = compareTeams(context.teamA, context.teamB, allNorm, activeFormat, scopeNorm);
        winProbability = calculateWinProbability({
            teamComparison,
            venueStats,
            pitchStats,
            battingFirstTeam: context.battingFirstTeam || null
        });
    }

    const battingProfile = context.battingFirstTeam === 'B'
        ? teamComparison?.teamB
        : teamComparison?.teamA;
    const bowlingProfile = context.battingFirstTeam === 'B'
        ? teamComparison?.teamA
        : teamComparison?.teamB;

    const scorePrediction = predictScore({
        venueMatches: scopeNorm,
        allFormatMatches: allFormatNorm,
        battingTeamProfile: battingProfile || null,
        bowlingTeamProfile: bowlingProfile || null,
        format: activeFormat
    });

    let liveAnalysis = null;
    if (context.live && context.live.enabled) {
        const batProb = context.live.battingSide === 'B'
            ? (winProbability?.teamBProb ?? 50)
            : (winProbability?.teamAProb ?? 50);
        liveAnalysis = analyzeLiveMatch({
            format: activeFormat,
            innings: Number(context.live.innings) || 1,
            runs: context.live.runs,
            wickets: context.live.wickets,
            overs: context.live.overs,
            target: context.live.target,
            recentOversRuns: context.live.recentOversRuns,
            recentOversWkts: context.live.recentOversWkts,
            preMatchProbBatTeam: batProb,
            venueMatches: scopeNorm,
            allFormatMatches: allFormatNorm
        });
    }

    const activeProbA = liveAnalysis
        ? (context.live?.battingSide === 'B'
            ? liveAnalysis.liveWinProbability.bowlingTeamProb
            : liveAnalysis.liveWinProbability.battingTeamProb)
        : (winProbability?.teamAProb ?? 50);

    const tradingIntelligence = analyzeTradingSignals({
        modelProbA: activeProbA,
        teamAName: context.teamA || 'Team A',
        teamBName: context.teamB || 'Team B',
        confidence: winProbability?.confidence || venueStats.confidence,
        oddsA: context.oddsA,
        oddsB: context.oddsB,
        liveAnalysis,
        phaseData: phaseStats
    });

    const similarMatches = findSimilarMatches(allNorm, {
        format: activeFormat,
        venue: context.venue,
        pitchCondition: context.cond,
        pitchTrack: context.track,
        teamA: context.teamA,
        teamB: context.teamB,
        expectedScore: scorePrediction.expectedFirstInnings,
        pacePct: pitchStats.paceVsSpin.available ? pitchStats.paceVsSpin.pacePct : null,
        liveOvers: liveAnalysis ? liveAnalysis.state.overs : null,
        liveRuns: liveAnalysis ? liveAnalysis.state.runs : null,
        liveInnings: liveAnalysis ? liveAnalysis.innings : 1
    }, 5);

    const insights = [];
    if (venueStats.sampleSize === 0) {
        insights.push({ type: 'warn', badge: 'NO DATA', text: 'No matching scorecards in current filter scope. Add matches or broaden filters.' });
    } else {
        insights.push({
            type: 'stat',
            badge: 'ACTUAL',
            text: `Sample (n=${venueStats.sampleSize}): Avg 1st Inn ${venueStats.avgFirstInnings ?? '-'} (Par ${venueStats.historicalParScore ?? '-'}) • ${pitchStats.inningsAdvantage.verdict}.`
        });
        if (pitchStats.paceVsSpin.available) {
            insights.push({
                type: 'stat',
                badge: 'ACTUAL',
                text: `Surface: ${pitchStats.paceVsSpin.verdict} (${pitchStats.paceVsSpin.pacePct}% Pace vs ${pitchStats.paceVsSpin.spinPct}% Spin across ${pitchStats.paceVsSpin.sampleMatches}m).`
            });
        }
        if (pitchStats.freshVsUsed.status === 'USED') {
            insights.push({ type: 'warn', badge: 'STRIP WEAR', text: pitchStats.freshVsUsed.wearIndicator });
        }
        insights.push({
            type: 'pred',
            badge: 'AI MODEL',
            text: `1st Inn Projection: ${scorePrediction.expectedFirstInnings} (range ${scorePrediction.expectedRange.low}–${scorePrediction.expectedRange.high}; PP ${scorePrediction.phaseProjections.powerplay.runs} • Mid ${scorePrediction.phaseProjections.middle.runs} • Death ${scorePrediction.phaseProjections.death.runs}).`
        });
        if (winProbability?.available) {
            const fav = winProbability.teamAProb >= winProbability.teamBProb
                ? `${winProbability.teamA} (${winProbability.teamAProb}%)`
                : `${winProbability.teamB} (${winProbability.teamBProb}%)`;
            insights.push({
                type: 'pred',
                badge: 'AI MODEL',
                text: `Win Edge: ${fav} • ${winProbability.tossImpact.preferredRole} [${winProbability.confidence.label} Conf].`
            });
        }
        if (tradingIntelligence.marketComparison.available && tradingIntelligence.marketComparison.signal !== 'FAIRLY_PRICED') {
            insights.push({ type: 'trade', badge: 'TRADING', text: tradingIntelligence.marketComparison.signalText });
        }
    }

    const allTeams = [...new Set(
        allFormatNorm.flatMap(m => [m.team1, m.team2]).filter(t => cleanTeamName(t) !== null)
    )].sort((a, b) => a.localeCompare(b));

    return {
        meta: {
            format: activeFormat,
            totalDbMatches: allNorm.length,
            filteredSampleSize: scopeNorm.length,
            allTeams,
            generatedAt: Date.now()
        },
        insights,
        venue: venueStats,
        pitch: pitchStats,
        phases: phaseStats,
        scorePrediction,
        teamComparison,
        winProbability,
        liveAnalysis,
        tradingIntelligence,
        similarMatches
    };
}

// ============================================================================
// 12. BUILT-IN SELF-TEST SUITE
// ============================================================================

export function runEngineSelfTests() {
    const results = [];
    const assert = (name, cond, detail = '') => results.push({ name, pass: Boolean(cond), detail });

    assert('oversToBalls(19.4) === 118', oversToBalls(19.4) === 118);
    assert('ballsToOvers(118) === 19.4', ballsToOvers(118) === 19.4);

    const indivInn = normalizeInnings({ runs: 175, wkts: 6, overs: 20, ov6: 48, ov10: 32, ov15: 42, ov20: 53, ov6Wkt: 1, ov10Wkt: 1, ov15Wkt: 2, ov20Wkt: 2 }, 'T20');
    assert('Individual phase mode kept', indivInn.phaseMode === 'individual');
    assert('Middle overs (7-15) = 74', indivInn.phases.middle.runs === 74);
    assert('Derived cumulative 10o = 80', indivInn.cumulative.ov10 === 80);

    const cumInn = normalizeInnings({ runs: 175, wkts: 6, overs: 20, ov6: 48, ov10: 80, ov15: 122, ov20: 175 }, 'T20');
    assert('Legacy cumulative auto-converted', cumInn.phaseMode === 'converted_from_cumulative');
    assert('Converted death phase = 53', cumInn.phases.death.runs === 53);

    const emptyRep = generateFullIntelligenceReport({ allMatches: [], filteredMatches: [], context: { format: 'T20' } });
    assert('Empty dataset safe', emptyRep.venue.sampleSize === 0 && Number.isFinite(emptyRep.scorePrediction.expectedFirstInnings));

    const sampleMatches = [
        { id: '1', format: 'T20', matchNo: '1', venue: 'Wankhede', pitchTrack: 'Strip A', team1: 'MI', team2: 'CSK', winner: 'CSK Won (Chase)', inn1: { runs: 178, wkts: 6, overs: 20, ov6: 52, ov10: 30, ov15: 41, ov20: 55, ov6Wkt: 1, ov10Wkt: 1, ov15Wkt: 2, ov20Wkt: 2, pacers: 4, spinners: 2 }, inn2: { runs: 181, wkts: 4, overs: 19.2, ov6: 56, ov10: 34, ov15: 45, ov20: 46, ov6Wkt: 1, ov10Wkt: 1, ov15Wkt: 1, ov20Wkt: 1, pacers: 3, spinners: 1 } },
        { id: '2', format: 'T20', matchNo: '2', venue: 'Wankhede', pitchTrack: 'Strip A', team1: 'CSK', team2: 'MI', winner: 'MI Won (Chase)', inn1: { runs: 162, wkts: 8, overs: 20, ov6: 44, ov10: 28, ov15: 40, ov20: 50, ov6Wkt: 2, ov10Wkt: 2, ov15Wkt: 2, ov20Wkt: 2, pacers: 4, spinners: 4 }, inn2: { runs: 165, wkts: 5, overs: 18.4, ov6: 50, ov10: 35, ov15: 42, ov20: 38, ov6Wkt: 1, ov10Wkt: 1, ov15Wkt: 2, ov20Wkt: 1, pacers: 2, spinners: 3 } }
    ];
    const fullRep = generateFullIntelligenceReport({
        allMatches: sampleMatches,
        filteredMatches: sampleMatches,
        context: {
            format: 'T20',
            venue: 'Wankhede',
            teamA: 'MI',
            teamB: 'CSK',
            battingFirstTeam: 'A',
            oddsA: 2.1,
            oddsB: 1.8,
            live: { enabled: true, innings: 2, runs: 92, wickets: 2, overs: 10.0, target: 175 }
        }
    });
    assert('Win probabilities sum to 100', Math.abs((fullRep.winProbability.teamAProb + fullRep.winProbability.teamBProb) - 100) < 0.01);
    assert('Used pitch strip detected', fullRep.pitch.freshVsUsed.status === 'USED');
    assert('Live RRR computed (83 off 60 = 8.3)', fullRep.liveAnalysis.chaseMetrics.rrr === 8.3);
    assert('Trading odds overround > 0', fullRep.tradingIntelligence.marketComparison.overroundPct > 0);
    assert('Phase projections sum to expected score',
        (fullRep.scorePrediction.phaseProjections.powerplay.runs +
         fullRep.scorePrediction.phaseProjections.middle.runs +
         fullRep.scorePrediction.phaseProjections.death.runs) === fullRep.scorePrediction.expectedFirstInnings
    );

    const passed = results.filter(r => r.pass).length;
    return { passed, total: results.length, allPassed: passed === results.length, results };
}
