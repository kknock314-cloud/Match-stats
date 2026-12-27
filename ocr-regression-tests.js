/**
 * PitchStats Pro V98 — Automated Regression Suite for Addendum v3 (F1–F7, Mode Isolation, Quality & 20x Determinism)
 *
 * Run in browser DevTools Console on the deployed PitchStats Pro app:
 *   import('./ocr-regression-tests.js').then(m => m.runV98AddendumV3Suite())
 */

import {
    extractStructuredScorecardFromLayout,
    parsePlayerNameAndFlags,
    parseExtrasRow,
    CANONICAL_LAYOUT_PRIORS,
    PAGE_TYPES
} from './ocr-layout.js';
import { computeUpwardScaleFactor } from './ocr-vision.js';
import { parseCricketOverBall } from './ocr-fow-engine.js';
import { mergeAndValidateExtractions, canonicalAliasKey } from './ocr-validator.js';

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

export function runV98AddendumV3Suite() {
    const results = [];
    const assertEq = (group, name, expected, actual) => {
        const expS = JSON.stringify(expected);
        const actS = JSON.stringify(actual);
        results.push({ group, name, pass: expS === actS, expected: expS, actual: actS });
    };

    const bc = CANONICAL_LAYOUT_PRIORS['crex-dark'].batCols;
    const wc = CANONICAL_LAYOUT_PRIORS['crex-dark'].bowlCols;
    const profInn1 = { provider: 'crex-dark', theme: 'dark', activeInnings: 1, stickyBottomY: 0.318, gestureTopY: 0.968, trophySide: 'left' };
    const profInn2 = { provider: 'crex-dark', theme: 'dark', activeInnings: 2, stickyBottomY: 0.318, gestureTopY: 0.968, trophySide: 'left' };
    const profSummary = {
        provider: 'crex-dark', theme: 'dark', activeInnings: null, trophySide: 'left',
        aiRecapBox: { nx0: 0.02, ny0: 0.22, nx1: 0.98, ny1: 0.30 },
        discussBubbleBox: { nx0: 0.66, ny0: 0.865, nx1: 0.99, ny1: 0.975 },
        activeTabUnderline: { ny: 0.085, nx0: 0.44, nx1: 0.61, nxc: 0.525 }
    };

    const commonHeaderWords = [
        mkW('SYT', 0.21, 0.125), mkW('SYS', 0.78, 0.125),
        mkW('163-6', 0.22, 0.15), mkW('(17.0)', 0.32, 0.15), mkW('(17.0)', 0.68, 0.15), mkW('163-7', 0.78, 0.15),
        mkW('Sydney', 0.18, 0.215, 'result_gold'), mkW('Thunder', 0.31, 0.215, 'result_gold'), mkW('won', 0.43, 0.215, 'result_gold'), mkW('by', 0.50, 0.215, 'result_gold'), mkW('5', 0.55, 0.215, 'result_gold'), mkW('runs', 0.62, 0.215, 'result_gold'), mkW('(DLS', 0.72, 0.215, 'result_gold'), mkW('METHOD)', 0.84, 0.215, 'result_gold')
    ];
    const pillsWords = [
        mkW('SYT', 0.14, 0.285, 'innings_pill_active'), mkW('163-6', 0.25, 0.285, 'innings_pill_active'), mkW('(17.0)', 0.36, 0.285, 'innings_pill_active'),
        mkW('SYS', 0.62, 0.285, 'innings_pill_active'), mkW('163-7', 0.74, 0.285, 'innings_pill_active'), mkW('(17.0)', 0.86, 0.285, 'innings_pill_active')
    ];

    // F1: Summary page (with AI Recap + Poll Results + Discuss bubble noise)
    const f1Words = [
        mkW('Summary', 0.52, 0.07), mkW('Scorecard', 0.74, 0.07),
        ...commonHeaderWords,
        mkW('AI', 0.15, 0.245), mkW('Recap', 0.22, 0.245), mkW('Watch', 0.75, 0.255), mkW('Recap', 0.85, 0.255),
        mkW('Session', 0.10, 0.34), mkW('Table', 0.22, 0.34),
        mkW('SYT', 0.12, 0.39), mkW('-', 0.17, 0.39), mkW('1st', 0.22, 0.39), mkW('Inn', 0.28, 0.39),
        mkW('Session', 0.08, 0.44), mkW('Min', 0.408, 0.44), mkW('Max', 0.563, 0.44), mkW('Open', 0.719, 0.44), mkW('Pass', 0.922, 0.44),
        mkW('6', 0.05, 0.49), mkW('Overs', 0.11, 0.49), mkW('45', 0.408, 0.49), mkW('56', 0.563, 0.49), mkW('52', 0.719, 0.49), mkW('<', 0.82, 0.49), mkW('55', 0.922, 0.49, 'pass_green'),
        mkW('10', 0.05, 0.54), mkW('Overs', 0.11, 0.54), mkW('78', 0.408, 0.54), mkW('84', 0.563, 0.54), mkW('82', 0.719, 0.54), mkW('>', 0.82, 0.54), mkW('80', 0.922, 0.54, 'pass_red'),
        mkW('17', 0.05, 0.59), mkW('Overs', 0.11, 0.59), mkW('150', 0.408, 0.59), mkW('177', 0.563, 0.59), mkW('150', 0.719, 0.59), mkW('<', 0.82, 0.59), mkW('163', 0.922, 0.59, 'pass_green'),
        mkW('SYS', 0.12, 0.65), mkW('-', 0.17, 0.65), mkW('2nd', 0.22, 0.65), mkW('Inn', 0.28, 0.65),
        mkW('Session', 0.08, 0.70), mkW('Min', 0.408, 0.70), mkW('Max', 0.563, 0.70), mkW('Open', 0.719, 0.70), mkW('Pass', 0.922, 0.70),
        mkW('6', 0.05, 0.75), mkW('Overs', 0.11, 0.75), mkW('50', 0.408, 0.75), mkW('60', 0.563, 0.75), mkW('54', 0.719, 0.75), mkW('<', 0.82, 0.75), mkW('55', 0.922, 0.75, 'pass_green'),
        mkW('10', 0.05, 0.80), mkW('Overs', 0.11, 0.80), mkW('87', 0.408, 0.80), mkW('99', 0.563, 0.80), mkW('91', 0.719, 0.80), mkW('<', 0.82, 0.80), mkW('96', 0.922, 0.80, 'pass_green'),
        mkW('15', 0.05, 0.85), mkW('Overs', 0.11, 0.85), mkW('137', 0.408, 0.85), mkW('152', 0.563, 0.85), mkW('143', 0.719, 0.85), mkW('>', 0.82, 0.85), mkW('142', 0.922, 0.85, 'pass_red'),
        mkW('Poll', 0.08, 0.91), mkW('Results', 0.18, 0.91)
    ];

    // F2: SYT Batting (2 overlapping screenshots with Sams & Bazley overlapping + Extras 6 + DNB grid)
    const f2aWords = [
        mkW('SYT', 0.15, 0.07), mkW('vs', 0.22, 0.07), mkW('SYS,', 0.30, 0.07), mkW('6th', 0.38, 0.07), mkW('T20', 0.46, 0.07),
        ...commonHeaderWords, ...pillsWords,
        mkW('Batter', 0.09, 0.37), mkW('R', bc.r, 0.37), mkW('B', bc.b, 0.37), mkW('4s', bc.fours, 0.37), mkW('6s', bc.sixes, 0.37), mkW('SR', bc.sr, 0.37),
        mkW('Sam', 0.08, 0.42), mkW('Konstas', 0.18, 0.42), mkW('32', bc.r, 0.42), mkW('24', bc.b, 0.42), mkW('4', bc.fours, 0.42), mkW('1', bc.sixes, 0.42), mkW('133.33', bc.sr, 0.42),
        mkW('b', 0.05, 0.45), mkW('Chohan', 0.12, 0.45),
        mkW('David', 0.08, 0.50), mkW('Warner(c)', 0.20, 0.50), mkW('26', bc.r, 0.50), mkW('22', bc.b, 0.50), mkW('0', bc.fours, 0.50), mkW('2', bc.sixes, 0.50), mkW('118.18', bc.sr, 0.50),
        mkW('lbw', 0.06, 0.53), mkW('b', 0.11, 0.53), mkW('H', 0.14, 0.53), mkW('Kerr', 0.19, 0.53),
        mkW('Cameron', 0.09, 0.58), mkW('Bancroft', 0.21, 0.58), mkW('6', bc.r, 0.58), mkW('6', bc.b, 0.58), mkW('1', bc.fours, 0.58), mkW('0', bc.sixes, 0.58), mkW('100.00', bc.sr, 0.58),
        mkW('c', 0.05, 0.61), mkW('J', 0.08, 0.61), mkW('Silk', 0.12, 0.61), mkW('b', 0.17, 0.61), mkW('H', 0.20, 0.61), mkW('Kerr', 0.25, 0.61),
        mkW('Sam', 0.08, 0.66), mkW('Billings(wk)', 0.21, 0.66), mkW('34', bc.r, 0.66), mkW('14', bc.b, 0.66), mkW('3', bc.fours, 0.66), mkW('2', bc.sixes, 0.66), mkW('242.86', bc.sr, 0.66),
        mkW('c', 0.05, 0.69), mkW('J', 0.08, 0.69), mkW('Silk', 0.12, 0.69), mkW('b', 0.17, 0.69), mkW('Dwarshuis', 0.26, 0.69),
        mkW('Chris', 0.08, 0.74), mkW('Green', 0.17, 0.74), mkW('24', bc.r, 0.74), mkW('14', bc.b, 0.74), mkW('1', bc.fours, 0.74), mkW('2', bc.sixes, 0.74), mkW('171.43', bc.sr, 0.74),
        mkW('c', 0.05, 0.77), mkW('Davies', 0.12, 0.77), mkW('b', 0.19, 0.77), mkW('Edwards', 0.27, 0.77),
        mkW('Daniel', 0.08, 0.82), mkW('Sams', 0.17, 0.82), mkW('21', bc.r, 0.82), mkW('10', bc.b, 0.82), mkW('1', bc.fours, 0.82), mkW('2', bc.sixes, 0.82), mkW('210.00', bc.sr, 0.82),
        mkW('c', 0.05, 0.85), mkW('Davies', 0.12, 0.85), mkW('b', 0.19, 0.85), mkW('Dwarshuis', 0.28, 0.85),
        mkW('James', 0.08, 0.90), mkW('Bazley', 0.18, 0.90), mkW('12', bc.r, 0.90), mkW('11', bc.b, 0.90), mkW('1', bc.fours, 0.90), mkW('0', bc.sixes, 0.90), mkW('109.09', bc.sr, 0.90),
        mkW('Not', 0.07, 0.93), mkW('out', 0.13, 0.93)
    ];
    const f2bWords = [
        ...commonHeaderWords, ...pillsWords,
        mkW('Daniel', 0.08, 0.39), mkW('Sams', 0.17, 0.39), mkW('21', bc.r, 0.39), mkW('10', bc.b, 0.39), mkW('1', bc.fours, 0.39), mkW('2', bc.sixes, 0.39), mkW('210.00', bc.sr, 0.39),
        mkW('c', 0.05, 0.42), mkW('Davies', 0.12, 0.42), mkW('b', 0.19, 0.42), mkW('Dwarshuis', 0.28, 0.42),
        mkW('James', 0.08, 0.47), mkW('Bazley', 0.18, 0.47), mkW('12', bc.r, 0.47), mkW('11', bc.b, 0.47), mkW('1', bc.fours, 0.47), mkW('0', bc.sixes, 0.47), mkW('109.09', bc.sr, 0.47),
        mkW('Not', 0.07, 0.50), mkW('out', 0.13, 0.50),
        mkW('Matthew', 0.09, 0.55), mkW('Gilkes', 0.19, 0.55), mkW('2', bc.r, 0.55), mkW('2', bc.b, 0.55), mkW('0', bc.fours, 0.55), mkW('0', bc.sixes, 0.55), mkW('100.00', bc.sr, 0.55),
        mkW('Not', 0.07, 0.58), mkW('out', 0.13, 0.58),
        mkW('Extras:', 0.09, 0.63), mkW('6', 0.18, 0.63), mkW('5w,', 0.24, 0.63), mkW('1nb', 0.30, 0.63),
        mkW('DID', 0.07, 0.70), mkW('NOT', 0.13, 0.70), mkW('BAT', 0.19, 0.70),
        mkW('Tom', 0.22, 0.76), mkW('Andrews', 0.32, 0.76), mkW('Trent', 0.70, 0.76), mkW('Boult', 0.80, 0.76),
        mkW('SR:', 0.22, 0.79), mkW('150.77', 0.30, 0.79), mkW('SR:', 0.70, 0.79), mkW('112.50', 0.78, 0.79)
    ];

    // F3: SYT Bowling (Sixers bowlers)
    const f3Words = [
        ...commonHeaderWords, ...pillsWords,
        mkW('BOWLING', 0.10, 0.48),
        mkW('Bowler', 0.09, 0.53), mkW('O', wc.o, 0.53), mkW('M', wc.m, 0.53), mkW('R', wc.r, 0.53), mkW('W', wc.w, 0.53), mkW('Eco', wc.er, 0.53),
        mkW('Ben', 0.08, 0.58), mkW('Dwarshuis', 0.19, 0.58), mkW('4.0', wc.o, 0.58), mkW('0', wc.m, 0.58), mkW('44', wc.r, 0.58), mkW('2', wc.w, 0.58), mkW('11.00', wc.er, 0.58),
        mkW('Sean', 0.08, 0.63), mkW('Anthony', 0.17, 0.63), mkW('Abbott', 0.28, 0.63), mkW('3.0', wc.o, 0.63), mkW('0', wc.m, 0.63), mkW('35', wc.r, 0.63), mkW('0', wc.w, 0.63), mkW('11.67', wc.er, 0.63),
        mkW('Jack', 0.08, 0.68), mkW('Edwards(c)', 0.21, 0.68), mkW('4.0', wc.o, 0.68), mkW('0', wc.m, 0.68), mkW('32', wc.r, 0.68), mkW('1', wc.w, 0.68), mkW('8.00', wc.er, 0.68),
        mkW('Hayden', 0.09, 0.73), mkW('Kerr', 0.19, 0.73), mkW('2.0', wc.o, 0.73), mkW('0', wc.m, 0.73), mkW('21', wc.r, 0.73), mkW('2', wc.w, 0.73), mkW('10.50', wc.er, 0.73),
        mkW('Joel', 0.08, 0.78), mkW('Davies', 0.18, 0.78), mkW('2.0', wc.o, 0.78), mkW('0', wc.m, 0.78), mkW('20', wc.r, 0.78), mkW('0', wc.w, 0.78), mkW('10.00', wc.er, 0.78),
        mkW('Jafer', 0.08, 0.83), mkW('Chohan', 0.18, 0.83), mkW('2.0', wc.o, 0.83), mkW('0', wc.m, 0.83), mkW('11', wc.r, 0.83), mkW('1', wc.w, 0.83), mkW('5.50', wc.er, 0.83)
    ];

    // F4: SYT FOW (with .6 balls: 8.6, 11.6, 15.6!)
    const f4Words = [
        ...commonHeaderWords, ...pillsWords,
        mkW('FALL', 0.08, 0.40), mkW('OF', 0.15, 0.40), mkW('WICKETS', 0.25, 0.40),
        mkW('Batter', 0.08, 0.45), mkW('Score', 0.751, 0.45), mkW('Over', 0.926, 0.45),
        mkW('Sam', 0.08, 0.50), mkW('Konstas', 0.18, 0.50), mkW('1-60', 0.751, 0.50), mkW('7.1', 0.926, 0.50),
        mkW('Cameron', 0.09, 0.55), mkW('Bancroft', 0.21, 0.55), mkW('2-67', 0.751, 0.55), mkW('8.3', 0.926, 0.55),
        mkW('David', 0.08, 0.60), mkW('Warner', 0.18, 0.60), mkW('3-72', 0.751, 0.60), mkW('8.6', 0.926, 0.60),
        mkW('Sam', 0.08, 0.65), mkW('Billings', 0.18, 0.65), mkW('4-111', 0.751, 0.65), mkW('11.6', 0.926, 0.65),
        mkW('Chris', 0.08, 0.70), mkW('Green', 0.17, 0.70), mkW('5-148', 0.751, 0.70), mkW('14.4', 0.926, 0.70),
        mkW('Daniel', 0.08, 0.75), mkW('Sams', 0.17, 0.75), mkW('6-157', 0.751, 0.75), mkW('15.6', 0.926, 0.75),
        mkW('PARTNERSHIPS', 0.14, 0.84)
    ];

    // F7: SYS FOW (all 7 rows including 5-132 & 6-132 same score!)
    const f7Words = [
        ...commonHeaderWords, ...pillsWords,
        mkW('FALL', 0.08, 0.40), mkW('OF', 0.15, 0.40), mkW('WICKETS', 0.25, 0.40),
        mkW('Batter', 0.08, 0.45), mkW('Score', 0.751, 0.45), mkW('Over', 0.926, 0.45),
        mkW('Oliver', 0.08, 0.50), mkW('Davies', 0.18, 0.50), mkW('1-8', 0.751, 0.50), mkW('0.4', 0.926, 0.50),
        mkW('Tim', 0.08, 0.55), mkW('Seifert', 0.17, 0.55), mkW('2-61', 0.751, 0.55), mkW('6.4', 0.926, 0.55),
        mkW('Josh', 0.08, 0.60), mkW('Philippe', 0.18, 0.60), mkW('3-93', 0.751, 0.60), mkW('9.3', 0.926, 0.60),
        mkW('Jordan', 0.08, 0.65), mkW('Silk', 0.17, 0.65), mkW('4-105', 0.751, 0.65), mkW('11.2', 0.926, 0.65),
        mkW('Jack', 0.08, 0.70), mkW('Edwards', 0.18, 0.70), mkW('5-132', 0.751, 0.70), mkW('14.1', 0.926, 0.70),
        mkW('Joel', 0.08, 0.75), mkW('Davies', 0.18, 0.75), mkW('6-132', 0.751, 0.75), mkW('14.2', 0.926, 0.75),
        mkW('Ben', 0.08, 0.80), mkW('Dwarshuis', 0.19, 0.80), mkW('7-138', 0.751, 0.80), mkW('14.5', 0.926, 0.80),
        mkW('PARTNERSHIPS', 0.14, 0.89)
    ];

    // Run F1 + F2 + F3 + F4 (SYT 1st Inn full match)
    const eF1 = extractStructuredScorecardFromLayout(f1Words, profSummary, { scanMode: 'auto' });
    const eF2a = extractStructuredScorecardFromLayout(f2aWords, profInn1, { scanMode: 'auto', targetInnings: 1 });
    const eF2b = extractStructuredScorecardFromLayout(f2bWords, profInn1, { scanMode: 'auto', targetInnings: 1 });
    const eF3 = extractStructuredScorecardFromLayout(f3Words, profInn1, { scanMode: 'auto', targetInnings: 1 });
    const eF4 = extractStructuredScorecardFromLayout(f4Words, profInn1, { scanMode: 'auto', targetInnings: 1 });
    const mSyt = mergeAndValidateExtractions([eF1, eF2a, eF2b, eF3, eF4], new Set(), new Set(), { scanMode: 'auto', targetInnings: 1 });

    const sytInn = mSyt.structuredMatchOutput.innings.find(i => i.inningsNumber === 1);
    assertEq('F2', 'SYT 8 batters deduped (Sams & Bazley once), 157 + 6 extras = 163',
        { count: 8, runsSum: 157, extras: 6, total: 163 },
        { count: mSyt.allBatters.length, runsSum: mSyt.allBatters.reduce((s, b) => s + b.r, 0), extras: mSyt.extras?.total, total: mSyt.allBatters.reduce((s, b) => s + b.r, 0) + (mSyt.extras?.total || 0) }
    );
    assertEq('F2', 'Warner(c) & Billings(wk) captain/keeper flags + H Kerr -> Hayden Kerr link',
        { warnerC: true, billingsWk: true, warnerBowler: 'Hayden Kerr' },
        { warnerC: mSyt.allBatters[1]?.isCaptain, billingsWk: mSyt.allBatters[3]?.isKeeper, warnerBowler: mSyt.allBatters[1]?.dismissedBy }
    );
    assertEq('F3', 'Sixers 6 bowlers + Sean Anthony Abbott == S A Abbott alias',
        { count: 6, aliasMatch: true },
        { count: mSyt.allBowlers.length, aliasMatch: canonicalAliasKey('Sean Anthony Abbott') === canonicalAliasKey('S A Abbott') }
    );
    assertEq('F4', 'SYT FOW 6 rows (.6 balls 8.6->9, 11.6->12, 15.6->16) + phases 55/0, 25/3, 11-17=83/3 (split 2+1)',
        [{ phase: '1-6', runs: 55, w: 0 }, { phase: '7-10', runs: 25, w: 3 }, { phase: '11-17', runs: 83, w: 3, split: false, wSplit: { '11-15': 2, '16-17': 1 } }],
        sytInn.sessions.map(s => ({ phase: s.phase, runs: s.runs, w: s.wickets, ...(s.split_available === false ? { split: false, wSplit: s.wicketsSplit } : {}) }))
    );

    // Run F1 + F7 (SYS 2nd Inn all 7 FOW rows including 5-132 & 6-132!)
    const eF7 = extractStructuredScorecardFromLayout(f7Words, profInn2, { scanMode: 'auto', targetInnings: 2 });
    const mSys = mergeAndValidateExtractions([eF1, eF7], new Set(), new Set(), { scanMode: 'auto', targetInnings: 2 });
    const sysInn = mSys.structuredMatchOutput.innings.find(i => i.inningsNumber === 2);
    assertEq('F7', 'SYS FOW all 7 rows survive (5-132 & 6-132 distinct!) + phases 55/1, 41/2, 46/4, 16-17=21/0',
        { fowCount: 7, phases: [['1-6', 55, 1], ['7-10', 41, 2], ['11-15', 46, 4], ['16-17', 21, 0]] },
        { fowCount: sysInn.fallOfWickets.length, phases: sysInn.sessions.map(s => [s.phase, s.runs, s.wickets]) }
    );

    // Mode Isolation Tests (Section 4)
    const isoBowlOnF2 = mergeAndValidateExtractions([extractStructuredScorecardFromLayout(f2aWords, profInn1, { scanMode: 'bowl' })], new Set(), new Set(), { scanMode: 'bowl' });
    const isoSessOnF4 = mergeAndValidateExtractions([extractStructuredScorecardFromLayout(f4Words, profInn1, { scanMode: 'session' })], new Set(), new Set(), { scanMode: 'session' });
    const isoFowOnF1 = mergeAndValidateExtractions([extractStructuredScorecardFromLayout(f1Words, profSummary, { scanMode: 'fow' })], new Set(), new Set(), { scanMode: 'fow' });
    const isoBatOnMixed = mergeAndValidateExtractions([
        extractStructuredScorecardFromLayout([...f2aWords, ...f3Words.slice(8), ...f4Words.slice(8)], profInn1, { scanMode: 'bat', targetInnings: 1 })
    ], new Set(), new Set(), { scanMode: 'bat', targetInnings: 1 });

    assertEq('Isolation', 'Bowl Only on F2 -> sectionNotFound, 0 batters, 0 bowlers', { notFound: true, bats: 0, bowls: 0 }, { notFound: isoBowlOnF2.sectionNotFound, bats: isoBowlOnF2.allBatters.length, bowls: isoBowlOnF2.allBowlers.length });
    assertEq('Isolation', 'Session Only on F4 -> sectionNotFound, 0 FOW written', { notFound: true, fow: 0 }, { notFound: isoSessOnF4.sectionNotFound, fow: isoSessOnF4.fow.length });
    assertEq('Isolation', 'Wicket (FOW) Only on F1 -> sectionNotFound, 0 sessions written', { notFound: true, sess: 0 }, { notFound: isoFowOnF1.sectionNotFound, sess: isoFowOnF1.sessionsByInnings[1].rawSessionRows.length });
    assertEq('Isolation', 'Bat Only on mixed screen -> ONLY batters extracted; bowlers=0, fow=0, allowHeaderWrite=false',
        { bats: 7, bowls: 0, fow: 0, hdrWrite: false },
        { bats: isoBatOnMixed.allBatters.length, bowls: isoBatOnMixed.allBowlers.length, fow: isoBatOnMixed.fow.length, hdrWrite: isoBatOnMixed.allowHeaderWrite }
    );

    // Extras & Quality Scale Tests (Section 2 & 4)
    assertEq('Extras', 'Extras: 0 Catch Drops (2) -> total=0, ignores Catch Drops', { total: 0, partsValid: true }, { total: parseExtrasRow('Extras: 0   Catch Drops (2)')?.total, partsValid: parseExtrasRow('Extras: 0   Catch Drops (2)')?.partsValid });
    assertEq('Quality', '1080px never downscaled (>=1.0x); 540px upscaled 2x-3x',
        { scale1080Ok: true, scale540Ok: true },
        { scale1080Ok: computeUpwardScaleFactor(1080) >= 1.0, scale540Ok: computeUpwardScaleFactor(540) >= 2.0 && computeUpwardScaleFactor(540) <= 3.0 }
    );

    // 20x Determinism Test
    const refJson = JSON.stringify(mSys.structuredMatchOutput);
    let matches20 = 0;
    for (let i = 0; i < 20; i++) {
        const a = extractStructuredScorecardFromLayout(f1Words, profSummary, { scanMode: 'auto' });
        const b = extractStructuredScorecardFromLayout(f7Words, profInn2, { scanMode: 'auto', targetInnings: 2 });
        const m = mergeAndValidateExtractions([a, b], new Set(), new Set(), { scanMode: 'auto', targetInnings: 2 });
        if (JSON.stringify(m.structuredMatchOutput) === refJson) matches20++;
    }
    assertEq('Determinism', '20x repeated scans produce 20/20 identical JSON', 20, matches20);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}


