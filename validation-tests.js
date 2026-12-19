/**
 * Automated Cricket Rules & 5-Level Validation Test Suite
 */

import {
  isValidBowlingOverNotation,
  isValidFowOverNotation,
  oversToBalls,
  ballsToOvers,
  computeStrikeRate,
  computeEconomyRate,
  validatePlayerNameText,
  classifyDismissalStatus,
} from './cricket-rules.js';
import { TextNormalizer } from './text-normalizer.js';
import { ConfidenceEngine } from './confidence-engine.js';
import { ScorecardValidator } from './scorecard-validator.js';

export async function runValidationTests() {
  const results = [];
  const test = (name, fn) => {
    try {
      fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  };
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg || 'Assertion failed');
  };

  test('Valid cricket bowling over notation (0.0-0.5, 1.0-1.5, integers)', () => {
    for (const v of [0, 1, 4, '0.0', '0.5', '1.0', '1.5', '3.4', '17.0']) {
      assert(isValidBowlingOverNotation(v) === true, `Expected ${v} to be valid`);
    }
  });

  test('Rejects invalid bowling over decimal digits 6-9', () => {
    for (const v of ['0.6', '1.7', '2.8', '3.9', '4.6', '3.45', -1, 'abc']) {
      assert(isValidBowlingOverNotation(v) === false, `Expected ${v} to be invalid`);
    }
  });

  test('Accepts Cricbuzz Fall-of-Wickets 6th-ball notation (8.6, 11.6, 15.6)', () => {
    for (const v of ['0.4', '8.6', '11.6', '15.6']) {
      assert(isValidFowOverNotation(v) === true, `Expected FoW over ${v} to be valid`);
    }
    assert(isValidFowOverNotation('8.7') === false, '8.7 should be invalid even in FoW');
  });

  test('6-ball over conversion accuracy (3.4 overs = 22 balls)', () => {
    assert(oversToBalls(3.4) === 22, `Expected 22, got ${oversToBalls(3.4)}`);
    assert(oversToBalls(4) === 24, `Expected 24, got ${oversToBalls(4)}`);
    assert(oversToBalls('17.0') === 102, `Expected 102, got ${oversToBalls('17.0')}`);
    assert(oversToBalls('3.6') === null, 'Invalid over 3.6 must return null');
    assert(ballsToOvers(22) === '3.4', `Expected 3.4, got ${ballsToOvers(22)}`);
  });

  test('Strike rate & economy calculations match Cricbuzz rounding', () => {
    assert(computeStrikeRate(42, 27) === 155.56, 'Josh Philippe SR mismatch');
    assert(computeStrikeRate(0, 1) === 0, 'Joel Davies 0(1) SR should be 0');
    assert(Math.abs(computeEconomyRate(35, 3) - 11.7) <= 0.1, 'Sean Abbott ER 35/3 -> 11.7');
    assert(Math.abs(computeEconomyRate(35, 4) - 8.8) <= 0.1, 'Trent Boult ER 35/4 -> 8.8');
    assert(computeEconomyRate(11, 2) === 5.5, 'Jafer Chohan ER 11/2 -> 5.5');
  });

  test('TextNormalizer separates name vs numeric corrections strictly', () => {
    const norm = new TextNormalizer();
    const nameRes = norm.normalizePlayerName('Oliver Davies');
    assert(nameRes.value === 'Oliver Davies', `Name corrupted: ${nameRes.value}`);

    const subRes = norm.normalizePlayerName('Tim Seifert ←');
    assert(subRes.value === 'Tim Seifert' && subRes.isSubstitute === true, 'Substitute arrow stripping failed');

    const wkRes = norm.normalizePlayerName('Josh Philippe (wk)');
    assert(wkRes.value === 'Josh Philippe' && wkRes.roleTag === 'wk', 'Role tag extraction failed');

    assert(norm.normalizeInteger('O', 'maidens').value === 0, 'O -> 0 numeric confusion failed');
    assert(norm.normalizeDecimal('5.5v', 'economy').value === 5.5, 'Trailing chevron strip failed');
    assert(norm.normalizeDecimal('S.S', 'economy').value === 5.5, 'S -> 5 numeric confusion failed');
    assert(norm.normalizeInteger('I8', 'runs').value === 18, 'I -> 1 numeric confusion failed');
    assert(norm.normalizeInteger('B', 'wickets').value === 8, 'B -> 8 numeric confusion failed');
  });

  test('Player name validator blocks merged digits & section keywords', () => {
    assert(validatePlayerNameText('Oliver Davies').valid === true);
    assert(validatePlayerNameText('Oliver Davies 7').valid === false, 'Merged digit must fail');
    assert(validatePlayerNameText('Extras').valid === false, 'Extras must fail');
    assert(validatePlayerNameText('Total').valid === false, 'Total must fail');
    assert(validatePlayerNameText('Did not bat').valid === false, 'DNB must fail');
  });

  test('Dismissal status classification handles out, not out, retired hurt, absent hurt', () => {
    assert(classifyDismissalStatus('not out') === 'not_out');
    assert(classifyDismissalStatus('c Matthew Gilkes b Trent Boult') === 'out');
    assert(classifyDismissalStatus('retired hurt') === 'retired_hurt');
    assert(classifyDismissalStatus('absent hurt') === 'absent_hurt');
  });

  test('Level 4/5 ScorecardValidator flags invalid overs & SR/ER mismatch without silently replacing', () => {
    const ce = new ConfidenceEngine();
    const validator = new ScorecardValidator(ce);

    const badBowler = {
      recordType: 'bowling',
      order: 1,
      player: 'Test Bowler',
      overs: 3.7,
      maidens: 0,
      runs: 25,
      wickets: 1,
      economy: 5.0,
      wides: null,
      noBalls: null,
      fields: {
        player: ce.evaluateFieldBase({ value: 'Test Bowler', rawText: 'Test Bowler', confidence: 95, bbox: { x: 10, y: 200, width: 150, height: 24 } }, { imageWidth: 1080, imageHeight: 2400, fieldKind: 'name' }),
        overs: ce.evaluateFieldBase({ value: 3.7, rawText: '3.7', confidence: 90, bbox: { x: 520, y: 200, width: 40, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        maidens: ce.evaluateFieldBase({ value: 0, rawText: '0', confidence: 92, bbox: { x: 620, y: 200, width: 20, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        runs: ce.evaluateFieldBase({ value: 25, rawText: '25', confidence: 92, bbox: { x: 720, y: 200, width: 30, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        wickets: ce.evaluateFieldBase({ value: 1, rawText: '1', confidence: 92, bbox: { x: 800, y: 200, width: 20, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        economy: ce.evaluateFieldBase({ value: 5.0, rawText: '5.0', confidence: 92, bbox: { x: 880, y: 200, width: 45, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
      },
    };

    const badBatter = {
      recordType: 'batting',
      order: 1,
      player: 'Test Batter',
      dismissal: 'not out',
      runs: 10,
      balls: 20,
      fours: 3,
      sixes: 0,
      strikeRate: 200,
      fields: {
        player: ce.evaluateFieldBase({ value: 'Test Batter', rawText: 'Test Batter', confidence: 95, bbox: { x: 10, y: 300, width: 150, height: 24 } }, { imageWidth: 1080, imageHeight: 2400, fieldKind: 'name' }),
        runs: ce.evaluateFieldBase({ value: 10, rawText: '10', confidence: 90, bbox: { x: 520, y: 300, width: 30, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        balls: ce.evaluateFieldBase({ value: 20, rawText: '20', confidence: 90, bbox: { x: 620, y: 300, width: 30, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        fours: ce.evaluateFieldBase({ value: 3, rawText: '3', confidence: 90, bbox: { x: 700, y: 300, width: 20, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        sixes: ce.evaluateFieldBase({ value: 0, rawText: '0', confidence: 90, bbox: { x: 770, y: 300, width: 20, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
        strikeRate: ce.evaluateFieldBase({ value: 200, rawText: '200', confidence: 90, bbox: { x: 860, y: 300, width: 45, height: 24 } }, { imageWidth: 1080, imageHeight: 2400 }),
      },
    };

    const res = validator.validateAll({ battingRecords: [badBatter], bowlingRecords: [badBowler] });
    assert(badBowler.fields.overs.validationStatus === 'invalid', '3.7 overs must be flagged invalid');
    assert(badBowler.overs === 3.7 && badBowler.fields.overs.rawText === '3.7', 'Must preserve raw value');
    assert(badBatter.fields.strikeRate.validationStatus === 'uncertain', 'Mismatched SR must be flagged uncertain');
    assert(badBatter.fields.runs.validationStatus === 'uncertain', 'Boundary runs > total runs must flag uncertain');
    assert(res.warnings.length >= 3, 'Expected >=3 validation warnings');
  });

  const passed = results.filter((r) => r.passed).length;
  return { suite: 'validation-tests', total: results.length, passed, failed: results.length - passed, results };
}
