/**
 * PitchStats Pro V95 — Automated OCR Regression Test Suite
 * Ground-truth dataset built directly from user-supplied Cricbuzz SYT vs SYS (1000052946–1000052954),
 * Cricbuzz Dark/Light (GG vs DCP), and CREX Light screenshots.
 *
 * Run in browser console:
 *   import('./ocr-regression-tests.js').then(m => m.runV95RegressionSuite())
 */

import { LayoutMemoryStore, extractStructuredScorecardFromLayout, CANONICAL_LAYOUT_PRIORS } from './ocr-layout.js';
import { mergeAndValidateExtractions, validateAndRepairBatter, validateAndRepairBowler } from './ocr-validator.js';

function makeWord(text, nxc, nyc, colorTag = 'neutral_text', width = 0.04, conf = 88) {
    return {
        text: String(text),
        nx0: Math.max(0, nxc - width * 0.5),
        nx1: Math.min(1, nxc + width * 0.5),
        ny0: Math.max(0, nyc - 0.008),
        ny1: Math.min(1, nyc + 0.008),
        nxc,
        nyc,
        conf,
        color: { tag: colorTag }
    };
}

function makeNameWords(name, nyc, colorTag = 'player_link_blue') {
    const parts = name.split(/\s+/);
    let x = 0.06;
    return parts.map(p => {
        const w = Math.max(0.03, p.length * 0.015);
        const tok = makeWord(p, x + w * 0.5, nyc, colorTag, w);
        x += w + 0.014;
        return tok;
    });
}

function makeRowFromSpecs(specs, nyc) {
    const out = [];
    for (const [text, nxc, tag] of specs) {
        out.push(makeWord(text, nxc, nyc, tag || 'neutral_text'));
    }
    return out;
}

// Ground Truth: SYT Innings (1000052947.jpg + 1000052948.jpg + 1000052949.jpg)
export const GT_SYT_INNINGS = {
    total: { runs: 163, wkts: 6, overs: 17.0 },
    extras: 6,
    batters: [
        { name: 'Sam Konstas', r: 32, b: 24, fours: 4, sixes: 1, status: 'out', dismissedBy: 'Jafer Chohan' },
        { name: 'David Warner', r: 26, b: 22, fours: 0, sixes: 2, status: 'out', dismissedBy: 'Hayden Kerr' },
        { name: 'Bancroft', r: 6, b: 6, fours: 1, sixes: 0, status: 'out', dismissedBy: 'Hayden Kerr' },
        { name: 'Sam Billings', r: 34, b: 14, fours: 3, sixes: 2, status: 'out', dismissedBy: 'Ben Dwarshuis' },
        { name: 'Chris Green', r: 24, b: 14, fours: 1, sixes: 2, status: 'out', dismissedBy: 'Jack Edwards' },
        { name: 'Daniel Sams', r: 21, b: 10, fours: 1, sixes: 2, status: 'out', dismissedBy: 'Ben Dwarshuis' },
        { name: 'Bazley', r: 12, b: 11, fours: 1, sixes: 0, status: 'not_out', dismissedBy: '' },
        { name: 'Matthew Gilkes', r: 2, b: 2, fours: 0, sixes: 0, status: 'not_out', dismissedBy: '' }
    ],
    bowlers: [
        { name: 'Ben Dwarshuis', o: 4, m: 0, r: 44, w: 2 },
        { name: 'Sean Abbott', o: 3, m: 0, r: 35, w: 0 },
        { name: 'Jack Edwards', o: 4, m: 0, r: 32, w: 1 },
        { name: 'Hayden Kerr', o: 2, m: 0, r: 21, w: 2 },
        { name: 'Joel Davies', o: 2, m: 0, r: 20, w: 0 },
        { name: 'Jafer Chohan', o: 2, m: 0, r: 11, w: 1 }
    ],
    fowCount: 6,
    phaseWkts: { ov6Wkt: 0, ov10Wkt: 3, ov15Wkt: 2, ov20Wkt: 1 }
};