import { calculateInningsSessionPhases, fillMissingFinalSessionFromTotal } from './ocr-session-engine.js';
import { isValidNumericPlayerId, canonicalAliasKey as regAliasKey } from './player-registry.js';

export function runV99VerificationSuite() {
    const results = [];
    const chk = (name, exp, act) => {
        const e = JSON.stringify(exp), a = JSON.stringify(act);
        results.push({ name, pass: e === a, expected: e, actual: a });
    };

    // 1. BRH 2nd innings 142-6 (20.0): CREX Summary only has 6, 10, 15 overs (36, 71, 103) — NO 20 Overs row!
    // Even if overs wasn't parsed (overs: null), totalRuns=142 MUST auto-derive 16-20 = 142 - 103 = 39!
    const brhNoOvers = calculateInningsSessionPhases(
        [{ over: 6, pass: 36 }, { over: 10, pass: 71 }, { over: 15, pass: 103 }],
        { totalRuns: 142, wickets: 6, overs: null },
        null, 2
    );
    chk('BRH 2nd Inn missing 20o row auto-derived (overs=null): 36,35,32,39', { ov6: 36, ov10: 35, ov15: 32, ov20: 39 }, brhNoOvers.pitchStatsPhaseRuns);

    // 2. Direct fillMissingFinalSessionFromTotal helper on match doc
    const docInn2 = { runs: 142, wkts: 6, overs: 20, ov6: 36, ov10: 35, ov15: 32, ov20: null, ov6Wkt: 2, ov10Wkt: 0, ov15Wkt: 2, ov20Wkt: null };
    fillMissingFinalSessionFromTotal(docInn2);
    chk('fillMissingFinalSessionFromTotal fills ov20=39 & ov20Wkt=2', { ov20: 39, ov20Wkt: 2 }, { ov20: docInn2.ov20, ov20Wkt: docInn2.ov20Wkt });

    // 3. Cricbuzz Extras line "Extras   8   b 0, lb 3, w 5, nb 0, p 0"
    const ext = parseExtrasRow('Extras   8   b 0, lb 3, w 5, nb 0, p 0');
    chk('Cricbuzz Extras 8 parsed + detail "lb 3, w 5"', { total: 8, lb: 3, w: 5, detail: 'lb 3, w 5', valid: true }, { total: ext?.total, lb: ext?.lb, w: ext?.w, detail: ext?.detail, valid: ext?.partsValid });

    // 4. Permanent Numerical Player ID validation & alias resolution
    chk('Player ID strictly numerical (1001 valid, "P1001" invalid)', [true, false, false], [isValidNumericPlayerId(1001), isValidNumericPlayerId('P1001'), isValidNumericPlayerId('abc')]);
    chk('Permanent profile alias resolution (Sean Anthony Abbott == S A Abbott == Sean Abbott)', true, regAliasKey('Sean Anthony Abbott') === regAliasKey('S A Abbott') && regAliasKey('S A Abbott') === regAliasKey('Sean Abbott'));

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}


