/**
 * Automated OCR Spatial Mapping, Layout Classification, Resolution/Theme Invariance
 * & 9-Screenshot Cricbuzz Regression Test Suite + Ground-Truth Accuracy Evaluator
 */

import { OcrEngine } from './ocr-engine.js';
import { CRICBUZZ_GROUND_TRUTH, buildNormalizedTokenFixture } from './test-fixtures.js';

export async function runOcrRegressionTests() {
  const results = [];
  const engine = new OcrEngine();
  await engine.initialize({ initTesseract: false });

  const test = async (name, fn) => {
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    try {
      const detail = await fn();
      const dt = Number(((typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0).toFixed(2));
      results.push({ name, passed: true, durationMs: dt, detail: detail || '' });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  };
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg || 'Assertion failed');
  };

  for (const [fileName, gt] of Object.entries(CRICBUZZ_GROUND_TRUTH)) {
    await test(`Regression [${fileName}] — structure, player order, column mapping & null preservation`, async () => {
      const fix = buildNormalizedTokenFixture(fileName, { width: 1080, height: 2400, injectNoise: true });
      const out = engine.processRecognizedTokens(fix.tokens, {
        imageWidth: fix.width,
        imageHeight: fix.height,
        theme: gt.theme,
        dividers: fix.dividers,
      });

      assert(out.screenshotType === gt.screenshotType, `Expected type ${gt.screenshotType}, got ${out.screenshotType}`);
      assert(out.batting.length === gt.batting.length, `Batting count mismatch: expected ${gt.batting.length}, got ${out.batting.length}`);
      assert(out.bowling.length === gt.bowling.length, `Bowling count mismatch: expected ${gt.bowling.length}, got ${out.bowling.length}`);

      for (let i = 0; i < gt.batting.length; i++) {
        const exp = gt.batting[i];
        const got = out.batting[i];
        assert(got.player === exp.player, `Batter[${i}] name: expected "${exp.player}", got "${got.player}"`);
        assert(got.runs === exp.runs, `Batter[${i}] runs: expected ${exp.runs}, got ${got.runs}`);
        assert(got.balls === exp.balls, `Batter[${i}] balls: expected ${exp.balls}, got ${got.balls}`);
        assert(got.fours === exp.fours, `Batter[${i}] 4s: expected ${exp.fours}, got ${got.fours}`);
        assert(got.sixes === exp.sixes, `Batter[${i}] 6s: expected ${exp.sixes}, got ${got.sixes}`);
        assert(got.strikeRate === exp.strikeRate, `Batter[${i}] SR: expected ${exp.strikeRate}, got ${got.strikeRate}`);
        assert(got.dismissal === exp.dismissal, `Batter[${i}] dismissal: expected "${exp.dismissal}", got "${got.dismissal}"`);
      }

      for (let i = 0; i < gt.bowling.length; i++) {
        const exp = gt.bowling[i];
        const got = out.bowling[i];
        assert(got.player === exp.player, `Bowler[${i}] name: expected "${exp.player}", got "${got.player}"`);
        assert(got.overs === exp.overs, `Bowler[${i}] overs: expected ${exp.overs}, got ${got.overs}`);
        assert(got.maidens === exp.maidens, `Bowler[${i}] maidens: expected ${exp.maidens}, got ${got.maidens}`);
        assert(got.runs === exp.runs, `Bowler[${i}] runs: expected ${exp.runs}, got ${got.runs}`);
        assert(got.wickets === exp.wickets, `Bowler[${i}] wickets: expected ${exp.wickets}, got ${got.wickets}`);
        assert(got.economy === exp.economy, `Bowler[${i}] economy: expected ${exp.economy}, got ${got.economy}`);
        assert(got.wides === null, `Bowler[${i}] missing wides must stay null`);
        assert(got.noBalls === null, `Bowler[${i}] missing noBalls must stay null`);
      }

      if (gt.extras) assert(out.extras && out.extras.total === gt.extras.total, 'Extras total mismatch');
      if (gt.total) assert(out.total && out.total.runs === gt.total.runs && out.total.wickets === gt.total.wickets, 'Total mismatch');
      if (gt.fallOfWicketsCount) assert(out.fallOfWickets.length === gt.fallOfWicketsCount, `FoW count mismatch`);
      return `${out.batting.length} bat, ${out.bowling.length} bowl, conf=${out.overallConfidence}`;
    });
  }

  await test('Resolution invariance across 720p, 1080p, and 1440p screenshots', async () => {
    for (const [w, h] of [[720, 1600], [1080, 2400], [1440, 3200]]) {
      const fix = buildNormalizedTokenFixture('1000052947.jpg', { width: w, height: h, injectNoise: true });
      const out = engine.processRecognizedTokens(fix.tokens, {
        imageWidth: w,
        imageHeight: h,
        theme: 'dark',
        dividers: fix.dividers,
      });
      assert(out.batting.length === 8 && out.bowling.length === 2, `Failed at ${w}x${h}`);
      assert(out.batting[3].player === 'Sam Billings' && out.batting[3].strikeRate === 242.86, `Billings mismatch at ${w}x${h}`);
    }
    return 'Consistent across 720p / 1080p / 1440p';
  });

  await test('Light-theme profile extraction preserves identical accuracy', async () => {
    const fix = buildNormalizedTokenFixture('1000052945.jpg', { width: 1080, height: 2400, injectNoise: true });
    const out = engine.processRecognizedTokens(fix.tokens, {
      imageWidth: 1080,
      imageHeight: 2400,
      theme: 'light',
      dividers: fix.dividers,
    });
    assert(out.theme === 'light', 'Theme must report light');
    assert(out.batting.length === 9 && out.batting[3].runs === 47, 'Light theme batting extraction failed');
    return 'Light theme verified';
  });

  await test('Adding a new adaptive layout profile does not break existing profiles', async () => {
    const profilesBefore = await engine.profileManager.listProfiles();
    assert(profilesBefore.length >= 2, 'Expected default dark & light profiles');
    const customProfile = JSON.parse(JSON.stringify(profilesBefore[0]));
    customProfile.id = 'custom_tablet_profile_test';
    customProfile.aspectRatioRange = [0.68, 0.85];
    await engine.dbManager.putProfile(customProfile);

    const matched = await engine.profileManager.matchProfile({ theme: 'dark', aspectRatio: 0.45 });
    assert(matched.profile.id === 'cricbuzz_android_dark_v1', 'Existing layout broke after adding new profile');
    return 'Existing profile intact';
  });

  const passed = results.filter((r) => r.passed).length;
  return { suite: 'ocr-regression-tests', total: results.length, passed, failed: results.length - passed, results };
}

