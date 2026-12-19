/**
 * Computer Vision & Geometry-First Layout Detector
 */

import { normalizeBBox, isVerticallyClipped } from './geometry.js';

export class LayoutDetector {
  constructor(cvBackend, colourDetector, config = {}) {
    this.cv = cvBackend;
    this.colourDetector = colourDetector;
    this.config = config;
  }

  detectGeometry(frame, analysis, profile = null) {
    const { width, height } = frame;
    const profiles = this.cv.computeRowProfiles(frame);
    const chromeBottomY = this._detectChromeBoundary(profiles, width, height, analysis, profile);
    const dividers = this.cv.detectHorizontalDividers(profiles, width, height, {
      startNormY: chromeBottomY / height,
      endNormY: 0.985,
      minGapNorm: 0.018,
    });
    const rawBands = this._buildVerticalBands(dividers, chromeBottomY, height, width, frame, analysis);
    const chevronCutoffX = Math.round(width * (profile?.rightChevronCutoffX ?? this.config.rightChevronCutoffX ?? 0.942));
    const tableBBox = {
      x: Math.round(width * 0.02),
      y: chromeBottomY,
      width: Math.max(1, chevronCutoffX - Math.round(width * 0.02)),
      height: Math.max(1, height - chromeBottomY - Math.round(height * 0.015)),
    };

    return {
      imageDimensions: { width, height },
      chromeRegion: {
        bbox: { x: 0, y: 0, width, height: chromeBottomY },
        normalizedBBox: normalizeBBox({ x: 0, y: 0, width, height: chromeBottomY }, width, height),
      },
      overlayMask: analysis.moveToTopOverlay?.detected ? analysis.moveToTopOverlay.normalizedBBox : null,
      tableRegion: {
        bbox: tableBBox,
        normalizedBBox: normalizeBBox(tableBBox, width, height),
        rightChevronCutoffX: chevronCutoffX,
        normalizedChevronCutoffX: Number((chevronCutoffX / width).toFixed(4)),
      },
      dividers: dividers.map((d) => ({
        y: d.y,
        normalizedY: Number((d.y / height).toFixed(5)),
        strength: Number(d.strength.toFixed(2)),
        kind: d.kind,
      })),
      bands: rawBands,
    };
  }

  classifyScreenshotType(sections) {
    const activeTypes = new Set(sections.map((s) => s.type));
    const hasBatting = activeTypes.has('batting') && sections.some((s) => s.type === 'batting' && s.rowCount > 0);
    const hasBowling = activeTypes.has('bowling') && sections.some((s) => s.type === 'bowling' && s.rowCount > 0);
    const hasFoW = activeTypes.has('fall_of_wickets');
    const hasPowerplay = activeTypes.has('powerplay');
    const hasPartnerships = activeTypes.has('partnerships');
    const hasPoll = activeTypes.has('fan_poll');

    if (hasBatting && hasBowling) return 'mixed_scorecard';
    if (hasBatting) return 'batting_scorecard';
    if (hasBowling && hasFoW) return 'bowling_and_fow_scorecard';
    if (hasBowling) return 'bowling_scorecard';
    if (hasFoW || hasPowerplay || hasPartnerships) return 'fall_of_wickets_partnerships';
    if (hasPoll || activeTypes.has('innings_header')) return 'match_summary_poll';
    return 'unknown';
  }

