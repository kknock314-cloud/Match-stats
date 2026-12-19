/**
 * Ground-Truth Dataset & Normalized Token Fixtures for all 9 supplied Cricbuzz screenshots.
 */

import { createOcrToken } from './geometry.js';

export const CRICBUZZ_GROUND_TRUTH = {
  '1000052945.jpg': {
    screenshotType: 'batting_scorecard',
    theme: 'dark',
    team: 'Sydney Sixers',
    batting: [
      { player: 'Oliver Davies', dismissal: 'c Matthew Gilkes b Trent Boult', runs: 7, balls: 3, fours: 0, sixes: 1, strikeRate: 233.33 },
      { player: 'Tim Seifert', dismissal: 'c David Warner b Bazley', runs: 32, balls: 20, fours: 3, sixes: 2, strikeRate: 160, isSubstitute: true },
      { player: 'Josh Philippe', roleTag: 'wk', dismissal: 'c Lockie Ferguson b Chris Green', runs: 42, balls: 27, fours: 4, sixes: 2, strikeRate: 155.56 },
      { player: 'Lachlan Shaw', dismissal: 'not out', runs: 47, balls: 26, fours: 4, sixes: 2, strikeRate: 180.77 },
      { player: 'Jordan Silk', dismissal: 'c Bancroft b Tom Andrews', runs: 4, balls: 5, fours: 0, sixes: 0, strikeRate: 80 },
      { player: 'Jack Edwards', roleTag: 'c', dismissal: 'c Daniel Sams b Lockie Ferguson', runs: 18, balls: 13, fours: 2, sixes: 1, strikeRate: 138.46 },
      { player: 'Joel Davies', dismissal: 'b Lockie Ferguson', runs: 0, balls: 1, fours: 0, sixes: 0, strikeRate: 0 },
      { player: 'Ben Dwarshuis', dismissal: 'c David Warner b Lockie Ferguson', runs: 6, balls: 3, fours: 0, sixes: 1, strikeRate: 200 },
      { player: 'Hayden Kerr', dismissal: 'not out', runs: 7, balls: 4, fours: 1, sixes: 0, strikeRate: 175 },
    ],
    bowling: [],
    extras: { total: 0, byes: 0, legByes: 0, wides: 0, noBalls: 0, penalty: 0 },
    total: { runs: 163, wickets: 7, overs: 17.0 },
    didNotBat: ['Sean Abbott', 'Jafer Chohan', 'Jake Scott'],
  },
  '1000052946.jpg': {
    screenshotType: 'bowling_and_fow_scorecard',
    theme: 'dark',
    hasMoveToTopOverlay: true,
    hasOrphanDismissal: true,
    batting: [],
    bowling: [
      { player: 'Trent Boult', overs: 4, maidens: 0, runs: 35, wickets: 1, economy: 8.8, wides: null, noBalls: null },
      { player: 'Lockie Ferguson', overs: 4, maidens: 0, runs: 38, wickets: 3, economy: 9.5, wides: null, noBalls: null },
      { player: 'Daniel Sams', overs: 3, maidens: 0, runs: 32, wickets: 0, economy: 10.7, wides: null, noBalls: null },
      { player: 'Tom Andrews', overs: 3, maidens: 0, runs: 28, wickets: 1, economy: 9.3, wides: null, noBalls: null },
      { player: 'James Bazley', overs: 2, maidens: 0, runs: 19, wickets: 1, economy: 9.5, wides: null, noBalls: null },
      { player: 'Chris Green', overs: 1, maidens: 0, runs: 11, wickets: 1, economy: 11, wides: null, noBalls: null },
    ],
    extras: { total: 0, byes: 0, legByes: 0, wides: 0, noBalls: 0, penalty: 0 },
    total: { runs: 163, wickets: 7, overs: 17.0 },
    didNotBat: ['Sean Abbott', 'Jafer Chohan', 'Jake Scott'],
    fallOfWicketsCount: 7,
  },
  '1000052947.jpg': {
    screenshotType: 'mixed_scorecard',
    theme: 'dark',
    team: 'Sydney Thunder',
    batting: [
      { player: 'Sam Konstas', dismissal: 'b Jafer Chohan', runs: 32, balls: 24, fours: 4, sixes: 1, strikeRate: 133.33, isSubstitute: true },
      { player: 'David Warner', roleTag: 'c', dismissal: 'lbw b Hayden Kerr', runs: 26, balls: 22, fours: 0, sixes: 2, strikeRate: 118.18 },
      { player: 'Bancroft', dismissal: 'c Jordan Silk b Hayden Kerr', runs: 6, balls: 6, fours: 1, sixes: 0, strikeRate: 100 },
      { player: 'Sam Billings', roleTag: 'wk', dismissal: 'c Jordan Silk b Ben Dwarshuis', runs: 34, balls: 14, fours: 3, sixes: 2, strikeRate: 242.86 },
      { player: 'Chris Green', dismissal: 'c Joel Davies b Jack Edwards', runs: 24, balls: 14, fours: 1, sixes: 2, strikeRate: 171.43 },
      { player: 'Daniel Sams', dismissal: 'c Oliver Davies b Ben Dwarshuis', runs: 21, balls: 10, fours: 1, sixes: 2, strikeRate: 210 },
      { player: 'Bazley', dismissal: 'not out', runs: 12, balls: 11, fours: 1, sixes: 0, strikeRate: 109.09 },
      { player: 'Matthew Gilkes', dismissal: 'not out', runs: 2, balls: 2, fours: 0, sixes: 0, strikeRate: 100 },
    ],
    bowling: [
      { player: 'Ben Dwarshuis', overs: 4, maidens: 0, runs: 44, wickets: 2, economy: 11, wides: null, noBalls: null },
      { player: 'Sean Abbott', overs: 3, maidens: 0, runs: 35, wickets: 0, economy: 11.7, wides: null, noBalls: null },
    ],
    extras: { total: 6, byes: 0, legByes: 0, wides: 5, noBalls: 1, penalty: 0 },
    total: { runs: 163, wickets: 6, overs: 17.0 },
    didNotBat: ['Tom Andrews', 'Trent Boult', 'Lockie Ferguson', 'Hugo Burdon'],
  },
  '1000052948.jpg': {
    screenshotType: 'mixed_scorecard',
    theme: 'dark',
    headerlessTopBatting: true,
    batting: [
      { player: 'Matthew Gilkes', dismissal: 'not out', runs: 2, balls: 2, fours: 0, sixes: 0, strikeRate: 100 },
    ],
    bowling: [
      { player: 'Ben Dwarshuis', overs: 4, maidens: 0, runs: 44, wickets: 2, economy: 11, wides: null, noBalls: null },
      { player: 'Sean Abbott', overs: 3, maidens: 0, runs: 35, wickets: 0, economy: 11.7, wides: null, noBalls: null },
      { player: 'Jack Edwards', overs: 4, maidens: 0, runs: 32, wickets: 1, economy: 8, wides: null, noBalls: null },
      { player: 'Hayden Kerr', overs: 2, maidens: 0, runs: 21, wickets: 2, economy: 10.5, wides: null, noBalls: null },
      { player: 'Joel Davies', overs: 2, maidens: 0, runs: 20, wickets: 0, economy: 10, wides: null, noBalls: null },
      { player: 'Jafer Chohan', overs: 2, maidens: 0, runs: 11, wickets: 1, economy: 5.5, wides: null, noBalls: null },
    ],
    extras: { total: 6, byes: 0, legByes: 0, wides: 5, noBalls: 1, penalty: 0 },
    total: { runs: 163, wickets: 6, overs: 17.0 },
    fallOfWicketsCount: 6,
  },
  '1000052949.jpg': {
    screenshotType: 'fall_of_wickets_partnerships',
    theme: 'dark',
    hasMoveToTopOverlay: true,
    batting: [],
    bowling: [],
    fallOfWicketsCount: 4,
    powerplayCount: 2,
    partnershipsCount: 7,
  },
  '1000052950.jpg': {
    screenshotType: 'match_summary_poll',
    theme: 'dark',
    batting: [],
    bowling: [],
    inningsHeadersCount: 2,
  },
  '1000052951.jpg': {
    screenshotType: 'batting_scorecard',
    theme: 'dark',
    team: 'Sydney Sixers',
    batting: [
      { player: 'Oliver Davies', dismissal: 'c Matthew Gilkes b Trent Boult', runs: 7, balls: 3, fours: 0, sixes: 1, strikeRate: 233.33 },
      { player: 'Tim Seifert', dismissal: 'c David Warner b Bazley', runs: 32, balls: 20, fours: 3, sixes: 2, strikeRate: 160, isSubstitute: true },
      { player: 'Josh Philippe', roleTag: 'wk', dismissal: 'c Lockie Ferguson b Chris Green', runs: 42, balls: 27, fours: 4, sixes: 2, strikeRate: 155.56 },
      { player: 'Lachlan Shaw', dismissal: 'not out', runs: 47, balls: 26, fours: 4, sixes: 2, strikeRate: 180.77 },
      { player: 'Jordan Silk', dismissal: 'c Bancroft b Tom Andrews', runs: 4, balls: 5, fours: 0, sixes: 0, strikeRate: 80 },
      { player: 'Jack Edwards', roleTag: 'c', dismissal: 'c Daniel Sams b Lockie Ferguson', runs: 18, balls: 13, fours: 2, sixes: 1, strikeRate: 138.46 },
      { player: 'Joel Davies', dismissal: 'b Lockie Ferguson', runs: 0, balls: 1, fours: 0, sixes: 0, strikeRate: 0 },
      { player: 'Ben Dwarshuis', dismissal: 'c David Warner b Lockie Ferguson', runs: 6, balls: 3, fours: 0, sixes: 1, strikeRate: 200 },
      { player: 'Hayden Kerr', dismissal: 'not out', runs: 7, balls: 4, fours: 1, sixes: 0, strikeRate: 175 },
    ],
    bowling: [],
    extras: { total: 0, byes: 0, legByes: 0, wides: 0, noBalls: 0, penalty: 0 },
    total: { runs: 163, wickets: 7, overs: 17.0 },
  },
  '1000052952.jpg': {
    screenshotType: 'mixed_scorecard',
    theme: 'dark',
    hasOrphanDismissal: true,
    batting: [
      { player: 'Hayden Kerr', dismissal: 'not out', runs: 7, balls: 4, fours: 1, sixes: 0, strikeRate: 175 },
    ],
    bowling: [
      { player: 'Trent Boult', overs: 4, maidens: 0, runs: 35, wickets: 1, economy: 8.8, wides: null, noBalls: null },
      { player: 'Lockie Ferguson', overs: 4, maidens: 0, runs: 38, wickets: 3, economy: 9.5, wides: null, noBalls: null },
      { player: 'Daniel Sams', overs: 3, maidens: 0, runs: 32, wickets: 0, economy: 10.7, wides: null, noBalls: null },
      { player: 'Tom Andrews', overs: 3, maidens: 0, runs: 28, wickets: 1, economy: 9.3, wides: null, noBalls: null },
      { player: 'James Bazley', overs: 2, maidens: 0, runs: 19, wickets: 1, economy: 9.5, wides: null, noBalls: null },
      { player: 'Chris Green', overs: 1, maidens: 0, runs: 11, wickets: 1, economy: 11, wides: null, noBalls: null },
    ],
    extras: { total: 0, byes: 0, legByes: 0, wides: 0, noBalls: 0, penalty: 0 },
    total: { runs: 163, wickets: 7, overs: 17.0 },
    fallOfWicketsCount: 7,
  },
  '1000052953.jpg': {
    screenshotType: 'fall_of_wickets_partnerships',
    theme: 'dark',
    hasMoveToTopOverlay: true,
    batting: [],
    bowling: [],
    fallOfWicketsCount: 4,
    powerplayCount: 2,
    partnershipsCount: 8,
  },
};

