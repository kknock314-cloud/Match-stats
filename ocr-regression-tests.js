/**
 * PitchStats Pro V96 — Complete 11-Case Automated Regression Test Suite
 * Tests BOTH innings independently across all required scenarios:
 *  1. Normal 20-over innings (1st & 2nd innings)
 *  2. Chase completed at 17 overs (SYT vs SYS CREX 1000053046 exact dataset)
 *  3. Chase completed at 15 overs (6=55, 10=96, final=142 at 15.0)
 *  4. All-out innings before 20 overs (18.2 ov, 114-10)
 *  5. Rain-shortened innings (17 ov: 6=55, 10=80, final=163 at 17.0 -> 1-6:55, 7-10:25, 11-17:83, 16-20:null)
 *  6. Missing 10-over Pass value (no fabricated value; verified 7-15 span)
 *  7. Missing final session milestone (uses actual final innings score)
 *  8. Wicket at 0.4 overs (2nd inn Oliver Davies 1-8 0.4 + ball-by-ball commentary + false-positive guard)
 *  9. Multiple wickets in the same phase (SYT 3w in 7-10 with 8.6; SYS 4w in 11-15)
 * 10. DLS match with revised target (target 169 kept strictly separate from 163 actual runs)
 * 11. Match result ("Sydney Thunder won by 5 runs (DLS METHOD)" & garbled "Svdney Thunderwaon") rejected from player data
 *     + Chris Green O=11 -> 1.0 over repair
 *
 * Run in browser console:
 *   import('./ocr-regression-tests.js').then(m => m.runV96RegressionSuite())
 */

import {
    LayoutMemoryStore,
    extractStructuredScorecardFromLayout,
    parseMatchResult,
    isMatchResultOrBannerLine,
    CANONICAL_LAYOUT_PRIORS,
    SCREENSHOT_PROFILES
} from './ocr-layout.js';

import {
    calculateInningsSessionPhases,
    parseCrexSessionRow
} from './ocr-session-engine.js';

import {
    parseCricketOverBall,
    parseFallOfWicketRow,
    extractWicketsFromCommentary,
    classifyWicketsByPhase
} from './ocr-fow-engine.js';

import {
    mergeAndValidateExtractions,
    validateAndRepairBowler
} from './ocr-validator.js';

function mkW(text, nxc, nyc, tag = 'neutral_text', w = 0.04, conf = 90) {
    return {
        text: String(text),
        nx0: Math.max(0, nxc - w * 0.5),
        nx1: Math.min(1, nxc + w * 0.5),
        ny0: Math.max(0, nyc - 0.008),
        ny1: Math.min(1, nyc + 0.008),
        nxc,
        nyc,
        conf,
        color: { tag }
    };
}

