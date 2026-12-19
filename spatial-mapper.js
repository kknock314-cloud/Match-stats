/**
 * Spatial Row & Column Association Engine (HIGHEST PRIORITY COMPONENT)
 * Validates BOTH vertical row membership AND horizontal column membership.
 */

import {
  horizontalOverlapRatio,
  verticalOverlapRatio,
  unionBBoxes,
  normalizeBBox,
} from './geometry.js';

export class SpatialMapper {
  constructor(config = {}) {
    this.minColOverlapRatio = config.tolerances?.columnOverlapMinRatio ?? 0.25;
    this.colEdgePaddingNorm = config.tolerances?.columnEdgePadding ?? 0.018;
  }

  mapRowTokensToColumns(rowLine, columnModel, imageWidth, imageHeight) {
    const cells = {};
    const conflicts = [];
    const unclassifiedTokens = [];
    const chevronTokensFiltered = [];

    for (const key of columnModel.orderedKeys) {
      cells[key] = {
        columnKey: key,
        dataType: columnModel.columns[key].dataType,
        tokens: [],
        text: '',
        rawText: '',
        confidence: 0,
        bbox: null,
        normalizedBBox: null,
        spatialValid: true,
        spatialReasons: [],
      };
    }

    const rowBounds = rowLine.bbox;
    const padPx = Math.round(imageWidth * this.colEdgePaddingNorm);
    const chevronCutoffPx = columnModel.rightChevronCutoffX;
    const orderedTokens = [...rowLine.tokens].sort((a, b) => a.bbox.x - b.bbox.x);

    for (const token of orderedTokens) {
      if (
        (token.bbox.x >= chevronCutoffPx - 2 && /^[vV><^/\\|]{1,2}$/.test(token.text.trim())) ||
        token.centerX > chevronCutoffPx + padPx
      ) {
        chevronTokensFiltered.push(token);
        continue;
      }

      const vOverlap = verticalOverlapRatio(token.bbox, rowBounds);
      const yDist = Math.abs(token.centerY - rowLine.centerY);
      const maxVerticalDrift = Math.max(rowBounds.height * 0.7, 14);
      if (vOverlap < 0.20 && yDist > maxVerticalDrift) {
        unclassifiedTokens.push({ ...token, reason: 'failed_row_vertical_membership' });
        continue;
      }

      const candidates = [];
      for (const key of columnModel.orderedKeys) {
        const col = columnModel.columns[key];
        const colBox = { x: col.xMin, y: rowBounds.y, width: col.width, height: rowBounds.height };
        const overlap = horizontalOverlapRatio(token.bbox, colBox);
        const insideStrict = token.centerX >= col.xMin && token.centerX <= col.xMax;
        const insidePadded = token.centerX >= col.xMin - padPx && token.centerX <= col.xMax + padPx;

        if (insideStrict || (insidePadded && overlap >= this.minColOverlapRatio)) {
          candidates.push({
            key,
            col,
            overlap,
            insideStrict,
            distToCenter: Math.abs(token.centerX - (col.xMin + col.xMax) / 2),
          });
        }
      }

      if (candidates.length === 0) {
        unclassifiedTokens.push({ ...token, reason: 'outside_all_column_boundaries' });
        continue;
      }

      candidates.sort((a, b) => {
        if (a.insideStrict !== b.insideStrict) return a.insideStrict ? -1 : 1;
        if (Math.abs(b.overlap - a.overlap) > 0.08) return b.overlap - a.overlap;
        return a.distToCenter - b.distToCenter;
      });

      const best = candidates[0];

      const spannedCols = candidates.filter((c) => c.overlap >= 0.35);
      if (spannedCols.length > 1 && best.col.dataType !== 'text' && token.bbox.width > best.col.width * 1.15) {
        const subParts = token.text.trim().split(/\s+/);
        if (subParts.length === spannedCols.length) {
          const sortedSpan = [...spannedCols].sort((a, b) => a.col.xMin - b.col.xMin);
          const partWidth = token.bbox.width / subParts.length;
          for (let i = 0; i < sortedSpan.length; i++) {
            const subBox = {
              x: Math.round(token.bbox.x + i * partWidth),
              y: token.bbox.y,
              width: Math.max(1, Math.round(partWidth)),
              height: token.bbox.height,
            };
            cells[sortedSpan[i].key].tokens.push({
              ...token,
              text: subParts[i],
              rawText: token.rawText,
              bbox: subBox,
              centerX: subBox.x + subBox.width / 2,
              splitFromMergedToken: true,
            });
            cells[sortedSpan[i].key].spatialReasons.push('split_from_multi_column_span');
          }
          continue;
        }

        conflicts.push({
          token,
          assignedColumn: best.key,
          spannedColumns: spannedCols.map((s) => s.key),
          reason: 'token_spans_multiple_numeric_columns',
        });
        cells[best.key].spatialValid = false;
        cells[best.key].spatialReasons.push('token_spans_multiple_numeric_columns');
      }

      if (
        best.key === 'player' &&
        /^[0-9]+(\.[0-9]+)?$/.test(token.text.trim()) &&
        token.normalizedCenterX > (columnModel.columns.player.normalized.xMax - 0.04)
      ) {
        unclassifiedTokens.push({ ...token, reason: 'numeric_token_blocked_from_player_column' });
        continue;
      }

      cells[best.key].tokens.push(token);
    }

    for (const key of columnModel.orderedKeys) {
      const cell = cells[key];
      if (cell.tokens.length === 0) continue;

      cell.tokens.sort((a, b) => a.bbox.x - b.bbox.x);
      cell.text = cell.tokens.map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim();
      cell.rawText = cell.tokens.map((t) => t.rawText ?? t.text).join(' ').trim();
      cell.confidence = Number(
        (cell.tokens.reduce((acc, t) => acc + (t.confidence || 0), 0) / cell.tokens.length).toFixed(2)
      );
      cell.bbox = unionBBoxes(cell.tokens.map((t) => t.bbox));
      cell.normalizedBBox = normalizeBBox(cell.bbox, imageWidth, imageHeight);

      if (cell.dataType !== 'text' && cell.dataType !== 'numericOverScore' && cell.tokens.length > 1) {
        const merged = cell.tokens.map((t) => t.text).join('');
        if (/^\d+\.\d+$/.test(merged)) {
          cell.text = merged;
          cell.spatialReasons.push('joined_adjacent_decimal_fragments');
        } else {
          cell.spatialValid = false;
          cell.spatialReasons.push('multiple_tokens_in_single_numeric_cell');
          conflicts.push({ column: key, tokens: cell.tokens, reason: 'multiple_tokens_in_single_numeric_cell' });
        }
      }
    }

    return { cells, conflicts, unclassifiedTokens, chevronTokensFiltered };
  }
}