import {
    normalizeRoleAndBowlType,
    normalizePlayerProfile,
    mergeDuplicatePlayerDocs,
    getPlayerBadgeHtml,
    PLAYER_ROLES
} from './player-registry.js';

export function runV100PlayerRoleSuite() {
    const results = [];
    const chk = (name, exp, act) => {
        const e = JSON.stringify(exp), a = JSON.stringify(act);
        results.push({ name, pass: e === a, expected: e, actual: a });
    };

    // 1. Legacy lowercase 'batter' with V99 fake 'pace' -> Batsman + bowlType:'none' (NO Faster badge!)
    const batNorm = normalizePlayerProfile({ playerId: 1002, name: 'Ibrahim Zadran', role: 'batter', bowlType: 'pace', aliases: ['Ibrahim Zadran'] });
    chk('Legacy batter cleaned -> Batsman, bowlType=none, self-alias stripped, NO Faster badge',
        { role: 'Batsman', bowlType: 'none', aliases: [], hasFaster: false },
        { role: batNorm.role, bowlType: batNorm.bowlType, aliases: batNorm.aliases, hasFaster: getPlayerBadgeHtml(batNorm).includes('Faster') }
    );

    // 2. Legacy 'fast_ar' -> All-Rounder + pace (shows All-Rounder + Faster)
    const arNorm = normalizePlayerProfile({ playerId: 1004, name: 'Azmatullah Omarzai', role: 'fast_ar', bowlType: 'pace' });
    chk('Legacy fast_ar -> All-Rounder + pace + All-Rounder & Faster badges',
        { role: 'All-Rounder', bowlType: 'pace', hasAR: true, hasFaster: true },
        { role: arNorm.role, bowlType: arNorm.bowlType, hasAR: getPlayerBadgeHtml(arNorm).includes('All-Rounder'), hasFaster: getPlayerBadgeHtml(arNorm).includes('Faster') }
    );

    // 3. Duplicate ID 1001 Rahmanullah Gurbaz (Wicket-Keeper + Afganistan doc vs legacy batter doc) -> merged cleanly into ONE WK-Batter with bowlType=none!
    const d1 = { ...normalizePlayerProfile({ playerId: 1001, name: 'Rahmanullah Gurbaz', role: 'Wicket-Keeper', batStyle: 'RHB', country: 'Afghanistan', bowlType: 'pace' }), _isCanonicalDocId: true, _rawRole: 'Wicket-Keeper' };
    const d2 = { ...normalizePlayerProfile({ playerId: 1001, name: 'Rahmanullah Gurbaz', role: 'batter', aliases: ['Rahmanullah Gurbaz'], bowlType: 'pace' }), _isCanonicalDocId: false, _rawRole: 'batter' };
    const merged = mergeDuplicatePlayerDocs(d2, d1);
    chk('Duplicate ID 1001 merged -> Wicketkeeper Batter, RHB, Afghanistan, bowlType=none, NO Faster badge',
        { role: 'Wicketkeeper Batter', batStyle: 'RHB', country: 'Afghanistan', bowlType: 'none', aliases: [], hasFaster: false, hasWk: true },
        { role: merged.role, batStyle: merged.batStyle, country: merged.country, bowlType: merged.bowlType, aliases: merged.aliases, hasFaster: getPlayerBadgeHtml(merged).includes('Faster'), hasWk: getPlayerBadgeHtml(merged).includes('WK-Batter') }
    );

    // 4. Spin Bowler -> Bowler + Spinner badge
    const spNorm = normalizePlayerProfile({ playerId: 1010, name: 'Jafer Chohan', role: 'Spin Bowler', bowlType: 'spin', bowlStyle: 'Right-Arm Legbreak' });
    chk('Spin Bowler -> Bowler + spin + Spinner badge',
        { role: 'Bowler', bowlType: 'spin', hasBowl: true, hasSpin: true },
        { role: spNorm.role, bowlType: spNorm.bowlType, hasBowl: getPlayerBadgeHtml(spNorm).includes('Bowler'), hasSpin: getPlayerBadgeHtml(spNorm).includes('Spinner') }
    );

    // 5. All normalized roles strictly belong to PLAYER_ROLES (never blank dropdown!)
    const allInRoles = [batNorm, arNorm, merged, spNorm].every(p => PLAYER_ROLES.includes(p.role));
    chk('All normalized roles strictly valid in dropdown (zero blank selects)', true, allInRoles);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}


