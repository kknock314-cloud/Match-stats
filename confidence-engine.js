/**
 * 5-Level Error Detection & Confidence Engine
 */

import { isVerticallyClipped } from './geometry.js';

export class ConfidenceEngine {
  constructor(config = {}) {
    this.thresholds = {
      high: config.confidenceThresholds?.high ?? 82,
      medium: config.confidenceThresholds?.medium ?? 62,
      uncertain: config.confidenceThresholds?.uncertain ?? 60,
      numericMin: config.confidenceThresholds?.numericMin ?? 68,
      nameMin: config.confidenceThresholds?.nameMin ?? 62,
    };
    this.edgeClipMarginY = config.tolerances?.edgeClipMarginY ?? 0.012;
  }

  evaluateFieldBase(field, { imageWidth, imageHeight, fieldKind = 'numeric', spatialValid = true, spatialReasons = [] }) {
    const reasons = [...spatialReasons];
    const conf = Number(field.confidence ?? 0);
    const minConf = fieldKind === 'name' ? this.thresholds.nameMin : this.thresholds.numericMin;

    if (field.value === null && (!field.rawText || field.rawText.trim() === '')) {
      return {
        ...field,
        validationStatus: 'not_present',
        levelScores: { l1Ocr: null, l2Geometry: null, l3Spatial: null, l4Domain: null, l5CrossField: null },
        reasons: [],
      };
    }

    const l1Score = conf;
    if (conf < minConf) {
      reasons.push(`L1_low_ocr_confidence_${conf.toFixed(1)}_below_${minConf}`);
    }

    let l2Score = 100;
    if (!field.bbox || field.bbox.width <= 0 || field.bbox.height <= 0) {
      l2Score = 40;
      reasons.push('L2_missing_or_degenerate_bbox');
    } else {
      const clip = isVerticallyClipped(field.bbox, imageHeight, this.edgeClipMarginY);
      if (clip.clipped) {
        l2Score -= 45;
        reasons.push(clip.clippedTop ? 'L2_vertically_clipped_top' : 'L2_vertically_clipped_bottom');
      }
      const normH = field.bbox.height / Math.max(1, imageHeight);
      if (normH < 0.005 || normH > 0.09) {
        l2Score -= 25;
        reasons.push('L2_abnormal_token_height');
      }
      if (fieldKind === 'numeric' && field.bbox.width / Math.max(1, field.bbox.height) > 8.5) {
        l2Score -= 20;
        reasons.push('L2_suspiciously_wide_numeric_bbox');
      }
    }

    const l3Score = spatialValid ? 100 : 45;
    if (!spatialValid && reasons.length === 0) {
      reasons.push('L3_spatial_association_conflict');
    }

    const combined = Math.round(l1Score * 0.45 + l2Score * 0.25 + l3Score * 0.30);
    const validationStatus = (reasons.length > 0 || combined < this.thresholds.uncertain) ? 'uncertain' : 'valid';

    return {
      ...field,
      validationStatus,
      levelScores: {
        l1Ocr: Number(l1Score.toFixed(1)),
        l2Geometry: l2Score,
        l3Spatial: l3Score,
        l4Domain: 100,
        l5CrossField: 100,
      },
      reasons,
    };
  }

  applyDomainAndCrossFieldResult(fieldObj, { level, passed, severity = 'uncertain', reason }) {
    if (!fieldObj) return;
    if (!fieldObj.reasons) fieldObj.reasons = [];
    if (!fieldObj.levelScores) {
      fieldObj.levelScores = { l1Ocr: 0, l2Geometry: 0, l3Spatial: 0, l4Domain: 100, l5CrossField: 100 };
    }

    if (!passed) {
      if (reason && !fieldObj.reasons.includes(reason)) {
        fieldObj.reasons.push(reason);
      }
      if (level === 4) {
        fieldObj.levelScores.l4Domain = severity === 'invalid' ? 0 : 45;
      } else if (level === 5) {
        fieldObj.levelScores.l5CrossField = severity === 'invalid' ? 20 : 50;
      }
      if (severity === 'invalid') {
        fieldObj.validationStatus = 'invalid';
      } else if (fieldObj.validationStatus !== 'invalid') {
        fieldObj.validationStatus = 'uncertain';
      }
    }
  }

  computeOverallConfidence(records, warnings = [], unclassifiedCount = 0) {
    if (!records || records.length === 0) {
      return warnings.length > 0 ? 50 : 75;
    }

    let scoreSum = 0;
    let fieldCount = 0;

    for (const rec of records) {
      const fields = rec.fields ? Object.values(rec.fields) : [];
      for (const f of fields) {
        if (!f || f.validationStatus === 'not_present') continue;
        const ls = f.levelScores || {};
        const base =
          (ls.l1Ocr ?? f.confidence ?? 70) * 0.35 +
          (ls.l2Geometry ?? 100) * 0.15 +
          (ls.l3Spatial ?? 100) * 0.20 +
          (ls.l4Domain ?? 100) * 0.15 +
          (ls.l5CrossField ?? 100) * 0.15;
        const penalty = f.validationStatus === 'invalid' ? 25 : f.validationStatus === 'uncertain' ? 12 : 0;
        scoreSum += Math.max(0, base - penalty);
        fieldCount++;
      }
    }

    if (fieldCount === 0) return 0;
    const avg = scoreSum / fieldCount;
    const warningPenalty = Math.min(18, warnings.length * 2.5);
    const unclassifiedPenalty = Math.min(10, unclassifiedCount * 0.8);
    return Number(Math.max(0, Math.min(100, avg - warningPenalty - unclassifiedPenalty)).toFixed(2));
  }
}