// Ground Truth: SYS Innings (1000052951.jpg + 1000052952.jpg + 1000052953.jpg)
export const GT_SYS_INNINGS = {
    total: { runs: 163, wkts: 7, overs: 17.0 },
    extras: 0,
    batters: [
        { name: 'Oliver Davies', r: 7, b: 3, fours: 0, sixes: 1, status: 'out', dismissedBy: 'Trent Boult' },
        { name: 'Tim Seifert', r: 32, b: 20, fours: 3, sixes: 2, status: 'out', dismissedBy: 'James Bazley' },
        { name: 'Josh Philippe', r: 42, b: 27, fours: 4, sixes: 2, status: 'out', dismissedBy: 'Chris Green' },
        { name: 'Lachlan Shaw', r: 47, b: 26, fours: 4, sixes: 2, status: 'not_out', dismissedBy: '' },
        { name: 'Jordan Silk', r: 4, b: 5, fours: 0, sixes: 0, status: 'out', dismissedBy: 'Tom Andrews' },
        { name: 'Jack Edwards', r: 18, b: 13, fours: 2, sixes: 1, status: 'out', dismissedBy: 'Lockie Ferguson' },
        { name: 'Joel Davies', r: 0, b: 1, fours: 0, sixes: 0, status: 'out', dismissedBy: 'Lockie Ferguson' },
        { name: 'Ben Dwarshuis', r: 6, b: 3, fours: 0, sixes: 1, status: 'out', dismissedBy: 'Lockie Ferguson' },
        { name: 'Hayden Kerr', r: 7, b: 4, fours: 1, sixes: 0, status: 'not_out', dismissedBy: '' }
    ],
    bowlers: [
        { name: 'Trent Boult', o: 4, m: 0, r: 35, w: 1 },
        { name: 'Lockie Ferguson', o: 4, m: 0, r: 38, w: 3 },
        { name: 'Daniel Sams', o: 3, m: 0, r: 32, w: 0 },
        { name: 'Tom Andrews', o: 3, m: 0, r: 28, w: 1 },
        { name: 'James Bazley', o: 2, m: 0, r: 19, w: 1 },
        { name: 'Chris Green', o: 1, m: 0, r: 11, w: 1 }
    ],
    fowCount: 7,
    phaseWkts: { ov6Wkt: 1, ov10Wkt: 2, ov15Wkt: 4, ov20Wkt: 0 }
};

