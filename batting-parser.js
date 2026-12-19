/**
 * Batting Scorecard Parser
 * Strict Batting schema; never mixes bowling stats or invents missing values.
 */

import { classifyDismissalStatus } from './cricket-rules.js';

export class BattingParser {
  constructor(textNormalizer, confidenceEngine) {
    this.normalizer = textNormalizer;
    this.confidenceEngine = confidenceEngine;
  }

  parseRows(mappedRows, { imageWidth, imageHeight, inningsTeam = null }) {
    const records = [];
    const warnings = [];
    const unclassifiedTokens = [];

    for (let idx = 0; idx < mappedRows.length; idx++) {
      const row = mappedRows[idx];
      const { cells, conflicts, unclassifiedTokens: rowUnclassified } = row.spatial;
      if (rowUnclassified?.length) unclassifiedTokens.push(...rowUnclassified);

      const rawName = cells.player?.text || '';
      if (/^(extras|total|did\s*not\s*bat|batter|bowler|fall\s*of\s*wickets?)$/i.test(rawName.trim())) {
        warnings.push({ code: 'skipped_non_player_row_in_batting', rowIndex: idx, rawText: rawName });
        continue;
      }

      const nameNorm = this.normalizer.normalizePlayerName(rawName, {
        substituteArrowDetected: Boolean(row.substituteArrowDetected),
      });

      const rawDismissal = row.dismissalLine?.text || '';
      const dismissalNorm = this.normalizer.normalizeDismissal(rawDismissal);
      const dismissalStatus = classifyDismissalStatus(dismissalNorm.value);

      const runsNorm = this.normalizer.normalizeInteger(cells.runs?.text || '', 'runs');
      const ballsNorm = this.normalizer.normalizeInteger(cells.balls?.text || '', 'balls');
      const foursNorm = this.normalizer.normalizeInteger(cells.fours?.text || '', 'fours');
      const sixesNorm = this.normalizer.normalizeInteger(cells.sixes?.text || '', 'sixes');
      const srNorm = this.normalizer.normalizeDecimal(cells.strikeRate?.text || '', 'strikeRate');

      const fields = {
        player: this.confidenceEngine.evaluateFieldBase(
          {
            value: nameNorm.value,
            rawText: cells.player?.rawText || rawName,
            confidence: cells.player?.confidence || 0,
            bbox: cells.player?.bbox || null,
            normalizedBBox: cells.player?.normalizedBBox || null,
            colorMeta: cells.player?.tokens?.[0]?.colorMeta || null,
          },
          {
            imageWidth,
            imageHeight,
            fieldKind: 'name',
            spatialValid: cells.player?.spatialValid !== false,
            spatialReasons: [
              ...(cells.player?.spatialReasons || []),
              ...(nameNorm.hasMergedDigits ? ['merged_digits_detected_in_player_name'] : []),
            ],
          }
        ),
        dismissal: this.confidenceEngine.evaluateFieldBase(
          {
            value: dismissalNorm.value,
            rawText: row.dismissalLine?.text || '',
            confidence: row.dismissalLine
              ? Number(
                  (
                    row.dismissalLine.tokens.reduce((a, t) => a + (t.confidence || 0), 0) /
                    Math.max(1, row.dismissalLine.tokens.length)
                  ).toFixed(2)
                )
              : 0,
            bbox: row.dismissalLine?.bbox || null,
            normalizedBBox: row.dismissalLine?.normalizedBBox || null,
          },
          { imageWidth, imageHeight, fieldKind: 'name', spatialValid: true, spatialReasons: [] }
        ),
        runs: this._buildNumericField(cells.runs, runsNorm, imageWidth, imageHeight),
        balls: this._buildNumericField(cells.balls, ballsNorm, imageWidth, imageHeight),
        fours: this._buildNumericField(cells.fours, foursNorm, imageWidth, imageHeight),
        sixes: this._buildNumericField(cells.sixes, sixesNorm, imageWidth, imageHeight),
        strikeRate: this._buildNumericField(cells.strikeRate, srNorm, imageWidth, imageHeight),
      };

      if (conflicts?.length) {
        warnings.push({
          code: 'batting_row_spatial_conflict',
          player: nameNorm.value,
          rowIndex: idx,
          conflictsCount: conflicts.length,
        });
      }

      records.push({
        recordType: 'batting',
        order: records.length + 1,
        inningsTeam,
        player: nameNorm.value,
        dismissal: dismissalNorm.value,
        runs: runsNorm.value,
        balls: ballsNorm.value,
        fours: foursNorm.value,
        sixes: sixesNorm.value,
        strikeRate: srNorm.value,
        roleTag: nameNorm.roleTag,
        isSubstitute: nameNorm.isSubstitute,
        dismissalStatus,
        rowBBox: row.combinedBBox || row.primaryLine.bbox,
        fields,
      });
    }

    return { records, warnings, unclassifiedTokens };
  }

  _buildNumericField(cell, norm, imageWidth, imageHeight) {
    const extraReasons = [];
    if (!norm.validSyntax && norm.reason) extraReasons.push(norm.reason);
    const evaluated = this.confidenceEngine.evaluateFieldBase(
      {
        value: norm.value,
        rawText: cell?.rawText || '',
        confidence: cell?.confidence || 0,
        bbox: cell?.bbox || null,
        normalizedBBox: cell?.normalizedBBox || null,
        correctionsApplied: norm.correctionsApplied || [],
      },
      {
        imageWidth,
        imageHeight,
        fieldKind: 'numeric',
        spatialValid: cell?.spatialValid !== false && norm.validSyntax,
        spatialReasons: [...(cell?.spatialReasons || []), ...extraReasons],
      }
    );
    if (!norm.validSyntax) evaluated.validationStatus = 'invalid';
    return evaluated;
  }
}