import {
    PACE_BOWLING_STYLES,
    SPIN_BOWLING_STYLES,
    getBowlingStylesForType,
    getProfileCompletionStatus,
    sortPlayersIncompleteFirst
} from './player-registry.js';

export function runV101SmartProfileSuite() {
    const results = [];
    const chk = (name, exp, act) => {
        const e = JSON.stringify(exp), a = JSON.stringify(act);
        results.push({ name, pass: e === a, expected: e, actual: a });
    };

    // 1. Faster (pace) shows ONLY pace styles — zero spin options!
    const paceList = getBowlingStylesForType('pace');
    const spinList = getBowlingStylesForType('spin');
    chk('Pace dropdown contains zero spin styles', true, paceList.length === PACE_BOWLING_STYLES.length && paceList.every(s => !/(offbreak|legbreak|orthodox|wrist|slow)/i.test(s)));
    chk('Spin dropdown contains zero pace styles', true, spinList.length === SPIN_BOWLING_STYLES.length && spinList.every(s => !/(fast|medium)/i.test(s)));
    chk('None bowlType returns empty style list', [], getBowlingStylesForType('none'));

    // 2. Profile completion detection matching real user profiles
    const gurbaz = { playerId: 1001, name: 'Rahmanullah Gurbaz', role: 'Wicketkeeper Batter', bowlType: 'none', batStyle: 'RHB', country: 'Afghanistan' };
    const sagar = { playerId: 1003, name: 'Sagar Kalyan', role: 'Batsman', bowlType: 'none', batStyle: '', country: '', team: '' };
    const omarzai = { playerId: 1004, name: 'Azmatullah Omarzai', role: 'All-Rounder', bowlType: 'pace', batStyle: 'RHB', country: 'Afghanistan', bowlStyle: '' };
    const kerr = { playerId: 1030, name: 'Hayden Kerr', role: 'All-Rounder', bowlType: 'pace', batStyle: 'RHB', country: 'Australia', bowlStyle: 'Left-Arm Fast-Medium' };

    chk('Gurbaz & Hayden Kerr marked complete', [true, true], [getProfileCompletionStatus(gurbaz).isComplete, getProfileCompletionStatus(kerr).isComplete]);
    chk('Sagar Kalyan missing Bat Hand + Country/Team', ['Bat Hand', 'Country/Team'], getProfileCompletionStatus(sagar).missing);
    chk('Azmatullah Omarzai missing Bowl Style', ['Bowl Style'], getProfileCompletionStatus(omarzai).missing);

    // 3. Incomplete-first sorting brings Sagar (2 missing) -> Omarzai (1 missing) -> Gurbaz (0) -> Kerr (0)
    const orderedIds = sortPlayersIncompleteFirst([gurbaz, kerr, omarzai, sagar]).map(p => p.playerId);
    chk('sortPlayersIncompleteFirst orders most incomplete on top', [1003, 1004, 1001, 1030], orderedIds);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}


