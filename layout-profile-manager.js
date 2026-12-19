/**
 * Adaptive Layout Profile Manager
 * Persists layout profiles in IndexedDB, matches incoming screenshots, and adaptively learns new layouts.
 */

import { DEFAULT_LAYOUT_PROFILES } from './default-profiles.js';

export class LayoutProfileManager {
  constructor(dbManager) {
    this.db = dbManager;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    await this.db.open();
    const existing = await this.db.getAllProfiles();
    if (!existing || existing.length === 0) {
      for (const profile of DEFAULT_LAYOUT_PROFILES) {
        await this.db.putProfile(profile);
      }
    }
    this.initialized = true;
  }

  async listProfiles() {
    await this.initialize();
    return this.db.getAllProfiles();
  }

  async matchProfile(analysis, detectedSectionTypes = []) {
    await this.initialize();
    const profiles = await this.db.getAllProfiles();

    let bestProfile = profiles[0] || DEFAULT_LAYOUT_PROFILES[0];
    let bestScore = -1;

    for (const p of profiles) {
      let score = 0;
      if (p.theme === analysis.theme) score += 50;
      if (p.aspectRatioRange) {
        const [minAR, maxAR] = p.aspectRatioRange;
        if (analysis.aspectRatio >= minAR && analysis.aspectRatio <= maxAR) score += 25;
      }
      if (detectedSectionTypes.length > 0 && p.sections) {
        const overlap = detectedSectionTypes.filter((t) => Boolean(p.sections[t])).length;
        score += overlap * 10;
      }
      if (score > bestScore) {
        bestScore = score;
        bestProfile = p;
      }
    }

    return { profile: bestProfile, matchScore: bestScore };
  }

  async learnFromCalibration(baseProfile, sectionType, columnModel, { overallConfidence = 0, theme, aspectRatio }) {
    if (!columnModel || columnModel.source !== 'header_calibrated' || overallConfidence < 78) {
      return { action: 'skipped_low_confidence', profileId: baseProfile?.id };
    }

    await this.initialize();
    const existingCols = baseProfile?.sections?.[sectionType]?.columns;
    if (!existingCols) return { action: 'no_section_template', profileId: baseProfile?.id };

    let maxDrift = 0;
    for (const key of Object.keys(existingCols)) {
      const detected = columnModel.columns[key];
      if (!detected) continue;
      maxDrift = Math.max(
        maxDrift,
        Math.abs(detected.normalized.xMin - existingCols[key].xMin),
        Math.abs(detected.normalized.xMax - existingCols[key].xMax)
      );
    }

    if (maxDrift > 0.065) {
      const newProfile = JSON.parse(JSON.stringify(baseProfile));
      newProfile.id = `cricbuzz_adaptive_${theme}_${Date.now()}`;
      newProfile.name = `Adaptive Cricbuzz (${theme}, AR ${aspectRatio.toFixed(2)})`;
      newProfile.theme = theme;
      newProfile.aspectRatioRange = [
        Number(Math.max(0.3, aspectRatio - 0.08).toFixed(2)),
        Number(Math.min(1.5, aspectRatio + 0.08).toFixed(2)),
      ];
      for (const key of Object.keys(newProfile.sections[sectionType].columns)) {
        if (columnModel.columns[key]) {
          newProfile.sections[sectionType].columns[key].xMin = columnModel.columns[key].normalized.xMin;
          newProfile.sections[sectionType].columns[key].xMax = columnModel.columns[key].normalized.xMax;
        }
      }
      newProfile.learnedSamples = 1;
      newProfile.updatedAt = new Date().toISOString();
      await this.db.putProfile(newProfile);
      return { action: 'created_new_profile', profileId: newProfile.id, maxDrift: Number(maxDrift.toFixed(4)) };
    }

    const updated = JSON.parse(JSON.stringify(baseProfile));
    const alpha = 0.15;
    for (const key of Object.keys(updated.sections[sectionType].columns)) {
      const det = columnModel.columns[key];
      if (!det) continue;
      const cur = updated.sections[sectionType].columns[key];
      cur.xMin = Number((cur.xMin * (1 - alpha) + det.normalized.xMin * alpha).toFixed(4));
      cur.xMax = Number((cur.xMax * (1 - alpha) + det.normalized.xMax * alpha).toFixed(4));
    }
    updated.learnedSamples = (updated.learnedSamples || 1) + 1;
    updated.updatedAt = new Date().toISOString();
    await this.db.putProfile(updated);
    return { action: 'refined_profile', profileId: updated.id, maxDrift: Number(maxDrift.toFixed(4)) };
  }

  async exportProfilesJson() {
    const profiles = await this.listProfiles();
    return JSON.stringify(profiles, null, 2);
  }

  async importProfilesJson(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) throw new Error('Profile import expects a JSON array.');
    for (const p of parsed) {
      if (p && p.id && p.sections) {
        await this.db.putProfile(p);
      }
    }
    return parsed.length;
  }
}
