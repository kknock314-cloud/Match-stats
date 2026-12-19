/**
 * Column Detector
 * Computes normalized & pixel column boundaries dynamically from header anchors
 * and IndexedDB layout profiles with section-aware right chevron exclusion.
 */

import { clamp } from './geometry.js';

const HEADER_ALIAS_MAP = {
  batting: {
    player: ['batter', 'batsman', 'batters'],
    runs: ['r', 'runs'],
    balls: ['b', 'balls'],
    fours: ['4s', '4', '45'],
    sixes: ['6s', '6', '65'],
    strikeRate: ['sr', 's/r', 'strike'],
  },
  bowling: {
    player: ['bowler', 'bowlers'],
    overs: ['o', 'ov', 'overs', '0'],
    maidens: ['m', 'mdn'],
    runs: ['r', 'runs'],
    wickets: ['w', 'wkts', 'wkt'],
    economy: ['er', 'econ', 'eco'],
    wides: ['wd', 'wides'],
    noBalls: ['nb', 'noballs'],
  },
  fall_of_wickets: {
    player: ['fall', 'wickets', 'batter'],
    score: ['score'],
    over: ['over', 'overs'],
  },
  powerplay: {
    type: ['powerplay', 'powerplays'],
    over: ['over', 'overs'],
    runs: ['runs', 'r'],
  },
};

export class ColumnDetector {
  constructor(config = {}) {
    this.edgePadding = config.tolerances?.columnEdgePadding ?? 0.018;
    this.rightChevronCutoffX = config.rightChevronCutoffX ?? 0.942;
  }

  detectColumns(sectionType, headerLine, imageWidth, profile) {
    const sectionProfile = profile?.sections?.[sectionType] || null;
    const profileCols = sectionProfile?.columns || null;
    const cutoffNormX =
      sectionProfile?.rightChevronCutoffX ??
      profile?.rightChevronCutoffX ??
      this.rightChevronCutoffX;

    const headerAnchors = headerLine ? this._matchHeaderAnchors(sectionType, headerLine) : {};
    const matchedAnchorCount = Object.keys(headerAnchors).length;

    let normalizedColumns = {};
    if (matchedAnchorCount >= 3 && profileCols) {
      normalizedColumns = this._buildColumnsFromAnchors(headerAnchors, profileCols, cutoffNormX);
    } else if (profileCols) {
      normalizedColumns = JSON.parse(JSON.stringify(profileCols));
    } else {
      normalizedColumns = this._fallbackColumns(sectionType, cutoffNormX);
    }

    const orderedKeys = Object.keys(normalizedColumns).sort(
      (a, b) => normalizedColumns[a].xMin - normalizedColumns[b].xMin
    );

    const columns = {};
    for (let i = 0; i < orderedKeys.length; i++) {
      const key = orderedKeys[i];
      const spec = normalizedColumns[key];
      let xMinNorm = clamp(spec.xMin, 0, cutoffNormX);
      let xMaxNorm = clamp(spec.xMax, xMinNorm + 0.02, key === 'player' ? 0.58 : Math.max(cutoffNormX, spec.xMax));

      if (i > 0) {
        const prevKey = orderedKeys[i - 1];
        const prevMax = columns[prevKey].normalized.xMax;
        if (xMinNorm < prevMax) {
          const mid = Number(((prevMax + xMinNorm) / 2).toFixed(4));
          columns[prevKey].normalized.xMax = mid;
          columns[prevKey].xMax = Math.round(mid * imageWidth);
          columns[prevKey].width = Math.max(1, columns[prevKey].xMax - columns[prevKey].xMin);
          xMinNorm = mid;
        }
      }

      const xMin = Math.round(xMinNorm * imageWidth);
      const xMax = Math.round(xMaxNorm * imageWidth);
      columns[key] = {
        key,
        dataType: spec.dataType || (key === 'player' || key === 'type' ? 'text' : 'numeric'),
        anchorSource: headerAnchors[key] ? 'detected_header' : 'layout_profile',
        normalized: {
          xMin: Number(xMinNorm.toFixed(4)),
          xMax: Number(xMaxNorm.toFixed(4)),
          center: Number(((xMinNorm + xMaxNorm) / 2).toFixed(4)),
        },
        xMin,
        xMax,
        x: xMin,
        width: Math.max(1, xMax - xMin),
      };
    }

    return {
      sectionType,
      source: matchedAnchorCount >= 3 ? 'header_calibrated' : 'profile_default',
      matchedAnchorCount,
      rightChevronCutoffX: Math.round(cutoffNormX * imageWidth),
      normalizedChevronCutoffX: cutoffNormX,
      orderedKeys,
      columns,
    };
  }