  classifySectionHeaderText(lineText, bandMeta = {}) {
    const clean = String(lineText || '').replace(/\s+/g, ' ').trim();
    const lower = clean.toLowerCase();

    if (/^batter\b/.test(lower) && (/\br\b/.test(lower) || /\bsr\b/.test(lower) || /\b4s\b/.test(lower))) {
      return { type: 'batting', role: 'section_header', matchedPattern: 'batter_header' };
    }
    if (/^bowler\b/.test(lower) && (/\bo\b/.test(lower) || /\ber\b/.test(lower) || /\bw\b/.test(lower))) {
      return { type: 'bowling', role: 'section_header', matchedPattern: 'bowler_header' };
    }
    if (/^fall\s*of\s*wickets?\b/.test(lower)) {
      return { type: 'fall_of_wickets', role: 'section_header', matchedPattern: 'fow_header' };
    }
    if (/^powerplay\b/.test(lower)) {
      return { type: 'powerplay', role: 'section_header', matchedPattern: 'powerplay_header' };
    }
    if (/^partnerships?\b/.test(lower)) {
      return { type: 'partnerships', role: 'section_header', matchedPattern: 'partnerships_header' };
    }
    if (/cricbuzz\s*fan\s*poll|who\s+will\s+win|votes\s*\./i.test(lower)) {
      return { type: 'fan_poll', role: 'section_header', matchedPattern: 'fan_poll_header' };
    }
    if (/^extras\b/.test(lower)) {
      return { type: 'extras', role: 'summary_row', matchedPattern: 'extras_row' };
    }
    if (/^total\b/.test(lower)) {
      return { type: 'total', role: 'summary_row', matchedPattern: 'total_row' };
    }
    if (/^did\s*not\s*bat\b/.test(lower)) {
      return { type: 'did_not_bat', role: 'summary_header', matchedPattern: 'dnb_header' };
    }
    if (/\b\d{1,3}\s*[-\/]\s*\d{1,2}\s*\(\s*\d{1,3}(?:\.\d)?\s*\)/.test(clean) && !/^total\b/i.test(clean)) {
      return { type: 'innings_header', role: 'innings_accordion', matchedPattern: 'innings_score_header' };
    }
    if (/won\s+by|match\s+tied|no\s+result|target\s+\d+|dls\s+method/i.test(lower) && (bandMeta.normalizedY ?? 1) < 0.25) {
      return { type: 'match_banner', role: 'banner', matchedPattern: 'match_result_banner' };
    }
    return null;
  }

  _detectChromeBoundary(profiles, width, height, analysis, profile) {
    const defaultNorm = profile?.chromeBottomNormY ?? this.config.chromeTopMaxY ?? 0.145;
    if (!analysis.isPortraitMobile) {
      return Math.round(height * 0.01);
    }

    const { rowMean } = profiles;
    const minY = Math.floor(height * 0.11);
    const maxY = Math.floor(height * 0.175);
    let bestY = Math.round(height * defaultNorm);
    let bestStep = 0;

    for (let y = minY; y < maxY; y++) {
      const step = Math.abs(rowMean[y + 2] - rowMean[y - 2]);
      if (step > bestStep && step >= 8) {
        bestStep = step;
        bestY = y;
      }
    }
    return bestY;
  }

  _buildVerticalBands(dividers, startY, height, width, frame, analysis) {
    const boundaries = [startY, ...dividers.map((d) => d.y), Math.round(height * 0.985)];
    const unique = [];
    for (const y of boundaries) {
      if (unique.length === 0 || y - unique[unique.length - 1] >= Math.max(10, Math.round(height * 0.014))) {
        unique.push(y);
      }
    }

    const bands = [];
    for (let i = 0; i < unique.length - 1; i++) {
      const y0 = unique[i];
      const y1 = unique[i + 1];
      const h = y1 - y0;
      if (h < Math.max(10, Math.round(height * 0.014))) continue;

      const bbox = { x: 0, y: y0, width, height: h };
      const norm = normalizeBBox(bbox, width, height);
      const colorProfile = this.colourDetector.classifyBandBackground(frame, y0, y1, analysis.palette);
      const clipInfo = isVerticallyClipped(bbox, height, this.config.tolerances?.edgeClipMarginY ?? 0.012);

      let geometricRowHint = 'single_line_row';
      if (norm.normalizedHeight >= 0.053 && norm.normalizedHeight <= 0.085 && colorProfile.hasBlueText) {
        geometricRowHint = 'two_line_batting_row';
      } else if (norm.normalizedHeight > 0.085) {
        geometricRowHint = 'multi_row_block';
      } else if (colorProfile.bandStyle === 'deep_header_band') {
        geometricRowHint = 'innings_header_candidate';
      } else if (colorProfile.bandStyle === 'section_subheader_band') {
        geometricRowHint = 'section_header_candidate';
      }

      bands.push({
        index: bands.length,
        bbox,
        normalizedBBox: norm,
        colorProfile,
        geometricRowHint,
        clippedTop: clipInfo.clippedTop,
        clippedBottom: clipInfo.clippedBottom,
      });
    }
    return bands;
  }
}