export function runV102CleanCompleteSuite() {
    const results = [];
    const chk = (name, exp, act) => {
        const e = JSON.stringify(exp), a = JSON.stringify(act);
        results.push({ name, pass: e === a, expected: e, actual: a });
    };

    // 1. Matiullah Khan (from user screenshot): Bowler + RHB + Lower Order + Faster + Right-Arm Medium, NO Country/Team/Phase/Bio -> COMPLETE!
    const matiullah = {
        playerId: 1010, name: 'Matiullah Khan', role: 'Bowler', bowlType: 'pace',
        batStyle: 'RHB', batPos: 'Lower Order', bowlStyle: 'Right-Arm Medium',
        bowlPhase: '', team: '', country: '', bio: ''
    };
    chk('Bowler with Role+BatHand+BatOrder+BowlType+BowlStyle (no Team/Country/Phase) -> Complete',
        { isComplete: true, missing: [] },
        { isComplete: getProfileCompletionStatus(matiullah).isComplete, missing: getProfileCompletionStatus(matiullah).missing }
    );

    // 2. Pure Batsman / WK-Batter with BatHand + BatOrder (no Team/Country) -> COMPLETE!
    const klaasen = {
        playerId: 1005, name: 'Heinrich Klaasen', role: 'Wicketkeeper Batter', bowlType: 'none',
        batStyle: 'RHB', batPos: 'Middle Order', team: '', country: ''
    };
    chk('WK-Batter with BatHand+BatOrder (no Team/Country) -> Complete',
        { isComplete: true, missing: [] },
        { isComplete: getProfileCompletionStatus(klaasen).isComplete, missing: getProfileCompletionStatus(klaasen).missing }
    );

    // 3. Player missing Bat Order only -> Incomplete (Needs: Bat Order, NOT Country/Team!)
    const gurbazNoOrder = {
        playerId: 1001, name: 'Rahmanullah Gurbaz', role: 'Wicketkeeper Batter', bowlType: 'none',
        batStyle: 'RHB', batPos: '', team: '', country: ''
    };
    chk('Missing Bat Order -> Needs only ["Bat Order"]', ['Bat Order'], getProfileCompletionStatus(gurbazNoOrder).missing);

    // 4. All-Rounder missing Bat Order + Bowl Style -> Needs ["Bat Order", "Bowl Style"] (no Country/Team!)
    const omarzai = {
        playerId: 1004, name: 'Azmatullah Omarzai', role: 'All-Rounder', bowlType: 'pace',
        batStyle: 'RHB', batPos: '', bowlStyle: '', team: '', country: ''
    };
    chk('All-Rounder missing Bat Order & Bowl Style -> Needs ["Bat Order", "Bowl Style"]',
        ['Bat Order', 'Bowl Style'],
        getProfileCompletionStatus(omarzai).missing
    );

    // 5. Incomplete-first sorting places most missing at top and Complete at bottom
    const sortedIds = sortPlayersIncompleteFirst([matiullah, klaasen, gurbazNoOrder, omarzai]).map(p => p.playerId);
    chk('Incomplete-first sort: Omarzai(2) -> Gurbaz(1) -> Klaasen(0) -> Matiullah(0)', [1004, 1001, 1005, 1010], sortedIds);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}