export function buildNormalizedTokenFixture(screenshotId, { width = 1080, height = 2400, injectNoise = false } = {}) {
  const tokens = [];
  const push = (text, nx, ny, nw, nh = 0.015, conf = 94, isBlue = false) => {
    tokens.push(
      createOcrToken({
        text: String(text),
        rawText: String(text),
        confidence: conf,
        bbox: {
          x: Math.round(nx * width),
          y: Math.round(ny * height),
          width: Math.max(8, Math.round(nw * width)),
          height: Math.max(10, Math.round(nh * height)),
        },
        imageWidth: width,
        imageHeight: height,
        colorMeta: { isBluePlayerLink: isBlue, colorClass: isBlue ? 'player_link_blue' : 'secondary_neutral' },
      })
    );
  };

  push('SYT v SYS', 0.16, 0.06, 0.25, 0.02, 98);
  push('SCORECARD', 0.35, 0.115, 0.20, 0.016, 97);
  push('Sydney Thunder won by 5 runs (DLS method), 17 Overs', 0.03, 0.165, 0.85, 0.016, 95);

  const gt = CRICBUZZ_GROUND_TRUTH[screenshotId];
  if (!gt) throw new Error(`Unknown fixture screenshotId: ${screenshotId}`);

  if (gt.hasMoveToTopOverlay) push('Move to top', 0.40, 0.168, 0.20, 0.02, 92);

  let y = 0.225;
  const dividers = [];

  if (screenshotId === '1000052950.jpg') {
    push('Sydney Thunder', 0.03, y, 0.26, 0.016, 96);
    push('163-6 (17.0)', 0.72, y, 0.20, 0.016, 96);
    y += 0.06;
    push('Sydney Sixers', 0.03, y, 0.26, 0.016, 96);
    push('163-7 (17.0)', 0.72, y, 0.20, 0.016, 96);
    y += 0.06;
    push('Cricbuzz Fan Poll', 0.03, y, 0.28, 0.015, 95);
    y += 0.05;
    push('Who will win the match?', 0.04, y, 0.40, 0.016, 94);
    y += 0.04;
    push('SYT', 0.10, y, 0.08, 0.015, 95);
    push('66%', 0.88, y, 0.07, 0.015, 95);
    return { tokens, dividers, width, height };
  }

  if (gt.team) {
    if (screenshotId === '1000052951.jpg') {
      push('Sydney Thunder', 0.03, y, 0.25, 0.016, 96);
      push('163-6 (17.0)', 0.72, y, 0.20, 0.016, 96);
      y += 0.052;
    }
    push(gt.team, 0.03, y, 0.26, 0.016, 97);
    push(`${gt.total.runs}-${gt.total.wickets} (${gt.total.overs.toFixed(1)})`, 0.72, y, 0.20, 0.016, 97);
    y += 0.045;
  }

  if (gt.hasOrphanDismissal) {
    push(screenshotId === '1000052952.jpg' ? 'c David Warner b Lockie Ferguson' : 'not out', 0.03, y, 0.42, 0.014, 92);
    y += 0.035;
    dividers.push(Math.round((y - 0.008) * height));
  }

  if (gt.batting.length > 0) {
    if (!gt.headerlessTopBatting && !gt.hasOrphanDismissal) {
      push('Batter', 0.03, y, 0.10, 0.014, 97);
      push('R', 0.52, y, 0.025, 0.014, 97);
      push('B', 0.615, y, 0.025, 0.014, 97);
      push('4s', 0.69, y, 0.03, 0.014, 97);
      push('6s', 0.765, y, 0.03, 0.014, 97);
      push('SR', 0.885, y, 0.04, 0.014, 97);
      y += 0.038;
    }

    for (const b of gt.batting) {
      let dispName = b.player;
      if (b.roleTag) dispName += ` (${b.roleTag})`;
      if (b.isSubstitute) dispName += injectNoise ? ' <-' : ' ←';

      push(dispName, 0.03, y, 0.28, 0.015, 95, true);
      push(injectNoise && b.runs === 0 ? 'O' : String(b.runs), 0.505, y, 0.04, 0.015, 93);
      push(String(b.balls), 0.60, y, 0.038, 0.015, 94);
      push(String(b.fours), 0.685, y, 0.028, 0.015, 94);
      push(String(b.sixes), 0.76, y, 0.028, 0.015, 94);
      push(injectNoise ? `${b.strikeRate}v` : String(b.strikeRate), 0.845, y, 0.08, 0.015, 92);
      push('v', 0.945, y, 0.02, 0.012, 85);

      const dismTxt = injectNoise && b.dismissal.startsWith('lbw') ? b.dismissal.replace(/^lbw/, 'Ibw') : b.dismissal;
      push(dismTxt, 0.03, y + 0.022, 0.42, 0.013, 91);
      y += 0.056;
      dividers.push(Math.round((y - 0.008) * height));
    }
  }

  if (gt.extras) {
    push('Extras', 0.03, y, 0.10, 0.015, 96);
    push(`${gt.extras.total} b ${gt.extras.byes}, lb ${gt.extras.legByes}, w ${gt.extras.wides}, nb ${gt.extras.noBalls}, p ${gt.extras.penalty}`, 0.57, y, 0.38, 0.015, 93);
    y += 0.038;
  }
  if (gt.total) {
    push('Total', 0.03, y, 0.09, 0.015, 97);
    push(`${gt.total.runs}-${gt.total.wickets} (${gt.total.overs.toFixed(1)})`, 0.74, y, 0.20, 0.015, 96);
    y += 0.038;
  }
  if (gt.didNotBat) {
    push('Did not bat', 0.03, y, 0.16, 0.015, 96);
    y += 0.026;
    push(gt.didNotBat.join(', '), 0.03, y, 0.65, 0.014, 94);
    y += 0.038;
  }

  if (gt.bowling.length > 0) {
    push('Bowler', 0.03, y, 0.11, 0.014, 97);
    push('O', 0.515, y, 0.025, 0.014, 97);
    push('M', 0.615, y, 0.025, 0.014, 97);
    push('R', 0.715, y, 0.025, 0.014, 97);
    push('W', 0.795, y, 0.025, 0.014, 97);
    push('ER', 0.905, y, 0.035, 0.014, 97);
    y += 0.038;

    for (const bw of gt.bowling) {
      push(bw.player, 0.03, y, 0.26, 0.015, 95, true);
      push(String(bw.overs), 0.51, y, 0.035, 0.015, 95);
      push(injectNoise && bw.maidens === 0 ? 'O' : String(bw.maidens), 0.61, y, 0.028, 0.015, 94);
      push(String(bw.runs), 0.70, y, 0.04, 0.015, 95);
      push(String(bw.wickets), 0.79, y, 0.028, 0.015, 95);
      push(injectNoise && String(bw.economy).includes('.') ? `${bw.economy}v` : String(bw.economy), 0.875, y, 0.06, 0.015, 93);
      push('v', 0.955, y, 0.02, 0.012, 85);
      y += 0.042;
      dividers.push(Math.round((y - 0.008) * height));
    }
  }

  if (gt.fallOfWicketsCount) {
    const isHeaderlessFoW = screenshotId === '1000052949.jpg' || screenshotId === '1000052953.jpg';
    if (!isHeaderlessFoW) {
      push('Fall of Wickets', 0.03, y, 0.20, 0.014, 96);
      push('Score', 0.68, y, 0.08, 0.014, 96);
      push('Over', 0.87, y, 0.07, 0.014, 96);
      y += 0.036;
    }
    const sampleFow =
      screenshotId === '1000052948.jpg' || screenshotId === '1000052949.jpg'
        ? [
            ['Sam Konstas', '60 - 1', '7.1'],
            ['Cameron Bancroft', '67 - 2', '8.3'],
            ['David Warner', '72 - 3', '8.6'],
            ['Sam Billings', '111 - 4', '11.6'],
            ['Chris Green', '148 - 5', '14.4'],
            ['Daniel Sams', '157 - 6', '15.6'],
          ].slice(6 - gt.fallOfWicketsCount)
        : [
            ['Oliver Davies', '8 - 1', '0.4'],
            ['Tim Seifert', '61 - 2', '6.4'],
            ['Josh Philippe', '93 - 3', '9.3'],
            ['Jordan Silk', '105 - 4', '11.2'],
            ['Jack Edwards', '132 - 5', '14.1'],
            ['Joel Davies', '132 - 6', '14.2'],
            ['Ben Dwarshuis', '138 - 7', '14.5'],
          ].slice(7 - gt.fallOfWicketsCount);

    for (const [p, sc, ov] of sampleFow) {
      push(p, 0.03, y, 0.25, 0.015, 95, true);
      push(sc, 0.65, y, 0.11, 0.015, 94);
      push(ov, 0.87, y, 0.06, 0.015, 95);
      y += 0.038;
    }
  }

  if (gt.powerplayCount) {
    push('Powerplay', 0.03, y, 0.15, 0.014, 96);
    push('Over', 0.72, y, 0.06, 0.014, 96);
    push('Runs', 0.81, y, 0.07, 0.014, 96);
    y += 0.036;
    push('Mandatory 0.1 - 4.0 31', 0.03, y, 0.84, 0.015, 94);
    y += 0.036;
    push('Batting 11.1 - 12.0 22', 0.03, y, 0.84, 0.015, 94);
    y += 0.038;
  }

  if (gt.partnershipsCount) {
    push('Partnerships', 0.03, y, 0.18, 0.014, 96);
    y += 0.034;
    for (let k = 0; k < gt.partnershipsCount; k++) {
      push(`PlayerA ${10 + k}(${8 + k}) ${20 + k}(${15 + k}) PlayerB ${9 + k}(${7 + k})`, 0.03, y, 0.90, 0.014, 93);
      y += 0.034;
    }
    push('Cricbuzz Fan Poll', 0.03, y, 0.28, 0.014, 95);
  }

  return { tokens, dividers, width, height };
}
