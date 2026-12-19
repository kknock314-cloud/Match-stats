/**
 * Configurable Multi-Strategy Image Preprocessing Pipeline
 */

import {
  cropFrame,
  resizeFrameBilinear,
  rgbaToGrayscale,
  grayscaleToRgba,
  padFrame,
  rgbToHsv,
} from './image-utils.js';

export class ImagePreprocessor {
  constructor(cvBackend, colourDetector, config = {}) {
    this.cv = cvBackend;
    this.colourDetector = colourDetector;
    this.config = config;
  }

  prepareWorkingFrame(rawFrame, analysis) {
    const scale = analysis.recommendedScale || 1.0;
    if (Math.abs(scale - 1.0) < 0.03) {
      return {
        frame: rawFrame,
        scaleX: 1.0,
        scaleY: 1.0,
        originalWidth: rawFrame.width,
        originalHeight: rawFrame.height,
      };
    }
    const targetW = Math.round(rawFrame.width * scale);
    const targetH = Math.round(rawFrame.height * scale);
    const resized = resizeFrameBilinear(rawFrame, targetW, targetH);
    return {
      frame: resized,
      scaleX: resized.width / rawFrame.width,
      scaleY: resized.height / rawFrame.height,
      originalWidth: rawFrame.width,
      originalHeight: rawFrame.height,
    };
  }

  preprocessRegion(frame, bbox, { regionType = 'general', analysis, overrideStrategy = null } = {}) {
    const strategy = { ...(analysis?.selectedStrategy || {}), ...(overrideStrategy || {}) };
    const crop = cropFrame(frame, bbox, 2);

    let subArrowInfo = { detected: false, greenPixels: 0, bbox: null };
    if (regionType === 'playerName' && strategy.suppressGreenIcons) {
      subArrowInfo = this.colourDetector.detectSubstituteArrowInCrop(crop);
      if (subArrowInfo.detected) {
        this._maskGreenIconToBackground(crop, analysis?.theme || 'dark');
      }
    }

    const minTargetH = regionType === 'numeric' ? 54 : 44;
    const baseUpscale = regionType === 'numeric'
      ? (this.config.numericCropUpscale || 2.5)
      : (this.config.textCropUpscale || 2.0);
    const adaptiveFactor = crop.height < minTargetH
      ? Math.min(3.5, Math.max(baseUpscale, minTargetH / Math.max(1, crop.height)))
      : Math.min(baseUpscale, 2.0);

    const upscaled = resizeFrameBilinear(
      crop,
      Math.round(crop.width * adaptiveFactor),
      Math.round(crop.height * adaptiveFactor)
    );

    let gray;
    if (regionType === 'playerName') {
      gray = this._blueBoostedGrayscale(upscaled, analysis?.theme === 'dark');
    } else {
      gray = rgbaToGrayscale(upscaled).gray;
    }

    if (strategy.invert) {
      gray = this.cv.invertGray(gray);
    }
    if (strategy.denoise) {
      gray = this.cv.medianFilter3x3(gray, upscaled.width, upscaled.height);
    }
    if (strategy.contrastStretch !== false) {
      const lowPct = regionType === 'numeric' ? 0.01 : 0.015;
      const highPct = regionType === 'numeric' ? 0.96 : 0.97;
      gray = this.cv.contrastStretch(gray, lowPct, highPct);
    }
    if (strategy.gamma && strategy.gamma !== 1.0) {
      gray = this.cv.applyGamma(gray, strategy.gamma);
    }
    if (strategy.sharpenAmount && strategy.sharpenAmount > 0) {
      const amt = regionType === 'numeric' ? Math.max(0.85, strategy.sharpenAmount) : strategy.sharpenAmount;
      gray = this.cv.unsharpMask(gray, upscaled.width, upscaled.height, amt);
    }
    if (strategy.binarize === 'sauvola' || strategy.binarize === 'mean') {
      gray = this.cv.adaptiveThreshold(gray, upscaled.width, upscaled.height, {
        windowSize: regionType === 'numeric' ? 19 : 25,
        C: regionType === 'numeric' ? 10 : 8,
        method: strategy.binarize,
      });
    }
    if (strategy.morphology && strategy.morphology !== 'none') {
      gray = this.cv.morphology(gray, upscaled.width, upscaled.height, strategy.morphology, 1);
    }

    const rgba = grayscaleToRgba(gray, upscaled.width, upscaled.height);
    const padPx = regionType === 'numeric' ? 14 : 10;
    const padded = padFrame(rgba, padPx, 255);

    return {
      processedFrame: padded,
      cropOffsetX: crop.offsetX,
      cropOffsetY: crop.offsetY,
      scaleX: upscaled.width / crop.width,
      scaleY: upscaled.height / crop.height,
      padPx,
      strategyName: strategy.name || 'custom',
      substituteArrowDetected: subArrowInfo.detected,
    };
  }

  preprocessRetryBinarized(frame, bbox, analysis, regionType = 'numeric') {
    return this.preprocessRegion(frame, bbox, {
      regionType,
      analysis,
      overrideStrategy: {
        name: `${analysis?.theme || 'dark'}_retry_sauvola_binary`,
        invert: analysis?.theme === 'dark',
        denoise: true,
        contrastStretch: true,
        gamma: analysis?.theme === 'dark' ? 0.8 : 1.15,
        sharpenAmount: 1.0,
        binarize: 'sauvola',
        morphology: 'none',
        suppressGreenIcons: true,
      },
    });
  }

  _blueBoostedGrayscale(frame, isDark) {
    const { width, height, data } = frame;
    const gray = new Uint8ClampedArray(width * height);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      gray[p] = isDark
        ? Math.min(255, Math.round(0.15 * r + 0.35 * g + 0.50 * b))
        : Math.max(0, Math.round(0.45 * r + 0.40 * g + 0.15 * b));
    }
    return gray;
  }

  _maskGreenIconToBackground(crop, theme) {
    const { width, height, data } = crop;
    const bgR = theme === 'dark' ? 48 : 255;
    const bgG = theme === 'dark' ? 48 : 255;
    const bgB = theme === 'dark' ? 48 : 255;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
        if (this.colourDetector.isSubstituteGreen(hsv)) {
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= width) continue;
              const j = (yy * width + xx) * 4;
              data[j] = bgR;
              data[j + 1] = bgG;
              data[j + 2] = bgB;
            }
          }
        }
      }
    }
  }
}
