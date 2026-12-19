/**
 * RGB & HSV Colour Analysis Engine
 * Extracts background/foreground palettes, dark vs light theme classification,
 * player-link sky-blue cues, substitute green-arrow icons, and band background roles.
 */

import { clamp } from './geometry.js';
import { rgbToHsv, rgbToLuminance } from './image-utils.js';

export class ColourDetector {
  analyzeGlobalPalette(frame) {
    const { width, height, data } = frame;
    const yStart = Math.floor(height * 0.15);
    const yEnd = Math.floor(height * 0.96);
    const stepX = Math.max(2, Math.floor(width / 120));
    const stepY = Math.max(2, Math.floor(height / 240));

    let lumSum = 0;
    let darkPixels = 0;
    let lightPixels = 0;
    let blueLinkPixels = 0;
    let greenIconPixels = 0;
    let count = 0;
    let rSum = 0, gSum = 0, bSum = 0;

    for (let y = yStart; y < yEnd; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const idx = (y * width + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const lum = rgbToLuminance(r, g, b);
        lumSum += lum;
        rSum += r; gSum += g; bSum += b;
        count++;

        if (lum < 95) darkPixels++;
        if (lum > 185) lightPixels++;

        const hsv = rgbToHsv(r, g, b);
        if (this.isPlayerLinkBlue(hsv)) blueLinkPixels++;
        if (this.isSubstituteGreen(hsv)) greenIconPixels++;
      }
    }

    const safeCount = Math.max(1, count);
    const meanLum = lumSum / safeCount;
    const darkRatio = darkPixels / safeCount;
    const lightRatio = lightPixels / safeCount;
    const theme = darkRatio >= 0.55 || meanLum < 115 ? 'dark' : 'light';

    const bgRgb = {
      r: Math.round(rSum / safeCount),
      g: Math.round(gSum / safeCount),
      b: Math.round(bSum / safeCount),
    };

    return {
      theme,
      meanLuminance: Number(meanLum.toFixed(2)),
      darkRatio: Number(darkRatio.toFixed(4)),
      lightRatio: Number(lightRatio.toFixed(4)),
      dominantBackgroundRgb: bgRgb,
      dominantBackgroundHsv: rgbToHsv(bgRgb.r, bgRgb.g, bgRgb.b),
      blueLinkPixelRatio: Number((blueLinkPixels / safeCount).toFixed(5)),
      greenAccentPixelRatio: Number((greenIconPixels / safeCount).toFixed(5)),
    };
  }

