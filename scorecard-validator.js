/**
 * Cricket Scorecard Validator (Level 4 Domain + Level 5 Cross-Field Consistency)
 */

import {
  isValidBowlingOverNotation,
  oversToBalls,
  computeStrikeRate,
  computeEconomyRate,
  isNonNegativeInteger,
  isValidNumericValue,
  validatePlayerNameText,
} from './cricket-rules.js';

export class ScorecardValidator {
  constructor(confidenceEngine, config = {}) {
    this.confidenceEngine = confidenceEngine;
    this.srTolerance = config.tolerances?.strikeRateTolerance ?? 0.65;
    this.erTolerance = config.tolerances?.economyTolerance ?? 0.16;
  }

  validateAll({ battingRecords = [], bowlingRecords = [], extras = null, total = null, isFullBattingVisible = false, isFullBowlingVisible = false }) {
    const warnings = [];

    for (const rec of battingRecords) {
      this._validateBattingRecord(rec, warnings);
    }
    for (const rec of bowlingRecords) {
      this._validateBowlingRecord(rec, warnings);
    }

    if (isFullBattingVisible && battingRecords.length > 0 && total && total.runs !== null) {
      const validRuns = battingRecords.every((r) => isNonNegativeInteger(r.runs));
      const extrasVal = extras && isNonNegativeInteger(extras.total) ? extras.total : null;
      if (validRuns && extrasVal !== null) {
        const battingSum = battingRecords.reduce((acc, r) => acc + r.runs, 0);
        const computedTotal = battingSum + extrasVal;
        if (computedTotal !== total.runs) {
          warnings.push({
            level: 5,
            code: 'batting_sum_plus_extras_mismatch_total',
            computedTotal,
            battingSum,
            extras: extrasVal,
            reportedTotal: total.runs,
            delta: computedTotal - total.runs,
          });
        }
      }
    }

    if (extras && extras.breakdownMatchesTotal === false) {
      warnings.push({ level: 5, code: 'extras_breakdown_sum_mismatch', extras });
    }

    if (isFullBowlingVisible && bowlingRecords.length > 0 && total && total.overs !== null) {
      const ballsList = bowlingRecords.map((b) => oversToBalls(b.overs));
      const totalBallsExpected = oversToBalls(total.overs);
      if (ballsList.every((b) => b !== null) && totalBallsExpected !== null) {
        const sumBalls = ballsList.reduce((a, b) => a + b, 0);
        if (sumBalls !== totalBallsExpected) {
          warnings.push({
            level: 5,
            code: 'bowling_overs_sum_mismatch_total_overs',
            sumBalls,
            expectedBalls: totalBallsExpected,
          });
        }
      }
    }

    return { warnings };
  }