export function runV96RegressionSuite() {
    const results = [];
    const check = (id, name, expected, actual) => {
        const expStr = JSON.stringify(expected);
        const actStr = JSON.stringify(actual);
        const pass = expStr === actStr;
        results.push({ id, name, pass, expected: expStr, actual: actStr });
    };

    // CASE 1: Normal 20-over innings (both innings independently)
    const inn1Norm = calculateInningsSessionPhases(
        [{ over: 6, min: 48, max: 58, open: 50, pass: 56 }, { over: 10, min: 78, max: 88, open: 82, pass: 81 }, { over: 15, min: 118, max: 132, open: 124, pass: 123 }, { over: 20, min: 158, max: 175, open: 168, pass: 164 }],
        { totalRuns: 164, wickets: 10, overs: '20.0' }
    );
    const inn2Norm = calculateInningsSessionPhases(
        [{ over: 6, min: 44, max: 55, open: 49, pass: 48 }, { over: 10, min: 76, max: 86, open: 80, pass: 85 }, { over: 15, min: 120, max: 134, open: 126, pass: 130 }, { over: 20, min: 160, max: 172, open: 165, pass: 166 }],
        { totalRuns: 166, wickets: 5, overs: '20.0' }
    );
    check(1, 'Case 1a: Normal 20-over 1st innings (56, 25, 42, 41)', [56, 25, 42, 41], inn1Norm.sessions.map(s => s.runs));
    check(1, 'Case 1b: Normal 20-over 2nd innings (48, 37, 45, 36)', [48, 37, 45, 36], inn2Norm.sessions.map(s => s.runs));

    // CASE 2: Chase completed at 17 overs (CREX 1000053046 SYS 2nd Inn: 6=55, 10=96, 15=142, final=163 at 17.0)
    const inn2Chase17 = calculateInningsSessionPhases(
        [{ over: 6, min: 50, max: 60, open: 54, pass: 55 }, { over: 10, min: 87, max: 99, open: 91, pass: 96 }, { over: 15, min: 137, max: 152, open: 143, pass: 142 }],
        { totalRuns: 163, wickets: 7, overs: '17.0', allottedOvers: 17 }
    );
    check(2, 'Case 2a: Chase 17 ov standard phases (55, 41, 46, null)', [55, 41, 46, null], inn2Chase17.sessions.map(s => s.runs));
    check(2, 'Case 2b: Chase 17 ov partial final phase 16-17 = 21', { phase: '16-17', runs: 21 }, inn2Chase17.finalPartialPhase ? { phase: inn2Chase17.finalPartialPhase.phase, runs: inn2Chase17.finalPartialPhase.runs } : null);

    // CASE 3: Chase completed at 15 overs (6=55, 10=96, wins at 15.0 with 142 -> 55, 41, 46, 16-20=null)
    const inn2Chase15 = calculateInningsSessionPhases(
        [{ over: 6, min: 50, max: 60, open: 54, pass: 55 }, { over: 10, min: 87, max: 99, open: 91, pass: 96 }],
        { totalRuns: 142, wickets: 3, overs: '15.0', allottedOvers: 20 }
    );
    check(3, 'Case 3a: Early chase 15 ov (55, 41, 46, null)', [55, 41, 46, null], inn2Chase15.sessions.map(s => s.runs));
    check(3, 'Case 3b: Early chase 15 ov marks 16-20 innings_ended_early', 'innings_ended_early', inn2Chase15.sessions[3].status);

    // CASE 4: All-out innings before 20 overs (DC 114-10 in 18.2 ov; 6=43, 10=73, 15=97)
    const innAllOut = calculateInningsSessionPhases(
        [{ over: 6, pass: 43 }, { over: 10, pass: 73 }, { over: 15, pass: 97 }],
        { totalRuns: 114, wickets: 10, overs: '18.2', allottedOvers: 20 }
    );
    check(4, 'Case 4a: All-out 18.2 ov standard phases (43, 30, 24, null)', [43, 30, 24, null], innAllOut.sessions.map(s => s.runs));
    check(4, 'Case 4b: All-out 18.2 ov final partial 16-18.2 = 17', { phase: '16-18.2', runs: 17 }, innAllOut.finalPartialPhase ? { phase: innAllOut.finalPartialPhase.phase, runs: innAllOut.finalPartialPhase.runs } : null);

    // CASE 5: Rain-shortened 1st innings (SYT 1000053046: 6=55, 10=80, 17=163 -> 1-6:55, 7-10:25, 11-17:83, 16-20:null)
    const inn1Rain17 = calculateInningsSessionPhases(
        [{ over: 6, min: 45, max: 56, open: 52, pass: 55 }, { over: 10, min: 78, max: 84, open: 82, pass: 80 }, { over: 17, min: 150, max: 177, open: 150, pass: 163 }],
        { totalRuns: 163, wickets: 6, overs: '17.0', allottedOvers: 17 }
    );
    check(5, 'Case 5a: Rain-shortened 17 ov 1st inn (55, 25, null, null)', [55, 25, null, null], inn1Rain17.sessions.map(s => s.runs));
    check(5, 'Case 5b: Rain-shortened 17 ov combined final 11-17 = 83', { phase: '11-17', runs: 83 }, inn1Rain17.finalPartialPhase ? { phase: inn1Rain17.finalPartialPhase.phase, runs: inn1Rain17.finalPartialPhase.runs } : null);

    // CASE 6: Missing 10-over Pass value (6=55, 15=125, 20=175 -> NEVER invent 10-over Pass!)
    const innMiss10 = calculateInningsSessionPhases(
        [{ over: 6, pass: 55 }, { over: 15, pass: 125 }, { over: 20, pass: 175 }],
        { totalRuns: 175, wickets: 6, overs: '20.0' }
    );
    check(6, 'Case 6a: Missing 10o Pass keeps 7-10 & 11-15 null (55, null, null, 50)', [55, null, null, 50], innMiss10.sessions.map(s => s.runs));
    check(6, 'Case 6b: Missing 10o Pass reports verified span 7-15 = 70', { phase: '7-15', runs: 70 }, innMiss10.partialSessions[0] ? { phase: innMiss10.partialSessions[0].phase, runs: innMiss10.partialSessions[0].runs } : null);

    // CASE 7: Missing final 20-over session Pass (6=50, 10=88, 15=135; final=182 at 20.0 -> uses actual final 182!)
    const innMissFinal = calculateInningsSessionPhases(
        [{ over: 6, pass: 50 }, { over: 10, pass: 88 }, { over: 15, pass: 135 }],
        { totalRuns: 182, wickets: 5, overs: '20.0' }
    );
    check(7, 'Case 7: Missing 20o Pass uses actual final score (50, 38, 47, 47)', [50, 38, 47, 47], innMissFinal.sessions.map(s => s.runs));

    // CASE 8: Wicket at 0.4 overs (CREX 1000053045 SYS 2nd Inn Oliver Davies 1-8 0.4 + commentary + false positive guard)
    const ov04 = parseCricketOverBall('0.4');
    const fow04 = parseFallOfWicketRow('Oliver Davies 1-8 0.4', { provider: 'crex-dark' });
    const commWkts = extractWicketsFromCommentary([
        '0.3 Almost bowled! Close call, no wicket there',
        '0.4 W OUT! Oliver Davies c Gilkes b Boult 7(3) 8/1',
        '1.2 Dropped catch at slip, survives!'
    ]);
    check(8, 'Case 8a: Over 0.4 parsed as legal ball 4 (NOT 0.4 decimal, NOT discarded)', { over: '0.4', totalBalls: 4 }, ov04 ? { over: ov04.over, totalBalls: ov04.totalBalls } : null);
    check(8, 'Case 8b: FOW 1-8 at 0.4 parsed accurately in 1-6 phase', { wicket: 1, score: 8, over: '0.4', phase: '1-6' }, fow04 ? { wicket: fow04.wicket, score: fow04.score, over: fow04.over, phase: fow04.phase } : null);
    check(8, 'Case 8c: Commentary detects 0.4 W & rejects false positives ("Almost bowled", "Dropped")', [{ wicket: 1, over: '0.4', phase: '1-6' }], commWkts.map(w => ({ wicket: w.wicket, over: w.over, phase: w.phase })));

    // CASE 9: Multiple wickets in the same phase (BOTH SYT 1st Inn with .6 notation & SYS 2nd Inn with 0.4!)
    const sytFowEvents = [
        'Sam Konstas 1-60 7.1',
        'Cameron Bancroft 2-67 8.3',
        'David Warner 3-72 8.6',
        'Sam Billings 4-111 11.6',
        'Chris Green 5-148 14.4',
        'Daniel Sams 6-157 15.6'
    ].map(line => parseFallOfWicketRow(line, { provider: 'crex-dark' }));
    const sysFowEvents = [
        'Oliver Davies 1-8 0.4',
        'Tim Seifert 2-61 6.4',
        'Josh Philippe 3-93 9.3',
        'Jordan Silk 4-105 11.2',
        'Jack Edwards 5-132 14.1',
        'Joel Davies 6-132 14.2',
        'Ben Dwarshuis 7-138 14.5'
    ].map(line => parseFallOfWicketRow(line, { provider: 'crex-dark' }));

    const sytWktClass = classifyWicketsByPhase(sytFowEvents, '17.0');
    const sysWktClass = classifyWicketsByPhase(sysFowEvents, '17.0');
    check(9, 'Case 9a: SYT 1st Inn FOW phases (0, 3, 2, 1) incl. 8.6/11.6/15.6', { '1-6': 0, '7-10': 3, '11-15': 2, '16-20': 1 }, sytWktClass.phaseWickets);
    check(9, 'Case 9b: SYS 2nd Inn FOW phases (1, 2, 4, 0) incl. 0.4 & 4w in 11-15', { '1-6': 1, '7-10': 2, '11-15': 4, '16-20': 0 }, sysWktClass.phaseWickets);
    check(9, 'Case 9c: SYS cumulative wickets at milestones (6:1, 10:3, 15:7, 20:null)', { 6: 1, 10: 3, 15: 7, 20: null }, sysWktClass.cumulativeAtMilestones);

    // CASE 10: DLS match with revised target kept separate from actual innings score
    const dlsRes = parseMatchResult('Sydney Thunder won by 5 runs (DLS method), 17 Overs game due to rain, target 169');
    check(10, 'Case 10: DLS result & revised target separated from innings score', { winner: 'Sydney Thunder', margin: 5, resultType: 'runs', method: 'DLS', revisedTarget: 169, reducedOvers: 17 }, dlsRes ? { winner: dlsRes.winner, margin: dlsRes.margin, resultType: dlsRes.resultType, method: dlsRes.method, revisedTarget: dlsRes.revisedTarget, reducedOvers: dlsRes.reducedOvers } : null);

    // CASE 11: Match result anti-contamination ("Svdney Thunderwaon" blocked) + Chris Green O=11 -> 1.0 repair
    const store = new LayoutMemoryStore();
    const crexDarkProf = { provider: 'crex-dark', theme: 'dark', aspectBucket: 'tall_20_9', activeInnings: 2, hasSessionPassColors: false };
    const bc = CANONICAL_LAYOUT_PRIORS['crex-dark'].batCols;
    const noisyWords = [
        mkW('SYT', 0.14, 0.29, 'innings_pill_active'), mkW('163-6', 0.25, 0.29, 'innings_pill_active'), mkW('(17.0)', 0.36, 0.29, 'innings_pill_active'),
        mkW('SYS', 0.62, 0.29, 'innings_pill_active'), mkW('163-7', 0.74, 0.29, 'innings_pill_active'), mkW('(17.0)', 0.86, 0.29, 'innings_pill_active'),
        mkW('Sydney', 0.18, 0.215, 'result_gold'), mkW('Thunder', 0.32, 0.215, 'result_gold'), mkW('won', 0.44, 0.215, 'result_gold'), mkW('by', 0.51, 0.215, 'result_gold'), mkW('5', 0.56, 0.215, 'result_gold'), mkW('runs', 0.63, 0.215, 'result_gold'), mkW('(DLS', 0.73, 0.215, 'result_gold'), mkW('METHOD)', 0.84, 0.215, 'result_gold'),
        mkW('Batter', 0.09, 0.36), mkW('R', bc.r, 0.36), mkW('B', bc.b, 0.36), mkW('4s', bc.fours, 0.36), mkW('6s', bc.sixes, 0.36), mkW('SR', bc.sr, 0.36),
        mkW('Svdney', 0.08, 0.42), mkW('Thunderwaon', 0.22, 0.42), mkW('5', bc.r, 0.42), mkW('1', bc.b, 0.42), mkW('5', bc.fours, 0.42), mkW('0', bc.sixes, 0.42), mkW('500.0', bc.sr, 0.42),
        mkW('Lachlan', 0.08, 0.48), mkW('Shaw', 0.20, 0.48), mkW('47', bc.r, 0.48), mkW('26', bc.b, 0.48), mkW('4', bc.fours, 0.48), mkW('2', bc.sixes, 0.48), mkW('180.77', bc.sr, 0.48),
        mkW('Not', 0.07, 0.505, 'player_link_blue'), mkW('out', 0.13, 0.505, 'player_link_blue')
    ];
    const parsedNoisy = extractStructuredScorecardFromLayout(noisyWords, crexDarkProf, store);
    const repairedGreen = validateAndRepairBowler({ name: 'Chris Green', o: 11, m: 0, r: 11, w: 1, ocrEr: 11.00 });
    check(11, 'Case 11a: "Svdney Thunderwaon" blocked from batters; Lachlan Shaw Not out preserved', [{ name: 'Lachlan Shaw', r: 47, status: 'not_out' }], parsedNoisy.batters.map(b => ({ name: b.name, r: b.r, status: b.status })));
    check(11, 'Case 11b: Chris Green O=11, R=11, ER=11.00 repaired to O=1.0', 1, repairedGreen.o);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}
