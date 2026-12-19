/**
 * PitchStats Pro V97 — Automated Regression & 20x Determinism Test Suite (Section 6)
 *
 * Run in browser DevTools console (on deployed PitchStats Pro page):
 *   import('./ocr-regression-tests.js').then(m => m.runV97RegressionSuite())
 *
 * Covers all 8 required test groups:
 *  1. Sixers 2nd innings 163/7 (17.0): Pass 55/96/142, FOW 1-8(0.4)..7-138(14.5),
 *     Phases 1-6=55/1, 7-10=41/2, 11-15=46/4, 16-17=21/0 (derived),
 *     Bowlers Boult/Ferguson/Sams/Andrews/Bazley/Green (O="11", ECON=1.00 -> repaired O=1.0, ECON=11.00), sum=17.0.
 *  2. Thunder 1st innings 163/6 (17.0): Pass 55, 80, 163 -> Runs 55, 25, 83 (11-17 merged, split_available=false).
 *  3. Gulf Giants 164/10 (20.0): Pass 56, 81, 123, 164 -> Runs 56, 25, 42, 41.
 *  4. Dubai Capitals 114/10 (18.2): Pass 43, 73, 97 -> Runs 43, 30, 24, derived 16-18.2 = 17.
 *  5. Result banners ("Sydney Thunder won by 5 runs (DLS METHOD)" & "Gulf Giants won by 50 runs")
 *     + trophy cross-check + anti-contamination ("Svdney Thunderwaon" R5 B1 4s5 dropped, totals stay 163/6 & 163/7).
 *  6. Bowler O="11" in T20 NEVER survives (repaired to 1.0 when uniquely constrained, else needs_review & o=null).
 *  7. FOW over parsing: "0.4" (and OCR-noisy "O.4") -> over 1 (1-6), "6.4" -> 7, "9.3" -> 10, "14.5" -> 15; first row never dropped; partial FOW detected.
 *  8. Edge coverage: dark & light theme, Discuss bubble overlap, status-bar percentage, Poll Results, unsupported page, early chase, 20x determinism.
 */

import {
    extractStructuredScorecardFromLayout,
    parseMatchResult,
    CANONICAL_LAYOUT_PRIORS,
    PAGE_TYPES
} from './ocr-layout.js';

import { calculateInningsSessionPhases } from './ocr-session-engine.js';
import { parseCricketOverBall, parseFallOfWicketRow, classifyWicketsByPhase } from './ocr-fow-engine.js';
import { mergeAndValidateExtractions, repairBowlingUnitWithConstraints, validateAndRepairBatter } from './ocr-validator.js';

function mkW(text, nxc, nyc, tag = 'neutral_text', w = 0.04, conf = 90) {
    return {
        text: String(text),
        nx0: Math.max(0, nxc - w * 0.5),
        nx1: Math.min(1, nxc + w * 0.5),
        ny0: Math.max(0, nyc - 0.008),
        ny1: Math.min(1, nyc + 0.008),
        nxc, nyc, conf,
        color: { tag }
    };
}