  analyzeRegionColor(frame, bbox, globalTheme = 'dark') {
    const { width, height, data } = frame;
    const x0 = clamp(Math.floor(bbox.x), 0, width - 1);
    const y0 = clamp(Math.floor(bbox.y), 0, height - 1);
    const x1 = clamp(Math.ceil(bbox.x + bbox.width), x0 + 1, width);
    const y1 = clamp(Math.ceil(bbox.y + bbox.height), y0 + 1, height);

    const pixels = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        pixels.push({ r, g, b, lum: rgbToLuminance(r, g, b) });
      }
    }
    if (pixels.length === 0) {
      return {
        bgRgb: { r: 0, g: 0, b: 0 },
        fgRgb: { r: 255, g: 255, b: 255 },
        bgHsv: { h: 0, s: 0, v: 0 },
        fgHsv: { h: 0, s: 0, v: 100 },
        contrastDelta: 0,
        colorClass: 'unknown',
        isBluePlayerLink: false,
        hasGreenAccent: false,
        isHighlightedText: false,
      };
    }

    pixels.sort((a, b) => a.lum - b.lum);
    const n = pixels.length;
    const bgSample = globalTheme === 'dark'
      ? pixels[Math.floor(n * 0.20)]
      : pixels[Math.floor(n * 0.85)];
    const fgSliceStart = globalTheme === 'dark' ? Math.floor(n * 0.85) : 0;
    const fgSliceEnd = globalTheme === 'dark' ? n : Math.max(1, Math.floor(n * 0.18));

    let fr = 0, fg = 0, fb = 0, fCount = 0;
    let blueCount = 0;
    let greenCount = 0;

    for (let i = fgSliceStart; i < fgSliceEnd; i++) {
      const p = pixels[i];
      fr += p.r; fg += p.g; fb += p.b;
      fCount++;
      const hsv = rgbToHsv(p.r, p.g, p.b);
      if (this.isPlayerLinkBlue(hsv)) blueCount++;
      if (this.isSubstituteGreen(hsv)) greenCount++;
    }

    const fgRgb = {
      r: Math.round(fr / Math.max(1, fCount)),
      g: Math.round(fg / Math.max(1, fCount)),
      b: Math.round(fb / Math.max(1, fCount)),
    };
    const bgRgb = { r: bgSample.r, g: bgSample.g, b: bgSample.b };
    const fgHsv = rgbToHsv(fgRgb.r, fgRgb.g, fgRgb.b);
    const bgHsv = rgbToHsv(bgRgb.r, bgRgb.g, bgRgb.b);

    const isBluePlayerLink = (blueCount / Math.max(1, fCount)) >= 0.25 || this.isPlayerLinkBlue(fgHsv);
    const hasGreenAccent = (greenCount / Math.max(1, fCount)) >= 0.06;

    const fgLum = rgbToLuminance(fgRgb.r, fgRgb.g, fgRgb.b);
    const bgLum = rgbToLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
    const contrastDelta = Math.abs(fgLum - bgLum);
    const isHighlightedText = globalTheme === 'dark' ? fgLum >= 210 && fgHsv.s < 18 : fgLum <= 40 && fgHsv.s < 18;

    let colorClass = 'secondary_neutral';
    if (isBluePlayerLink) colorClass = 'player_link_blue';
    else if (hasGreenAccent) colorClass = 'accent_green';
    else if (isHighlightedText) colorClass = 'primary_bold_highlight';
    else if (contrastDelta < 22) colorClass = 'low_contrast_bg';

    return {
      bgRgb,
      fgRgb,
      bgHsv,
      fgHsv,
      contrastDelta: Number(contrastDelta.toFixed(1)),
      colorClass,
      isBluePlayerLink,
      hasGreenAccent,
      isHighlightedText,
    };
  }

  classifyBandBackground(frame, yStart, yEnd, globalPalette) {
    const { width, height, data } = frame;
    const y0 = clamp(Math.floor(yStart), 0, height - 1);
    const y1 = clamp(Math.ceil(yEnd), y0 + 1, height);
    const x0 = Math.floor(width * 0.04);
    const x1 = Math.floor(width * 0.92);

    const lums = [];
    let blueHits = 0;
    let total = 0;

    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 6) {
        const idx = (y * width + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        lums.push(rgbToLuminance(r, g, b));
        const hsv = rgbToHsv(r, g, b);
        if (this.isPlayerLinkBlue(hsv)) blueHits++;
        total++;
      }
    }
    lums.sort((a, b) => a - b);
    const bgLum = lums[Math.floor(lums.length * 0.35)] ?? globalPalette.meanLuminance;
    const deltaFromGlobal = bgLum - globalPalette.meanLuminance;
    const hasBlueText = (blueHits / Math.max(1, total)) > 0.004;

    let bandStyle = 'data_surface';
    if (globalPalette.theme === 'dark') {
      if (bgLum < 34) bandStyle = 'deep_header_band';
      else if (Math.abs(deltaFromGlobal) > 8 && !hasBlueText) bandStyle = 'section_subheader_band';
      else if (hasBlueText) bandStyle = 'player_data_band';
    } else {
      if (bgLum < 120) bandStyle = 'deep_header_band';
      else if (bgLum < 238 && !hasBlueText) bandStyle = 'section_subheader_band';
      else if (hasBlueText) bandStyle = 'player_data_band';
    }

    return {
      bandStyle,
      bgLuminance: Number(bgLum.toFixed(1)),
      deltaFromGlobal: Number(deltaFromGlobal.toFixed(1)),
      hasBlueText,
      blueTextDensity: Number((blueHits / Math.max(1, total)).toFixed(5)),
    };
  }

  detectSubstituteArrowInCrop(crop) {
    const { width, height, data } = crop;
    let greenPixels = 0;
    let minX = width, maxX = 0, minY = height, maxY = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
        if (this.isSubstituteGreen(hsv)) {
          greenPixels++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const detected = greenPixels >= Math.max(6, Math.round(width * height * 0.0015));
    return {
      detected,
      greenPixels,
      bbox: detected
        ? { x: minX, y: minY, width: Math.max(1, maxX - minX + 1), height: Math.max(1, maxY - minY + 1) }
        : null,
    };
  }

  isPlayerLinkBlue(hsv) {
    return hsv.h >= 190 && hsv.h <= 232 && hsv.s >= 22 && hsv.s <= 95 && hsv.v >= 35 && hsv.v <= 98;
  }

  isSubstituteGreen(hsv) {
    return hsv.h >= 115 && hsv.h <= 172 && hsv.s >= 26 && hsv.v >= 35;
  }
}
