/**
 * Row Detector
 * Clusters OCR tokens into horizontal text lines using adaptive vertical tolerances
 * and CV divider barriers, then pairs 2-line Cricbuzz batting entries with dismissals.
 */

import { median, unionBBoxes, normalizeBBox, verticalOverlapRatio } from './geometry.js';

export class RowDetector {
  constructor(config = {}) {
    this.mergeRatio = config.tolerances?.rowMergeRatio ?? 0.48;
  }

  clusterIntoLines(tokens, imageWidth, imageHeight, dividers = []) {
    if (!tokens || tokens.length === 0) return [];
    const validTokens = tokens.filter((t) => t && t.text && t.text.trim().length > 0);
    if (validTokens.length === 0) return [];

    const heights = validTokens.map((t) => t.bbox.height).filter((h) => h > 2);
    const medianHeight = Math.max(8, median(heights) || Math.round(imageHeight * 0.015));
    const maxCenterDelta = medianHeight * (0.55 + this.mergeRatio * 0.65);

    const dividerYs = dividers
      .map((d) => (typeof d === 'number' ? d : d.y))
      .filter((y) => Number.isFinite(y))
      .sort((a, b) => a - b);

    const sorted = [...validTokens].sort((a, b) => {
      if (Math.abs(a.centerY - b.centerY) <= medianHeight * 0.35) {
        return a.bbox.x - b.bbox.x;
      }
      return a.centerY - b.centerY;
    });

    const lines = [];
    for (const token of sorted) {
      let matchedLine = null;
      let bestScore = Infinity;

      for (const line of lines) {
        const yDiff = Math.abs(token.centerY - line.centerY);
        if (yDiff > maxCenterDelta) continue;
        if (this._separatedByDivider(line.centerY, token.centerY, dividerYs)) continue;

        const vOverlap = verticalOverlapRatio(token.bbox, line.bbox);
        if (vOverlap >= 0.22 || yDiff <= medianHeight * 0.55) {
          if (yDiff < bestScore) {
            bestScore = yDiff;
            matchedLine = line;
          }
        }
      }

      if (matchedLine) {
        matchedLine.tokens.push(token);
        matchedLine.bbox = unionBBoxes(matchedLine.tokens.map((t) => t.bbox));
        matchedLine.centerY = Number((matchedLine.bbox.y + matchedLine.bbox.height / 2).toFixed(2));
      } else {
        lines.push({
          tokens: [token],
          bbox: { ...token.bbox },
          centerY: token.centerY,
        });
      }
    }

    lines.sort((a, b) => a.centerY - b.centerY);
    return lines.map((line, index) => {
      line.tokens.sort((a, b) => a.bbox.x - b.bbox.x);
      const norm = normalizeBBox(line.bbox, imageWidth, imageHeight);
      const rawLineText = line.tokens.map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim();
      const hasBlueLeftToken = line.tokens.some(
        (t) => t.normalizedCenterX < 0.48 && t.colorMeta?.isBluePlayerLink
      );
      return {
        lineIndex: index,
        tokens: line.tokens,
        text: rawLineText,
        bbox: line.bbox,
        normalizedBBox: norm,
        centerY: line.centerY,
        normalizedCenterY: Number((line.centerY / Math.max(1, imageHeight)).toFixed(6)),
        medianTokenHeight: Number(medianHeight.toFixed(2)),
        hasBlueLeftToken,
      };
    });
  }

  estimateRowPitch(lines) {
    if (!lines || lines.length < 2) return 0;
    const gaps = [];
    for (let i = 1; i < lines.length; i++) {
      const gap = lines[i].centerY - lines[i - 1].centerY;
      if (gap > 6) gaps.push(gap);
    }
    return Number(median(gaps).toFixed(2));
  }

  groupBattingLines(sectionLines, imageHeight, dividers = []) {
    const grouped = [];
    const orphanDismissals = [];
    const dividerYs = dividers.map((d) => (typeof d === 'number' ? d : d.y));
    const maxSubLineGap = Math.max(24, imageHeight * 0.042);

    for (let i = 0; i < sectionLines.length; i++) {
      const line = sectionLines[i];
      const hasRightStats = line.tokens.some((t) => t.normalizedCenterX >= 0.46 && /[0-9]/.test(t.text));
      const looksDismissalOnly = !hasRightStats && this._looksLikeDismissalLine(line.text);

      if (looksDismissalOnly) {
        const prev = grouped[grouped.length - 1];
        if (
          prev &&
          !prev.dismissalLine &&
          line.centerY - prev.primaryLine.centerY <= maxSubLineGap &&
          !this._separatedByDivider(prev.primaryLine.centerY, line.centerY, dividerYs)
        ) {
          prev.dismissalLine = line;
          prev.combinedBBox = unionBBoxes([prev.primaryLine.bbox, line.bbox]);
        } else {
          orphanDismissals.push(line);
        }
      } else {
        grouped.push({
          rowIndex: grouped.length,
          primaryLine: line,
          dismissalLine: null,
          combinedBBox: { ...line.bbox },
        });
      }
    }

    return { rows: grouped, orphanDismissals };
  }

  _looksLikeDismissalLine(text) {
    const clean = String(text || '').trim().toLowerCase();
    if (!clean) return false;
    return (
      /^not\s*out\b/.test(clean) ||
      /^c\s+.+\bb\s+/.test(clean) ||
      /^c\s*&\s*b\s+/.test(clean) ||
      /^b\s+[a-z]/.test(clean) ||
      /^lbw\b/.test(clean) ||
      /^st\s+.+\bb\s+/.test(clean) ||
      /^run\s*out\b/.test(clean) ||
      /^retired\s*(hurt|out|not\s*out)?\b/.test(clean) ||
      /^hit\s*wicket\b/.test(clean) ||
      /^absent\s*hurt\b/.test(clean) ||
      /^obstructing\b/.test(clean)
    );
  }

  _separatedByDivider(y1, y2, dividerYs) {
    if (!dividerYs || dividerYs.length === 0) return false;
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    for (const dy of dividerYs) {
      if (dy > minY + 3 && dy < maxY - 3) return true;
    }
    return false;
  }
}