  _matchHeaderAnchors(sectionType, headerLine) {
    const aliasTable = HEADER_ALIAS_MAP[sectionType];
    if (!aliasTable || !headerLine?.tokens) return {};

    const anchors = {};
    const tokens = [...headerLine.tokens].sort((a, b) => a.bbox.x - b.bbox.x);

    for (const token of tokens) {
      const clean = token.text.toLowerCase().replace(/[^a-z0-9/]/g, '');
      if (!clean) continue;

      for (const [colKey, aliases] of Object.entries(aliasTable)) {
        if (anchors[colKey]) continue;
        if (colKey !== 'player' && colKey !== 'type' && token.normalizedCenterX < 0.42) continue;
        if (aliases.includes(clean)) {
          anchors[colKey] = {
            centerNormX: token.normalizedCenterX,
            xMinNorm: token.normalizedBBox.normalizedX,
            xMaxNorm: token.normalizedBBox.normalizedX + token.normalizedBBox.normalizedWidth,
            tokenText: token.text,
          };
          break;
        }
      }
    }
    return anchors;
  }

  _buildColumnsFromAnchors(anchors, profileCols, cutoffNormX) {
    const keys = Object.keys(profileCols);
    const centers = {};

    for (const key of keys) {
      if (anchors[key]) {
        centers[key] = anchors[key].centerNormX;
      } else {
        centers[key] = (profileCols[key].xMin + profileCols[key].xMax) / 2;
      }
    }

    const sortedKeys = [...keys].sort((a, b) => centers[a] - centers[b]);
    const built = {};

    for (let i = 0; i < sortedKeys.length; i++) {
      const key = sortedKeys[i];
      const nextKey = sortedKeys[i + 1];
      const prevKey = sortedKeys[i - 1];

      let xMin, xMax;
      if (i === 0) {
        xMin = 0.015;
        const nextCenter = centers[nextKey] ?? 0.52;
        xMax = Math.min(nextCenter - 0.042, profileCols[key].xMax + 0.03);
      } else {
        xMin = built[prevKey].xMax;
        xMax = nextKey ? (centers[key] + centers[nextKey]) / 2 : cutoffNormX;
      }

      built[key] = {
        xMin: Number(clamp(xMin, 0.01, cutoffNormX).toFixed(4)),
        xMax: Number(clamp(xMax, xMin + 0.03, cutoffNormX).toFixed(4)),
        dataType: profileCols[key].dataType,
      };
    }

    return built;
  }

  _fallbackColumns(sectionType, cutoffNormX) {
    if (sectionType === 'batting') {
      return {
        player: { xMin: 0.015, xMax: 0.468, dataType: 'text' },
        runs: { xMin: 0.468, xMax: 0.570, dataType: 'numericInt' },
        balls: { xMin: 0.570, xMax: 0.662, dataType: 'numericInt' },
        fours: { xMin: 0.662, xMax: 0.738, dataType: 'numericInt' },
        sixes: { xMin: 0.738, xMax: 0.812, dataType: 'numericInt' },
        strikeRate: { xMin: 0.812, xMax: 0.935, dataType: 'numericFloat' },
      };
    }
    if (sectionType === 'bowling') {
      return {
        player: { xMin: 0.015, xMax: 0.470, dataType: 'text' },
        overs: { xMin: 0.470, xMax: 0.575, dataType: 'numericFloat' },
        maidens: { xMin: 0.575, xMax: 0.665, dataType: 'numericInt' },
        runs: { xMin: 0.665, xMax: 0.762, dataType: 'numericInt' },
        wickets: { xMin: 0.762, xMax: 0.845, dataType: 'numericInt' },
        economy: { xMin: 0.845, xMax: Math.max(0.944, cutoffNormX), dataType: 'numericFloat' },
      };
    }
    return {
      player: { xMin: 0.015, xMax: 0.580, dataType: 'text' },
      score: { xMin: 0.580, xMax: 0.805, dataType: 'numericOverScore' },
      over: { xMin: 0.805, xMax: 0.965, dataType: 'numericFloat' },
    };
  }
}