export function runV103OptionalBatOrderSuite() {
    const results = [];
    const chk = (name, exp, act) => {
        const e = JSON.stringify(exp), a = JSON.stringify(act);
        results.push({ name, pass: e === a, expected: e, actual: a });
    };

    // 1. Akeal Hosein (from user screenshot): Bowler + Spinner + LHB + Left-Arm Orthodox, NO Bat Order -> COMPLETE!
    const akeal = {
        playerId: 1008, name: 'Akeal Hosein', role: 'Bowler', bowlType: 'spin',
        batStyle: 'LHB', batPos: '', bowlStyle: 'Left-Arm Orthodox', country: 'West Indies'
    };
    chk('Bowler without Bat Order -> Complete',
        { isComplete: true, missing: [] },
        { isComplete: getProfileCompletionStatus(akeal).isComplete, missing: getProfileCompletionStatus(akeal).missing }
    );

    // 2. Hayden Kerr / Karim Janat: All-Rounder + Faster + RHB + Bowl Style, NO Bat Order -> COMPLETE!
    const kerr = {
        playerId: 1030, name: 'Hayden Kerr', role: 'All-Rounder', bowlType: 'pace',
        batStyle: 'RHB', batPos: '', bowlStyle: 'Left-Arm Fast-Medium', country: 'Australia'
    };
    chk('All-Rounder without Bat Order -> Complete',
        { isComplete: true, missing: [] },
        { isComplete: getProfileCompletionStatus(kerr).isComplete, missing: getProfileCompletionStatus(kerr).missing }
    );

    // 3. Pure Batsman / WK-Batter with only Bat Hand (no Bat Order, no Team/Country) -> COMPLETE!
    const gurbaz = {
        playerId: 1001, name: 'Rahmanullah Gurbaz', role: 'Wicketkeeper Batter', bowlType: 'none',
        batStyle: 'RHB', batPos: '', team: '', country: ''
    };
    chk('Pure WK-Batter with Bat Hand only -> Complete',
        { isComplete: true, missing: [] },
        { isComplete: getProfileCompletionStatus(gurbaz).isComplete, missing: getProfileCompletionStatus(gurbaz).missing }
    );

    // 4. Bowler missing Bowl Style -> Incomplete (Needs only ["Bowl Style"])
    const missingBowl = {
        playerId: 1042, name: 'David Payne', role: 'Bowler', bowlType: 'pace',
        batStyle: 'RHB', batPos: '', bowlStyle: ''
    };
    chk('Bowler missing Bowl Style -> Needs ["Bowl Style"]', ['Bowl Style'], getProfileCompletionStatus(missingBowl).missing);

    // 5. Batsman missing Bat Hand -> Incomplete (Needs only ["Bat Hand"])
    const missingBat = {
        playerId: 1011, name: 'Wahidullah Zadran', role: 'Batsman', bowlType: 'none',
        batStyle: '', batPos: ''
    };
    chk('Batsman missing Bat Hand -> Needs ["Bat Hand"]', ['Bat Hand'], getProfileCompletionStatus(missingBat).missing);

    const passed = results.filter(r => r.pass).length;
    console.table(results);
    return { passed, total: results.length, results };
}