  _validateBattingRecord(rec, warnings) {
    const f = rec.fields || {};

    const nameCheck = validatePlayerNameText(rec.player);
    if (!nameCheck.valid) {
      this.confidenceEngine.applyDomainAndCrossFieldResult(f.player, {
        level: 4,
        passed: false,
        severity: 'invalid',
        reason: `L4_${nameCheck.reason}`,
      });
      warnings.push({ level: 4, code: nameCheck.reason, recordType: 'batting', order: rec.order, rawText: f.player?.rawText });
    }

    for (const key of ['runs', 'balls', 'fours', 'sixes']) {
      const val = rec[key];
      if (val !== null && !isNonNegativeInteger(val)) {
        this.confidenceEngine.applyDomainAndCrossFieldResult(f[key], {
          level: 4,
          passed: false,
          severity: 'invalid',
          reason: `L4_invalid_non_negative_integer_${key}`,
        });
      }
    }

    if (rec.strikeRate !== null && !isValidNumericValue(rec.strikeRate)) {
      this.confidenceEngine.applyDomainAndCrossFieldResult(f.strikeRate, {
        level: 4,
        passed: false,
        severity: 'invalid',
        reason: 'L4_invalid_strike_rate_numeric',
      });
    }

    if (isNonNegativeInteger(rec.runs) && isNonNegativeInteger(rec.fours) && isNonNegativeInteger(rec.sixes)) {
      const minBoundaryRuns = rec.fours * 4 + rec.sixes * 6;
      if (rec.runs < minBoundaryRuns) {
        const reason = `L5_runs_${rec.runs}_less_than_boundary_runs_${minBoundaryRuns}`;
        this.confidenceEngine.applyDomainAndCrossFieldResult(f.runs, { level: 5, passed: false, severity: 'uncertain', reason });
        this.confidenceEngine.applyDomainAndCrossFieldResult(f.fours, { level: 5, passed: false, severity: 'uncertain', reason });
        this.confidenceEngine.applyDomainAndCrossFieldResult(f.sixes, { level: 5, passed: false, severity: 'uncertain', reason });
        warnings.push({ level: 5, code: 'boundary_runs_exceed_total_runs', player: rec.player, runs: rec.runs, minBoundaryRuns });
      }
    }

    if (isNonNegativeInteger(rec.runs) && isNonNegativeInteger(rec.balls) && isValidNumericValue(rec.strikeRate)) {
      const expectedSR = computeStrikeRate(rec.runs, rec.balls);
      if (expectedSR !== null) {
        const diff = Math.abs(rec.strikeRate - expectedSR);
        if (diff > this.srTolerance) {
          const reason = `L5_strike_rate_mismatch_expected_${expectedSR}_got_${rec.strikeRate}`;
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.strikeRate, { level: 5, passed: false, severity: 'uncertain', reason });
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.runs, { level: 5, passed: false, severity: 'uncertain', reason });
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.balls, { level: 5, passed: false, severity: 'uncertain', reason });
          warnings.push({
            level: 5,
            code: 'strike_rate_inconsistent',
            player: rec.player,
            runs: rec.runs,
            balls: rec.balls,
            extractedSR: rec.strikeRate,
            expectedSR,
          });
        }
      }
    }
  }

  _validateBowlingRecord(rec, warnings) {
    const f = rec.fields || {};

    const nameCheck = validatePlayerNameText(rec.player);
    if (!nameCheck.valid) {
      this.confidenceEngine.applyDomainAndCrossFieldResult(f.player, {
        level: 4,
        passed: false,
        severity: 'invalid',
        reason: `L4_${nameCheck.reason}`,
      });
      warnings.push({ level: 4, code: nameCheck.reason, recordType: 'bowling', order: rec.order, rawText: f.player?.rawText });
    }

    if (rec.overs !== null && !isValidBowlingOverNotation(String(rec.overs))) {
      this.confidenceEngine.applyDomainAndCrossFieldResult(f.overs, {
        level: 4,
        passed: false,
        severity: 'invalid',
        reason: `L4_invalid_cricket_over_notation_${rec.overs}`,
      });
      warnings.push({
        level: 4,
        code: 'invalid_bowling_over_notation',
        player: rec.player,
        overs: rec.overs,
        rawText: f.overs?.rawText,
      });
    }

    for (const key of ['maidens', 'runs', 'wickets', 'wides', 'noBalls']) {
      const val = rec[key];
      if (val !== null && !isNonNegativeInteger(val)) {
        this.confidenceEngine.applyDomainAndCrossFieldResult(f[key], {
          level: 4,
          passed: false,
          severity: 'invalid',
          reason: `L4_invalid_non_negative_integer_${key}`,
        });
      }
    }

    if (isValidBowlingOverNotation(rec.overs) && isNonNegativeInteger(rec.maidens)) {
      const completedOvers = Math.floor(Number(rec.overs));
      if (rec.maidens > completedOvers) {
        this.confidenceEngine.applyDomainAndCrossFieldResult(f.maidens, {
          level: 4,
          passed: false,
          severity: 'uncertain',
          reason: `L4_maidens_${rec.maidens}_exceed_completed_overs_${completedOvers}`,
        });
      }
    }

    if (isNonNegativeInteger(rec.wickets) && rec.wickets > 10) {
      this.confidenceEngine.applyDomainAndCrossFieldResult(f.wickets, {
        level: 4,
        passed: false,
        severity: 'invalid',
        reason: `L4_wickets_${rec.wickets}_exceeds_max_10`,
      });
    }

    if (isValidBowlingOverNotation(rec.overs) && isNonNegativeInteger(rec.runs) && isValidNumericValue(rec.economy)) {
      const expectedER = computeEconomyRate(rec.runs, rec.overs);
      if (expectedER !== null) {
        const diff = Math.abs(rec.economy - expectedER);
        if (diff > this.erTolerance) {
          const reason = `L5_economy_mismatch_expected_${expectedER}_got_${rec.economy}`;
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.economy, { level: 5, passed: false, severity: 'uncertain', reason });
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.overs, { level: 5, passed: false, severity: 'uncertain', reason });
          this.confidenceEngine.applyDomainAndCrossFieldResult(f.runs, { level: 5, passed: false, severity: 'uncertain', reason });
          warnings.push({
            level: 5,
            code: 'economy_inconsistent',
            player: rec.player,
            overs: rec.overs,
            runs: rec.runs,
            extractedER: rec.economy,
            expectedER,
          });
        }
      }
    }
  }
}