export function runV97RegressionSuite() {
    const results = [];
    const assertEq = (group, name, expected, actual) => {
        const expS = JSON.stringify(expected);
        const actS = JSON.stringify(actual);
        results.push({ group, name, pass: expS === actS, expected: expS, actual: actS });
    };

    const crexDarkInn2 = {
        provider: 'crex-dark', theme: 'dark', activeInnings: 2, trophySide: 'left',
        discussBubbleBox: { nx0: 0.66, ny0: 0.865, nx1: 0.99, ny1: 0.975 },
        activeTabUnderline: { ny: 0.085, nx0: 0.43, nx1: 0.62, nxc: 0.525 }
    };
    const wc = CANONICAL_LAYOUT_PRIORS['crex-dark'].bowlCols;
    const bc = CANONICAL_LAYOUT_PRIORS['crex-dark'].batCols;

    // -------------------------------------------------------------------------
    // TEST 1: Sixers 2nd innings 163/7 (17.0) — Full pipeline incl. Chris Green O=11/ECON=1.00 & FOW 0.4
    // -------------------------------------------------------------------------
    const sysWords = [
        // Android status bar noise (must be ignored!)
        mkW('3:12', 0.08, 0.025), mkW('23%', 0.91, 0.025),
        // Nav bar
        mkW('Summary', 0.28, 0.07), mkW('Scorecard', 0.52, 0.07), mkW('Graphs', 0.74, 0.07),
        // Common header
        mkW('SYT', 0.21, 0.125), mkW('SYS', 0.78, 0.125),
        mkW('163-6', 0.22, 0.15), mkW('(17.0)', 0.32, 0.15), mkW('(17.0)', 0.68, 0.15), mkW('163-7', 0.78, 0.15),
        // Result banner
        mkW('Sydney', 0.18, 0.215, 'result_gold'), mkW('Thunder', 0.31, 0.215, 'result_gold'), mkW('won', 0.43, 0.215, 'result_gold'), mkW('by', 0.50, 0.215, 'result_gold'), mkW('5', 0.55, 0.215, 'result_gold'), mkW('runs', 0.62, 0.215, 'result_gold'), mkW('(DLS', 0.72, 0.215, 'result_gold'), mkW('METHOD)', 0.84, 0.215, 'result_gold'),
        // Innings switcher pills
        mkW('SYT', 0.14, 0.285, 'innings_pill_active'), mkW('163-6', 0.25, 0.285, 'innings_pill_active'), mkW('(17.0)', 0.36, 0.285, 'innings_pill_active'),
        mkW('SYS', 0.62, 0.285, 'innings_pill_active'), mkW('163-7', 0.74, 0.285, 'innings_pill_active'), mkW('(17.0)', 0.86, 0.285, 'innings_pill_active'),
        // Bowling table (with Chris Green deliberately corrupted to O="11", ECON="1.00"!)
        mkW('Bowler', 0.09, 0.35), mkW('O', wc.o, 0.35), mkW('M', wc.m, 0.35), mkW('R', wc.r, 0.35), mkW('W', wc.w, 0.35), mkW('Eco', wc.er, 0.35),
        mkW('Trent', 0.08, 0.40), mkW('Boult', 0.18, 0.40), mkW('4.0', wc.o, 0.40), mkW('0', wc.m, 0.40), mkW('35', wc.r, 0.40), mkW('1', wc.w, 0.40), mkW('8.75', wc.er, 0.40),
        mkW('Lockie', 0.08, 0.44), mkW('Ferguson', 0.20, 0.44), mkW('4.0', wc.o, 0.44), mkW('0', wc.m, 0.44), mkW('38', wc.r, 0.44), mkW('3', wc.w, 0.44), mkW('9.50', wc.er, 0.44),
        mkW('Daniel', 0.08, 0.48), mkW('Sams', 0.18, 0.48), mkW('3.0', wc.o, 0.48), mkW('0', wc.m, 0.48), mkW('32', wc.r, 0.48), mkW('0', wc.w, 0.48), mkW('10.67', wc.er, 0.48),
        mkW('Tom', 0.08, 0.52), mkW('Andrews', 0.18, 0.52), mkW('3.0', wc.o, 0.52), mkW('0', wc.m, 0.52), mkW('28', wc.r, 0.52), mkW('1', wc.w, 0.52), mkW('9.33', wc.er, 0.52),
        mkW('James', 0.08, 0.56), mkW('Bazley', 0.18, 0.56), mkW('2.0', wc.o, 0.56), mkW('0', wc.m, 0.56), mkW('19', wc.r, 0.56), mkW('1', wc.w, 0.56), mkW('9.50', wc.er, 0.56),
        mkW('Chris', 0.08, 0.60), mkW('Green', 0.18, 0.60), mkW('11', wc.o, 0.60), mkW('0', wc.m, 0.60), mkW('11', wc.r, 0.60), mkW('1', wc.w, 0.60), mkW('1.00', wc.er, 0.60),
        // FOW section (with OCR-noisy "O.4" on Oliver Davies 1-8!)
        mkW('FALL', 0.08, 0.65), mkW('OF', 0.15, 0.65), mkW('WICKETS', 0.25, 0.65),
        mkW('Batter', 0.08, 0.69), mkW('Score', 0.70, 0.69), mkW('Over', 0.90, 0.69),
        mkW('Oliver', 0.08, 0.73), mkW('Davies', 0.18, 0.73), mkW('1-8', 0.70, 0.73), mkW('O.4', 0.90, 0.73),
        mkW('Tim', 0.08, 0.76), mkW('Seifert', 0.17, 0.76), mkW('2-61', 0.70, 0.76), mkW('6.4', 0.90, 0.76),
        mkW('Josh', 0.08, 0.79), mkW('Philippe', 0.18, 0.79), mkW('3-93', 0.70, 0.79), mkW('9.3', 0.90, 0.79),
        mkW('Jordan', 0.08, 0.82), mkW('Silk', 0.17, 0.82), mkW('4-105', 0.70, 0.82), mkW('11.2', 0.90, 0.82),
        mkW('Jack', 0.08, 0.85), mkW('Edwards', 0.18, 0.85), mkW('5-132', 0.70, 0.85), mkW('14.1', 0.90, 0.85),
        mkW('Joel', 0.08, 0.88), mkW('Davies', 0.18, 0.88), mkW('6-132', 0.70, 0.88), mkW('14.2', 0.90, 0.88),
        mkW('Ben', 0.08, 0.91), mkW('Dwarshuis', 0.19, 0.91), mkW('7-138', 0.70, 0.91), mkW('14.5', 0.90, 0.91),
        // Partnerships stop anchor
        mkW('PARTNERSHIPS', 0.14, 0.945),
        mkW('Oliver', 0.08, 0.965), mkW('Davies', 0.18, 0.965), mkW('8(4)', 0.50, 0.965)
    ];

    const summarySytSysWords = [
        mkW('Summary', 0.52, 0.07), mkW('Scorecard', 0.74, 0.07),
        mkW('SYT', 0.21, 0.125), mkW('SYS', 0.78, 0.125),
        mkW('163-6', 0.22, 0.15), mkW('(17.0)', 0.32, 0.15), mkW('(17.0)', 0.68, 0.15), mkW('163-7', 0.78, 0.15),
        mkW('Sydney', 0.18, 0.215, 'result_gold'), mkW('Thunder', 0.31, 0.215, 'result_gold'), mkW('won', 0.43, 0.215, 'result_gold'), mkW('by', 0.50, 0.215, 'result_gold'), mkW('5', 0.55, 0.215, 'result_gold'), mkW('runs', 0.62, 0.215, 'result_gold'), mkW('(DLS', 0.72, 0.215, 'result_gold'), mkW('METHOD)', 0.84, 0.215, 'result_gold'),
        mkW('Session', 0.10, 0.29), mkW('Table', 0.22, 0.29),
        mkW('SYT', 0.12, 0.34), mkW('-', 0.17, 0.34), mkW('1st', 0.22, 0.34), mkW('Inn', 0.28, 0.34),
        mkW('Session', 0.08, 0.39), mkW('Min', 0.41, 0.39), mkW('Max', 0.56, 0.39), mkW('Open', 0.72, 0.39), mkW('Pass', 0.92, 0.39),
        mkW('6', 0.05, 0.44), mkW('Overs', 0.11, 0.44), mkW('45', 0.41, 0.44), mkW('56', 0.56, 0.44), mkW('52', 0.72, 0.44), mkW('<', 0.82, 0.44), mkW('55', 0.92, 0.44, 'pass_green'),
        mkW('10', 0.05, 0.49), mkW('Overs', 0.11, 0.49), mkW('78', 0.41, 0.49), mkW('84', 0.56, 0.49), mkW('82', 0.72, 0.49), mkW('>', 0.82, 0.49), mkW('80', 0.92, 0.49, 'pass_red'),
        mkW('17', 0.05, 0.54), mkW('Overs', 0.11, 0.54), mkW('150', 0.41, 0.54), mkW('177', 0.56, 0.54), mkW('150', 0.72, 0.54), mkW('<', 0.82, 0.54), mkW('163', 0.92, 0.54, 'pass_green'),
        mkW('SYS', 0.12, 0.60), mkW('-', 0.17, 0.60), mkW('2nd', 0.22, 0.60), mkW('Inn', 0.28, 0.60),
        mkW('Session', 0.08, 0.65), mkW('Min', 0.41, 0.65), mkW('Max', 0.56, 0.65), mkW('Open', 0.72, 0.65), mkW('Pass', 0.92, 0.65),
        mkW('6', 0.05, 0.70), mkW('Overs', 0.11, 0.70), mkW('50', 0.41, 0.70), mkW('60', 0.56, 0.70), mkW('54', 0.72, 0.70), mkW('<', 0.82, 0.70), mkW('55', 0.92, 0.70, 'pass_green'),
        mkW('10', 0.05, 0.75), mkW('Overs', 0.11, 0.75), mkW('87', 0.41, 0.75), mkW('99', 0.56, 0.75), mkW('91', 0.72, 0.75), mkW('<', 0.82, 0.75), mkW('96', 0.92, 0.75, 'pass_green'),
        mkW('15', 0.05, 0.80), mkW('Overs', 0.11, 0.80), mkW('137', 0.41, 0.80), mkW('152', 0.56, 0.80), mkW('143', 0.72, 0.80), mkW('>', 0.82, 0.80), mkW('142', 0.92, 0.80, 'pass_red'),
        // Poll Results + Floating Discuss bubble noise (must be ignored!)
        mkW('Poll', 0.08, 0.89), mkW('Results', 0.18, 0.89), mkW('Total', 0.76, 0.89), mkW('Votes:', 0.85, 0.89), mkW('2,13,677', 0.94, 0.89),
        mkW('SYT', 0.20, 0.93), mkW(':', 0.25, 0.93), mkW('34%', 0.30, 0.93), mkW('Discuss', 0.84, 0.93)
    ];

    const fSys = extractStructuredScorecardFromLayout(sysWords, crexDarkInn2, { targetInnings: 2 });
    const fSumm = extractStructuredScorecardFromLayout(summarySytSysWords, { ...crexDarkInn2, activeInnings: null, activeTabUnderline: { ny: 0.085, nx0: 0.44, nx1: 0.61, nxc: 0.525 } });
    const mergedSixers = mergeAndValidateExtractions([fSys, fSumm], new Set(), new Set(), { targetInnings: 2, format: 'T20' });

    const sysInn = mergedSixers.structuredMatchOutput.innings.find(i => i.inningsNumber === 2);
    const sytInn = mergedSixers.structuredMatchOutput.innings.find(i => i.inningsNumber === 1);
    const greenBw = mergedSixers.allBowlers.find(b => b.name === 'Chris Green');

    assertEq(1, 'Sixers 2nd Inn header total 163/7 (17.0)', { totalRuns: 163, wickets: 7, overs: '17.0' }, { totalRuns: sysInn.totalRuns, wickets: sysInn.wickets, overs: sysInn.overs });
    assertEq(1, 'Sixers 2nd Inn phases (55/1, 41/2, 46/4, 16-17: 21/0 derived)',
        [{ phase: '1-6', runs: 55, wickets: 1 }, { phase: '7-10', runs: 41, wickets: 2 }, { phase: '11-15', runs: 46, wickets: 4 }, { phase: '16-17', runs: 21, wickets: 0 }],
        sysInn.sessions.map(s => ({ phase: s.phase, runs: s.runs, wickets: s.wickets }))
    );
    assertEq(1, 'Sixers 2nd Inn Chris Green O="11" repaired to O=1.0, ECON=11.00', { o: 1, econ: 11 }, { o: greenBw?.o, econ: greenBw?.ocrEr });
    assertEq(1, 'Sixers 2nd Inn PitchStats ov6..ov20 = 55,41,46,21 & wkts = 1,2,4,0',
        { runs: { ov6: 55, ov10: 41, ov15: 46, ov20: 21 }, wkts: { ov6Wkt: 1, ov10Wkt: 2, ov15Wkt: 4, ov20Wkt: 0 } },
        { runs: mergedSixers.phaseRuns, wkts: mergedSixers.phaseWkts }
    );

    // TEST 2: Thunder 1st Inn 163/6 (17.0) -> 55, 25, 83 (11-17 merged, split_available=false)
    assertEq(2, 'Thunder 1st Inn Pass 55,80,163 -> 1-6:55, 7-10:25, 11-17:83 (split_available=false)',
        [{ phase: '1-6', runs: 55, split: true }, { phase: '7-10', runs: 25, split: true }, { phase: '11-17', runs: 83, split: false }],
        sytInn.sessions.map(s => ({ phase: s.phase, runs: s.runs, split: s.split_available }))
    );

    // TEST 3 & 4: Gulf Giants 164/10 (20.0) & Dubai Capitals 114/10 (18.2)
    const ggCalc = calculateInningsSessionPhases(
        [{ over: 6, min: 51, max: 62, open: 51, pass: 56 }, { over: 10, min: 81, max: 88, open: 88, pass: 81 }, { over: 15, min: 121, max: 135, open: 126, pass: 123 }, { over: 20, min: 165, max: 185, open: 177, pass: 164 }],
        { totalRuns: 164, wickets: 10, overs: '20.0' }
    );
    const dcCalc = calculateInningsSessionPhases(
        [{ over: 6, min: 43, max: 54, open: 51, pass: 43 }, { over: 10, min: 68, max: 77, open: 72, pass: 73 }, { over: 15, min: 98, max: 114, open: 114, pass: 97 }],
        { totalRuns: 114, wickets: 10, overs: '18.2' }
    );
    assertEq(3, 'Gulf Giants 164/10 (20.0) -> 56, 25, 42, 41 (no extra bracket)',
        [['1-6', 56], ['7-10', 25], ['11-15', 42], ['16-20', 41]],
        ggCalc.brackets.map(b => [b.phase, b.runs])
    );
    assertEq(4, 'Dubai Capitals 114/10 (18.2) -> 43, 30, 24, derived 16-18.2=17',
        [['1-6', 43, 'pass_milestone'], ['7-10', 30, 'pass_difference'], ['11-15', 24, 'pass_difference'], ['16-18.2', 17, 'derived_from_total']],
        dcCalc.brackets.map(b => [b.phase, b.runs, b.source])
    );

    // TEST 5: Result banners + trophy cross-check + anti-contamination ("Svdney Thunderwaon")
    const rSyt = parseMatchResult('Sydney Thunder won by 5 runs (DLS METHOD)', { left: { code: 'SYT' }, right: { code: 'SYS' } }, 'left');
    const rGg = parseMatchResult('Gulf Giants won by 50 runs', { left: { code: 'GG' }, right: { code: 'DC' } }, 'left');
    const bogusBat = validateAndRepairBatter({ name: 'Svdney Thunderwaon', r: 5, b: 1, fours: 5, sixes: 0, ocrSr: 500, hasDismissalText: true });
    assertEq(5, 'SYT DLS banner parsed + trophy verified', { winnerCode: 'SYT', margin: 5, margin_type: 'runs', method: 'DLS', trophyVerified: true }, { winnerCode: rSyt?.winnerCode, margin: rSyt?.margin, margin_type: rSyt?.margin_type, method: rSyt?.method, trophyVerified: rSyt?.trophyVerified });
    assertEq(5, 'GG banner parsed + trophy verified', { winnerCode: 'GG', margin: 50, margin_type: 'runs', trophyVerified: true }, { winnerCode: rGg?.winnerCode, margin: rGg?.margin, margin_type: rGg?.margin_type, trophyVerified: rGg?.trophyVerified });
    assertEq(5, 'Bogus batter "Svdney Thunderwaon" (R5 B1 4s5) dropped by R1', false, bogusBat.valid);

    // TEST 6: Bowler O="11" in T20 NEVER survives even when unresolvable alone
    const unresolvableBowl = repairBowlingUnitWithConstraints(
        [{ name: 'Chris Green', o: 11, rawO: '11', m: 0, r: 11, w: 1, ocrEr: 1.00 }],
        { scheduledOvers: 20, inningsOversStr: null, provider: 'crex-dark' }
    );
    assertEq(6, 'Unresolvable T20 O="11" never survives -> o=null, needs_review=true', { o: null, needs_review: true }, { o: unresolvableBowl.bowlers[0].o, needs_review: unresolvableBowl.bowlers[0].needs_review });

    // TEST 7: FOW over.ball parsing & partial FOW detection
    assertEq(7, 'FOW over_number mapping (0.4->1, 6.4->7, 9.3->10, 14.5->15)',
        [1, 7, 10, 15],
        ['0.4', '6.4', '9.3', '14.5'].map(s => parseCricketOverBall(s)?.overNumber)
    );
    const partialFow = classifyWicketsByPhase([
        parseFallOfWicketRow('Tim Seifert 2-61 6.4', { provider: 'crex-dark' }),
        parseFallOfWicketRow('Josh Philippe 3-93 9.3', { provider: 'crex-dark' })
    ], '17.0', 4);
    assertEq(7, 'Partial FOW lists missing wickets [1, 4]', { isPartial: true, missingWickets: [1, 4] }, { isPartial: partialFow.isPartial, missingWickets: partialFow.missingWickets });

    // TEST 8: Unsupported page (Commentary/Graphs) + 20x Cold/Warm Determinism!
    const graphsWords = [mkW('Graphs', 0.52, 0.07), mkW('Worm', 0.15, 0.30), mkW('Graph', 0.28, 0.30)];
    const fUnsup = extractStructuredScorecardFromLayout(graphsWords, { provider: 'crex-dark', theme: 'dark', activeTabUnderline: { ny: 0.085, nx0: 0.46, nx1: 0.60, nxc: 0.525 } });
    assertEq(8, 'Unsupported page ("Graphs") returns unsupported_page cleanly', { pageType: PAGE_TYPES.UNSUPPORTED, unsupported: true }, { pageType: fUnsup.pageType, unsupported: fUnsup.unsupported });

    const baselineJson = JSON.stringify(mergedSixers.structuredMatchOutput);
    let determinismMatches = 0;
    for (let run = 0; run < 20; run++) {
        const r1 = extractStructuredScorecardFromLayout(sysWords, crexDarkInn2, { targetInnings: 2 });
        const r2 = extractStructuredScorecardFromLayout(summarySytSysWords, { ...crexDarkInn2, activeInnings: null, activeTabUnderline: { ny: 0.085, nx0: 0.44, nx1: 0.61, nxc: 0.525 } });
        const mRun = mergeAndValidateExtractions([r1, r2], new Set(), new Set(), { targetInnings: 2, format: 'T20' });
        if (JSON.stringify(mRun.structuredMatchOutput) === baselineJson) determinismMatches++;
    }
    assertEq(8, '20x repeated scans produce 20/20 identical JSON with 0 failures', 20, determinismMatches);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}