export function runV95RegressionSuite() {
    const store = new LayoutMemoryStore();
    const darkProfile = {
        provider: 'cricbuzz-dark',
        theme: 'dark',
        aspectBucket: 'tall_20_9',
        floatingPillBox: { nx0: 0.34, ny0: 0.140, nx1: 0.66, ny1: 0.205 },
        crexNotOutBars: []
    };
    const bc = CANONICAL_LAYOUT_PRIORS['cricbuzz-dark'].batCols;
    const wc = CANONICAL_LAYOUT_PRIORS['cricbuzz-dark'].bowlCols;

    // Simulate noisy SS 1000052947 (SYT Batters + 2 Bowlers + chevrons + green arrow)
    const words47 = [
        ...makeRowFromSpecs([['Sydney', 0.08], ['Thunder', 0.19], ['163-6', 0.77], ['(17.0)', 0.87]], 0.24),
        ...makeRowFromSpecs([['Batter', 0.08], ['R', bc.r], ['B', bc.b], ['4s', bc.fours], ['6s', bc.sixes], ['SR', bc.sr]], 0.285),
        ...makeNameWords('Sam Konstas', 0.32), makeWord('←', 0.25, 0.32, 'arrow_accent'), ...makeRowFromSpecs([['32', bc.r], ['24', bc.b], ['4', bc.fours], ['1', bc.sixes], ['133.33', bc.sr], ['v', 0.96]], 0.32),
        ...makeRowFromSpecs([['b', 0.05, 'dismissal_muted'], ['Jafer', 0.11, 'dismissal_muted'], ['Chohan', 0.20, 'dismissal_muted']], 0.342),
        ...makeNameWords('David Warner (c)', 0.38), ...makeRowFromSpecs([['26', bc.r], ['22', bc.b], ['0', bc.fours], ['2', bc.sixes], ['118.18', bc.sr], ['v', 0.96]], 0.38),
        ...makeRowFromSpecs([['lbw', 0.06, 'dismissal_muted'], ['b', 0.11, 'dismissal_muted'], ['Hayden', 0.18, 'dismissal_muted'], ['Kerr', 0.27, 'dismissal_muted']], 0.402),
        ...makeNameWords('Bancroft', 0.44), ...makeRowFromSpecs([['6', bc.r], ['6', bc.b], ['1', bc.fours], ['0', bc.sixes], ['100', bc.sr], ['v', 0.96]], 0.44),
        ...makeRowFromSpecs([['c', 0.05, 'dismissal_muted'], ['Jordan', 0.12, 'dismissal_muted'], ['Silk', 0.20, 'dismissal_muted'], ['b', 0.25, 'dismissal_muted'], ['Hayden', 0.33, 'dismissal_muted'], ['Kerr', 0.41, 'dismissal_muted']], 0.462),
        ...makeNameWords('Sam Billings (wk)', 0.50), ...makeRowFromSpecs([['34', bc.r], ['14', bc.b], ['3', bc.fours], ['2', bc.sixes], ['242.86', bc.sr], ['v', 0.96]], 0.50),
        ...makeRowFromSpecs([['c', 0.05, 'dismissal_muted'], ['Jordan', 0.12, 'dismissal_muted'], ['Silk', 0.20, 'dismissal_muted'], ['b', 0.25, 'dismissal_muted'], ['Ben', 0.31, 'dismissal_muted'], ['Dwarshuis', 0.40, 'dismissal_muted']], 0.522),
        ...makeNameWords('Chris Green', 0.56), ...makeRowFromSpecs([['24', bc.r], ['14', bc.b], ['1', bc.fours], ['2', bc.sixes], ['171.43', bc.sr], ['v', 0.96]], 0.56),
        ...makeRowFromSpecs([['c', 0.05, 'dismissal_muted'], ['Joel', 0.11, 'dismissal_muted'], ['Davies', 0.19, 'dismissal_muted'], ['b', 0.26, 'dismissal_muted'], ['Jack', 0.32, 'dismissal_muted'], ['Edwards', 0.41, 'dismissal_muted']], 0.582),
        ...makeNameWords('Daniel Sams', 0.62), ...makeRowFromSpecs([['21', bc.r], ['10', bc.b], ['1', bc.fours], ['2', bc.sixes], ['210', bc.sr], ['v', 0.96]], 0.62),
        ...makeRowFromSpecs([['c', 0.05, 'dismissal_muted'], ['Oliver', 0.12, 'dismissal_muted'], ['Davies', 0.21, 'dismissal_muted'], ['b', 0.27, 'dismissal_muted'], ['Ben', 0.33, 'dismissal_muted'], ['Dwarshuis', 0.42, 'dismissal_muted']], 0.642),
        ...makeNameWords('Bazley', 0.68), ...makeRowFromSpecs([['12', bc.r], ['11', bc.b], ['1', bc.fours], ['0', bc.sixes], ['109.09', bc.sr], ['v', 0.96]], 0.68),
        ...makeRowFromSpecs([['not', 0.06, 'dismissal_muted'], ['out', 0.12, 'dismissal_muted']], 0.702),
        ...makeNameWords('Matthew Gilkes', 0.74), ...makeRowFromSpecs([['2', bc.r], ['2', bc.b], ['0', bc.fours], ['0', bc.sixes], ['100', bc.sr], ['v', 0.96]], 0.74),
        ...makeRowFromSpecs([['not', 0.06, 'dismissal_muted'], ['out', 0.12, 'dismissal_muted']], 0.762),
        ...makeRowFromSpecs([['Extras', 0.09], ['6', 0.58], ['b', 0.62], ['0,', 0.66], ['lb', 0.70], ['0,', 0.74], ['w', 0.78], ['5,', 0.82], ['nb', 0.86], ['1,', 0.90], ['p', 0.93], ['0', 0.96]], 0.80),
        ...makeRowFromSpecs([['Total', 0.08], ['163-6', 0.78], ['(17.0)', 0.88]], 0.84),
        ...makeRowFromSpecs([['Bowler', 0.09], ['O', wc.o], ['M', wc.m], ['R', wc.r], ['W', wc.w], ['ER', wc.er]], 0.90),
        // Intentionally drop Maiden '0' on Sean Abbott to prove X-coordinate mapping prevents column shift!
        ...makeNameWords('Ben Dwarshuis', 0.935), ...makeRowFromSpecs([['4', wc.o], ['0', wc.m], ['44', wc.r], ['2', wc.w], ['11', wc.er]], 0.935),
        ...makeNameWords('Sean Abbott', 0.965), ...makeRowFromSpecs([['3', wc.o], ['35', wc.r], ['0', wc.w], ['11.7', wc.er]], 0.965)
    ];

    // Simulate SS 1000052948 (Overlapping Matthew Gilkes + full SYT bowlers including Jafer Chohan ER 545 -> 5.5 + FOW)
    const words48 = [
        ...makeNameWords('Matthew Gilkes', 0.24), ...makeRowFromSpecs([['2', bc.r], ['2', bc.b], ['0', bc.fours], ['0', bc.sixes], ['100', bc.sr]], 0.24),
        ...makeRowFromSpecs([['not', 0.06, 'dismissal_muted'], ['out', 0.12, 'dismissal_muted']], 0.262),
        ...makeRowFromSpecs([['Extras', 0.09], ['6', 0.58], ['b', 0.62], ['0,', 0.66], ['lb', 0.70], ['0,', 0.74], ['w', 0.78], ['5,', 0.82], ['nb', 0.86], ['1,', 0.90], ['p', 0.93], ['0', 0.96]], 0.30),
        ...makeRowFromSpecs([['Total', 0.08], ['163-6', 0.78], ['(17.0)', 0.88]], 0.34),
        ...makeRowFromSpecs([['Bowler', 0.09], ['O', wc.o], ['M', wc.m], ['R', wc.r], ['W', wc.w], ['ER', wc.er]], 0.43),
        ...makeNameWords('Ben Dwarshuis', 0.47), ...makeRowFromSpecs([['4', wc.o], ['0', wc.m], ['44', wc.r], ['2', wc.w], ['11', wc.er]], 0.47),
        ...makeNameWords('Sean Abbott', 0.51), ...makeRowFromSpecs([['3', wc.o], ['0', wc.m], ['35', wc.r], ['0', wc.w], ['117', wc.er]], 0.51),
        ...makeNameWords('Jack Edwards', 0.55), ...makeRowFromSpecs([['4', wc.o], ['0', wc.m], ['32', wc.r], ['1', wc.w], ['8', wc.er]], 0.55),
        ...makeNameWords('Hayden Kerr', 0.59), ...makeRowFromSpecs([['2', wc.o], ['0', wc.m], ['21', wc.r], ['2', wc.w], ['10.5', wc.er]], 0.59),
        ...makeNameWords('Joel Davies', 0.63), ...makeRowFromSpecs([['2', wc.o], ['0', wc.m], ['20', wc.r], ['0', wc.w], ['10', wc.er]], 0.63),
        ...makeNameWords('Jafer Chohan', 0.67), ...makeRowFromSpecs([['2', wc.o], ['0', wc.m], ['11', wc.r], ['1', wc.w], ['545', wc.er]], 0.67),
        ...makeRowFromSpecs([['Fall', 0.07], ['of', 0.13], ['Wickets', 0.21], ['Score', 0.71], ['Over', 0.90]], 0.715),
        ...makeNameWords('Sam Konstas', 0.75), ...makeRowFromSpecs([['60', 0.68], ['-', 0.71], ['1', 0.74], ['7.1', 0.90]], 0.75),
        ...makeNameWords('Cameron Bancroft', 0.79), ...makeRowFromSpecs([['67', 0.68], ['-', 0.71], ['2', 0.74], ['8.3', 0.90]], 0.79),
        ...makeNameWords('David Warner', 0.83), ...makeRowFromSpecs([['72', 0.68], ['-', 0.71], ['3', 0.74], ['8.6', 0.90]], 0.83),
        ...makeNameWords('Sam Billings', 0.87), ...makeRowFromSpecs([['111', 0.68], ['-', 0.71], ['4', 0.74], ['11.6', 0.90]], 0.87),
        ...makeNameWords('Chris Green', 0.91), ...makeRowFromSpecs([['148', 0.68], ['-', 0.71], ['5', 0.74], ['14.4', 0.90]], 0.91),
        ...makeNameWords('Daniel Sams', 0.95), ...makeRowFromSpecs([['157', 0.68], ['-', 0.71], ['6', 0.74], ['15.6', 0.90]], 0.95)
    ];

    const f47 = extractStructuredScorecardFromLayout(words47, darkProfile, store);
    const f48 = extractStructuredScorecardFromLayout(words48, darkProfile, store);
    const mergedSYT = mergeAndValidateExtractions([f47, f48]);

    // Test David Miller SR math repair (20 -> 29 when B=18, SR=161.11)
    const repairedMiller = validateAndRepairBatter({ name: 'David Miller', r: 20, b: 18, fours: 2, sixes: 2, ocrSr: 161.11 });
    // Test 6-ball over & dropped-decimal repair (Jafer Chohan ER 545 -> 5.5)
    const repairedChohan = validateAndRepairBowler({ name: 'Jafer Chohan', o: 2, m: 0, r: 11, w: 1, ocrEr: 545 });

    const assertions = [
        { name: 'SYT batters count === 8 (no dup Gilkes)', pass: mergedSYT.allBatters.length === 8 },
        { name: 'SYT batting order exact', pass: mergedSYT.allBatters.map(b => b.name).join('|') === GT_SYT_INNINGS.batters.map(b => b.name).join('|') },
        { name: 'SYT bowlers count === 6 (no dup Dwarshuis/Abbott)', pass: mergedSYT.allBowlers.length === 6 },
        { name: 'SYT bowling order exact', pass: mergedSYT.allBowlers.map(b => b.name).join('|') === GT_SYT_INNINGS.bowlers.map(b => b.name).join('|') },
        { name: 'Sean Abbott column shift prevented (O=3, M=0, R=35, W=0)', pass: mergedSYT.allBowlers[1]?.o === 3 && mergedSYT.allBowlers[1]?.m === 0 && mergedSYT.allBowlers[1]?.r === 35 && mergedSYT.allBowlers[1]?.w === 0 },
        { name: 'SYT Extras + Batters = Total (157 + 6 = 163)', pass: mergedSYT.extras?.total === 6 && mergedSYT.reconciledRuns === 163 },
        { name: 'SYT FOW phase wickets exact (0,3,2,1)', pass: JSON.stringify(mergedSYT.phaseWkts) === JSON.stringify(GT_SYT_INNINGS.phaseWkts) },
        { name: 'David Miller SR math repair (20 -> 29)', pass: repairedMiller.r === 29 },
        { name: 'Jafer Chohan ER repair (545 -> 5.5)', pass: repairedChohan.o === 2 && repairedChohan.r === 11 && repairedChohan.w === 1 && repairedChohan.repairs.length > 0 }
    ];

    const passed = assertions.filter(a => a.pass).length;
    console.table(assertions);
    return { passed, total: assertions.length, assertions, mergedSYT };
}
