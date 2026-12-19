/**
 * Image Analyzer
 * Inspects resolution, aspect ratio, theme, contrast, sharpness, noise, and UI overlays
 * to select the optimal preprocessing strategy dynamically per screenshot.
 */

import { rgbToLuminance, rgbaToGrayscale } from './image-utils.js';

export class ImageAnalyzer {
  constructor(colourDetector) {
    this.colourDetector = colourDetector;
  }

  analyze(frame) {
    const { width, height } = frame;
    const aspectRatio = Number((width / Math.max(1, height)).toFixed(4));
    const palette = this.colourDetector.analyzeGlobalPalette(frame);
    const { gray } = rgbaToGrayscale(frame);

    const sampleStep = Math.max(2, Math.floor(Math.min(width, height) / 200));
    let sum = 0;
    let sumSq = 0;
    let lapSum = 0;
    let lapSq = 0;
    let n = 0;

    for (let y = sampleStep; y < height - sampleStep; y += sampleStep) {
      for (let x = sampleStep; x < width - sampleStep; x += sampleStep) {
        const c = gray[y * width + x];
        sum += c;
        sumSq += c * c;
        const lap =
          4 * c -
          gray[(y - 1) * width + x] -
          gray[(y + 1) * width + x] -
          gray[y * width + (x - 1)] -
          gray[y * width + (x + 1)];
        lapSum += lap;
        lapSq += lap * lap;
        n++;
      }
    }

    const safeN = Math.max(1, n);
    const mean = sum / safeN;
    const contrastStd = Math.sqrt(Math.max(0, sumSq / safeN - mean * mean));
    const lapMean = lapSum / safeN;
    const sharpnessScore = Math.sqrt(Math.max(0, lapSq / safeN - lapMean * lapMean));
    const moveToTopOverlay = this._detectFloatingPillOverlay(frame, palette.theme);

    let resolutionTier = 'standard';
    let recommendedScale = 1.0;
    if (width < 600) {
      resolutionTier = 'low_res_mobile';
      recommendedScale = Math.min(2.0, 960 / Math.max(1, width));
    } else if (width > 1440) {
      resolutionTier = 'ultra_high_res';
      recommendedScale = 1200 / width;
    }

    const strategy = this._selectStrategy({
      theme: palette.theme,
      contrastStd,
      sharpnessScore,
      resolutionTier,
    });

    return {
      width,
      height,
      aspectRatio,
      isPortraitMobile: aspectRatio < 0.72,
      theme: palette.theme,
      palette,
      contrastStd: Number(contrastStd.toFixed(2)),
      sharpnessScore: Number(sharpnessScore.toFixed(2)),
      resolutionTier,
      recommendedScale: Number(recommendedScale.toFixed(3)),
      moveToTopOverlay,
      selectedStrategy: strategy,
    };
  }

  _detectFloatingPillOverlay(frame, theme) {
    const { width, height, data } = frame;
    const x0 = Math.floor(width * 0.37);
    const x1 = Math.floor(width * 0.63);
    const y0 = Math.floor(height * 0.155);
    const y1 = Math.floor(height * 0.192);

    let centerLumSum = 0;
    let sideLumSum = 0;
    let cCount = 0;
    let sCount = 0;

    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 4) {
        const i = (y * width + x) * 4;
        centerLumSum += rgbToLuminance(data[i], data[i + 1], data[i + 2]);
        cCount++;
      }
      for (const sx of [Math.floor(width * 0.12), Math.floor(width * 0.85)]) {
        const i = (y * width + sx) * 4;
        sideLumSum += rgbToLuminance(data[i], data[i + 1], data[i + 2]);
        sCount++;
      }
    }

    const centerLum = centerLumSum / Math.max(1, cCount);
    const sideLum = sideLumSum / Math.max(1, sCount);
    const detected = theme === 'dark'
      ? centerLum < 22 && sideLum - centerLum > 14
      : centerLum < 40 && sideLum - centerLum > 120;

    return {
      detected,
      centerLuminance: Number(centerLum.toFixed(1)),
      flankLuminance: Number(sideLum.toFixed(1)),
      normalizedBBox: detected
        ? { normalizedX: 0.35, normalizedY: 0.15, normalizedWidth: 0.30, normalizedHeight: 0.05 }
        : null,
    };
  }

  _selectStrategy({ theme, contrastStd, sharpnessScore, resolutionTier }) {
    const isLowContrast = contrastStd < 30;
    const isBlurryOrCompressed = sharpnessScore < 18 || resolutionTier === 'low_res_mobile';

    if (theme === 'dark') {
      if (isLowContrast) {
        return {
          name: 'dark_low_contrast_sauvola',
          invert: true,
          denoise: isBlurryOrCompressed,
          contrastStretch: true,
          gamma: 0.82,
          sharpenAmount: 0.9,
          binarize: 'sauvola',
          morphology: 'none',
          suppressGreenIcons: true,
        };
      }
      return {
        name: 'dark_ui_invert_enhance',
        invert: true,
        denoise: isBlurryOrCompressed,
        contrastStretch: true,
        gamma: 0.88,
        sharpenAmount: 0.75,
        binarize: 'none',
        morphology: 'none',
        suppressGreenIcons: true,
      };
    }

    if (isLowContrast) {
      return {
        name: 'light_low_contrast_adaptive',
        invert: false,
        denoise: isBlurryOrCompressed,
        contrastStretch: true,
        gamma: 1.12,
        sharpenAmount: 0.85,
        binarize: 'mean',
        morphology: 'none',
        suppressGreenIcons: true,
      };
    }
    return {
      name: 'light_ui_clean_enhance',
      invert: false,
      denoise: isBlurryOrCompressed,
      contrastStretch: true,
      gamma: 1.05,
      sharpenAmount: 0.65,
      binarize: 'none',
      morphology: 'none',
      suppressGreenIcons: true,
    };
  }
}
