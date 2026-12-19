/**
 * Bowling Scorecard Parser
 * Strict Bowling schema; missing columns (e.g. wides, noBalls) ALWAYS stay null.
 */

export class BowlingParser {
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
      if (/^(bowler|batter|extras|total|did\s*not\s*bat|fall\s*of\s*wickets?|powerplay)$/i.test(rawName.trim())) {
        warnings.push({ code: 'skipped_non_player_row_in_bowling', rowIndex: idx, rawText: rawName });
        continue;
      }

      const nameNorm = this.normalizer.normalizePlayerName(rawName, {
        substituteArrowDetected: Boolean(row.substituteArrowDetected),
      });

      const oversNorm = this.normalizer.normalizeDecimal(cells.overs?.text || '', 'overs');
      const maidensNorm = this.normalizer.normalizeInteger(cells.maidens?.text || '', 'maidens');
      const runsNorm = this.normalizer.normalizeInteger(cells.runs?.text || '', 'runs');
      const wicketsNorm = this.normalizer.normalizeInteger(cells.wickets?.text || '', 'wickets');
      const economyNorm = this.normalizer.normalizeDecimal(cells.economy?.text || '', 'economy');

      const widesNorm = cells.wides?.text
        ? this.normalizer.normalizeInteger(cells.wides.text, 'wides')
        : { value: null, rawText: '', correctionsApplied: [], validSyntax: true };
      const noBallsNorm = cells.noBalls?.text
        ? this.normalizer.normalizeInteger(cells.noBalls.text, 'noBalls')
        : { value: null, rawText: '', correctionsApplied: [], validSyntax: true };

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
              ...(nameNorm.hasMergedDigits ? ['merged_digits_detected_in_bowler_name'] : []),
            ],
          }
        ),
        overs: this._buildNumericField(cells.overs, oversNorm, imageWidth, imageHeight),
        maidens: this._buildNumericField(cells.maidens, maidensNorm, imageWidth, imageHeight),
        runs: this._buildNumericField(cells.runs, runsNorm, imageWidth, imageHeight),
        wickets: this._buildNumericField(cells.wickets, wicketsNorm, imageWidth, imageHeight),
        economy: this._buildNumericField(cells.economy, economyNorm, imageWidth, imageHeight),
        wides: this._buildNumericField(cells.wides, widesNorm, imageWidth, imageHeight),
        noBalls: this._buildNumericField(cells.noBalls, noBallsNorm, imageWidth, imageHeight),
      };

      if (conflicts?.length) {
        warnings.push({
          code: 'bowling_row_spatial_conflict',
          player: nameNorm.value,
          rowIndex: idx,
          conflictsCount: conflicts.length,
        });
      }

      records.push({
        recordType: 'bowling',
        order: records.length + 1,
        inningsTeam,
        player: nameNorm.value,
        overs: oversNorm.value,
        maidens: maidensNorm.value,
        runs: runsNorm.value,
        wickets: wicketsNorm.value,
        economy: economyNorm.value,
        wides: widesNorm.value,
        noBalls: noBallsNorm.value,
        rowBBox: row.primaryLine.bbox,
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