export function evaluateAgainstGroundTruth(fileName, extracted) {
  const gt = CRICBUZZ_GROUND_TRUTH[fileName];
  if (!gt) return null;

  let totalFields = 0;
  let exactFields = 0;
  let totalChars = 0;
  let matchedChars = 0;
  let totalRows = gt.batting.length + gt.bowling.length;
  let matchedRows = 0;
  let totalNumericCols = 0;
  let matchedNumericCols = 0;

  const compareStr = (a, b) => {
    const s1 = String(a ?? '');
    const s2 = String(b ?? '');
    totalChars += Math.max(s1.length, s2.length);
    const minLen = Math.min(s1.length, s2.length);
    let m = 0;
    for (let i = 0; i < minLen; i++) if (s1[i] === s2[i]) m++;
    matchedChars += m;
    return s1 === s2;
  };

  for (let i = 0; i < gt.batting.length; i++) {
    const exp = gt.batting[i];
    const got = extracted.batting?.[i];
    if (got && compareStr(got.player, exp.player)) matchedRows++;
    const keys = ['player', 'dismissal', 'runs', 'balls', 'fours', 'sixes', 'strikeRate'];
    for (const k of keys) {
      totalFields++;
      const ok = got && String(got[k] ?? '') === String(exp[k] ?? '');
      if (ok) exactFields++;
      if (k !== 'player' && k !== 'dismissal') {
        totalNumericCols++;
        if (ok) matchedNumericCols++;
        compareStr(got?.[k], exp[k]);
      } else if (k === 'dismissal') {
        compareStr(got?.[k], exp[k]);
      }
    }
  }

  for (let i = 0; i < gt.bowling.length; i++) {
    const exp = gt.bowling[i];
    const got = extracted.bowling?.[i];
    if (got && compareStr(got.player, exp.player)) matchedRows++;
    const keys = ['player', 'overs', 'maidens', 'runs', 'wickets', 'economy'];
    for (const k of keys) {
      totalFields++;
      const ok = got && String(got[k] ?? '') === String(exp[k] ?? '');
      if (ok) exactFields++;
      if (k !== 'player') {
        totalNumericCols++;
        if (ok) matchedNumericCols++;
        compareStr(got?.[k], exp[k]);
      }
    }
  }

  const pct = (num, den) => (den === 0 ? 100 : Number(((num / den) * 100).toFixed(2)));
  return {
    fileName,
    screenshotTypeMatch: extracted.screenshotType === gt.screenshotType,
    characterAccuracyPct: pct(matchedChars, totalChars),
    fieldAccuracyPct: pct(exactFields, totalFields),
    rowAssociationAccuracyPct: pct(matchedRows, totalRows),
    columnMappingAccuracyPct: pct(matchedNumericCols, totalNumericCols),
    processingTimeMs: extracted.metrics?.processingTimeMs ?? null,
    memoryHeapUsedMB: extracted.metrics?.memoryHeapUsedMB ?? null,
  };
}
