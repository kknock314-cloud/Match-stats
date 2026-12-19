/**
 * Dual-Backend Computer Vision Engine:
 * 1. Native TypedArray/Canvas CV backend (zero-WASM, ~10MB RAM peak, ideal for mobile PWAs).
 * 2. Optional OpenCV.js WASM adapter (auto-activated if cv global is loaded and enabled).
 */

import { clamp } from './geometry.js';
import { rgbaToGrayscale, grayscaleToRgba } from './image-utils.js';

export class CVBackend {
  constructor(options = {}) {
    this.preferOpenCV = options.cvBackend === 'opencv';
    this.allowOpenCV = options.cvBackend !== 'pure-js';
    this.cv = null;
    this.activeBackend = 'pure-js';
  }

  detectOpenCV() {
    if (!this.allowOpenCV) {
      this.activeBackend = 'pure-js';
      return false;
    }
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    if (g.cv && typeof g.cv.Mat === 'function' && typeof g.cv.adaptiveThreshold === 'function') {
      this.cv = g.cv;
      this.activeBackend = 'opencv-js';
      return true;
    }
    this.activeBackend = 'pure-js';
    return false;
  }

  contrastStretch(gray, lowPct = 0.02, highPct = 0.98) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

    const total = gray.length;
    const lowTarget = Math.floor(total * lowPct);
    const highTarget = Math.floor(total * highPct);

    let acc = 0;
    let lowVal = 0;
    let highVal = 255;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= lowTarget) {
        lowVal = i;
        break;
      }
    }
    acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= highTarget) {
        highVal = i;
        break;
      }
    }

    const span = Math.max(1, highVal - lowVal);
    const out = new Uint8ClampedArray(gray.length);
    for (let i = 0; i < gray.length; i++) {
      out[i] = clamp(Math.round(((gray[i] - lowVal) / span) * 255), 0, 255);
    }
    return out;
  }

  invertGray(gray) {
    const out = new Uint8ClampedArray(gray.length);
    for (let i = 0; i < gray.length; i++) out[i] = 255 - gray[i];
    return out;
  }

  applyGamma(gray, gamma = 1.0) {
    if (Math.abs(gamma - 1.0) < 0.01) return new Uint8ClampedArray(gray);
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      lut[i] = clamp(Math.round(255 * Math.pow(i / 255, gamma)), 0, 255);
    }
    const out = new Uint8ClampedArray(gray.length);
    for (let i = 0; i < gray.length; i++) out[i] = lut[gray[i]];
    return out;
  }

  medianFilter3x3(gray, width, height) {
    if (this.detectOpenCV() && this.preferOpenCV) {
      return this._opencvMedian(gray, width, height, 3);
    }
    const out = new Uint8ClampedArray(gray.length);
    const win = new Uint8Array(9);
    for (let y = 0; y < height; y++) {
      const ym1 = Math.max(0, y - 1);
      const yp1 = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x++) {
        const xm1 = Math.max(0, x - 1);
        const xp1 = Math.min(width - 1, x + 1);
        win[0] = gray[ym1 * width + xm1];
        win[1] = gray[ym1 * width + x];
        win[2] = gray[ym1 * width + xp1];
        win[3] = gray[y * width + xm1];
        win[4] = gray[y * width + x];
        win[5] = gray[y * width + xp1];
        win[6] = gray[yp1 * width + xm1];
        win[7] = gray[yp1 * width + x];
        win[8] = gray[yp1 * width + xp1];
        for (let i = 1; i < 9; i++) {
          const k = win[i];
          let j = i - 1;
          while (j >= 0 && win[j] > k) {
            win[j + 1] = win[j];
            j--;
          }
          win[j + 1] = k;
        }
        out[y * width + x] = win[4];
      }
    }
    return out;
  }

  unsharpMask(gray, width, height, amount = 0.8) {
    const blur = new Float32Array(gray.length);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xm1 = x > 0 ? x - 1 : 0;
        const xp1 = x < width - 1 ? x + 1 : width - 1;
        blur[row + x] = (gray[row + xm1] + 2 * gray[row + x] + gray[row + xp1]) * 0.25;
      }
    }
    const out = new Uint8ClampedArray(gray.length);
    for (let y = 0; y < height; y++) {
      const ym1 = y > 0 ? y - 1 : 0;
      const yp1 = y < height - 1 ? y + 1 : height - 1;
      for (let x = 0; x < width; x++) {
        const b = (blur[ym1 * width + x] + 2 * blur[y * width + x] + blur[yp1 * width + x]) * 0.25;
        const orig = gray[y * width + x];
        out[y * width + x] = clamp(Math.round(orig + amount * (orig - b)), 0, 255);
      }
    }
    return out;
  }

  adaptiveThreshold(gray, width, height, { windowSize = 21, C = 8, method = 'mean', sauvolaK = 0.18 } = {}) {
    if (this.detectOpenCV() && this.preferOpenCV && method === 'mean') {
      return this._opencvAdaptiveThreshold(gray, width, height, windowSize, C);
    }

    const r = Math.max(2, Math.floor(windowSize / 2));
    const stride = width + 1;
    const integ = new Float64Array((width + 1) * (height + 1));
    const integSq = method === 'sauvola' ? new Float64Array((width + 1) * (height + 1)) : null;

    for (let y = 1; y <= height; y++) {
      let rowSum = 0;
      let rowSumSq = 0;
      const srcRow = (y - 1) * width;
      const dstRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 1; x <= width; x++) {
        const val = gray[srcRow + (x - 1)];
        rowSum += val;
        integ[dstRow + x] = integ[prevRow + x] + rowSum;
        if (integSq) {
          rowSumSq += val * val;
          integSq[dstRow + x] = integSq[prevRow + x] + rowSumSq;
        }
      }
    }

    const out = new Uint8ClampedArray(gray.length);
    for (let y = 0; y < height; y++) {
      const y1 = Math.max(0, y - r);
      const y2 = Math.min(height, y + r + 1);
      for (let x = 0; x < width; x++) {
        const x1 = Math.max(0, x - r);
        const x2 = Math.min(width, x + r + 1);
        const area = Math.max(1, (x2 - x1) * (y2 - y1));
        const sum =
          integ[y2 * stride + x2] -
          integ[y1 * stride + x2] -
          integ[y2 * stride + x1] +
          integ[y1 * stride + x1];
        const mean = sum / area;

        let thresh;
        if (integSq) {
          const sumSq =
            integSq[y2 * stride + x2] -
            integSq[y1 * stride + x2] -
            integSq[y2 * stride + x1] +
            integSq[y1 * stride + x1];
          const variance = Math.max(0, sumSq / area - mean * mean);
          const std = Math.sqrt(variance);
          thresh = mean * (1 + sauvolaK * (std / 128 - 1));
        } else {
          thresh = mean - C;
        }
        out[y * width + x] = gray[y * width + x] < thresh ? 0 : 255;
      }
    }
    return out;
  }

  morphology(gray, width, height, op = 'closeText', kernelRadius = 1) {
    const minFilter = (src) => {
      const dst = new Uint8ClampedArray(src.length);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let m = 255;
          for (let dy = -kernelRadius; dy <= kernelRadius; dy++) {
            const yy = clamp(y + dy, 0, height - 1);
            for (let dx = -kernelRadius; dx <= kernelRadius; dx++) {
              const xx = clamp(x + dx, 0, width - 1);
              const v = src[yy * width + xx];
              if (v < m) m = v;
            }
          }
          dst[y * width + x] = m;
        }
      }
      return dst;
    };

    const maxFilter = (src) => {
      const dst = new Uint8ClampedArray(src.length);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let m = 0;
          for (let dy = -kernelRadius; dy <= kernelRadius; dy++) {
            const yy = clamp(y + dy, 0, height - 1);
            for (let dx = -kernelRadius; dx <= kernelRadius; dx++) {
              const xx = clamp(x + dx, 0, width - 1);
              const v = src[yy * width + xx];
              if (v > m) m = v;
            }
          }
          dst[y * width + x] = m;
        }
      }
      return dst;
    };

    if (op === 'dilateText') return minFilter(gray);
    if (op === 'erodeText') return maxFilter(gray);
    if (op === 'closeText') return maxFilter(minFilter(gray));
    if (op === 'openText') return minFilter(maxFilter(gray));
    return new Uint8ClampedArray(gray);
  }

  computeRowProfiles(frame) {
    const { width, height } = frame;
    const rowMean = new Float32Array(height);
    const rowStd = new Float32Array(height);
    const rowEdge = new Float32Array(height);
    const rowTextDensity = new Float32Array(height);

    const xStart = Math.floor(width * 0.03);
    const xEnd = Math.floor(width * 0.935);
    const span = Math.max(1, xEnd - xStart);

    const { gray } = rgbaToGrayscale(frame);

    for (let y = 0; y < height; y++) {
      let sum = 0;
      let sumSq = 0;
      let edgeSum = 0;
      const base = y * width;
      for (let x = xStart; x < xEnd; x++) {
        const g = gray[base + x];
        sum += g;
        sumSq += g * g;
        if (x > xStart) {
          edgeSum += Math.abs(g - gray[base + x - 1]);
        }
      }
      const mean = sum / span;
      rowMean[y] = mean;
      rowStd[y] = Math.sqrt(Math.max(0, sumSq / span - mean * mean));
      rowEdge[y] = edgeSum / span;

      let fgCount = 0;
      for (let x = xStart; x < xEnd; x++) {
        if (Math.abs(gray[base + x] - mean) > 22) fgCount++;
      }
      rowTextDensity[y] = fgCount / span;
    }

    return { rowMean, rowStd, rowEdge, rowTextDensity, gray };
  }

  detectHorizontalDividers(profiles, width, height, options = {}) {
    const { rowMean, rowStd, rowTextDensity } = profiles;
    const startY = Math.floor(height * (options.startNormY ?? 0.14));
    const endY = Math.floor(height * (options.endNormY ?? 0.985));
    const minGapPx = Math.max(12, Math.round(height * (options.minGapNorm ?? 0.018)));

    const candidates = [];
    for (let y = Math.max(2, startY); y < Math.min(height - 2, endY); y++) {
      const vertGrad = Math.abs(rowMean[y + 1] - rowMean[y - 1]);
      const localPeak = Math.abs(rowMean[y] - (rowMean[y - 2] + rowMean[y + 2]) * 0.5);
      const isUniformRow = rowStd[y] < 14 && rowTextDensity[y] < 0.04;

      if (isUniformRow && localPeak >= 4.5) {
        candidates.push({ y, strength: localPeak, kind: 'thin_divider' });
      } else if (vertGrad >= 10 && rowTextDensity[y] < 0.08) {
        candidates.push({ y, strength: vertGrad, kind: 'band_transition' });
      }
    }

    const dividers = [];
    for (const c of candidates) {
      const prev = dividers[dividers.length - 1];
      if (!prev || c.y - prev.y >= minGapPx) {
        dividers.push(c);
      } else if (c.strength > prev.strength) {
        dividers[dividers.length - 1] = c;
      }
    }
    return dividers;
  }

  computeVerticalProjection(frame, yStart, yEnd, isDarkTheme = true) {
    const { width, height } = frame;
    const y0 = clamp(Math.floor(yStart), 0, height - 1);
    const y1 = clamp(Math.ceil(yEnd), y0 + 1, height);
    const { gray } = rgbaToGrayscale(frame);
    const proj = new Float32Array(width);
    const rows = Math.max(1, y1 - y0);

    let bgSum = 0;
    let count = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = 0; x < width; x += 8) {
        bgSum += gray[y * width + x];
        count++;
      }
    }
    const bg = bgSum / Math.max(1, count);

    for (let x = 0; x < width; x++) {
      let ink = 0;
      for (let y = y0; y < y1; y++) {
        const g = gray[y * width + x];
        const diff = isDarkTheme ? g - bg : bg - g;
        if (diff > 24) ink++;
      }
      proj[x] = ink / rows;
    }
    return proj;
  }

  _opencvMedian(gray, width, height, ksize) {
    const cv = this.cv;
    const src = cv.matFromArray(height, width, cv.CV_8UC1, gray);
    const dst = new cv.Mat();
    try {
      cv.medianBlur(src, dst, ksize);
      return new Uint8ClampedArray(dst.data);
    } finally {
      src.delete();
      dst.delete();
    }
  }

  _opencvAdaptiveThreshold(gray, width, height, windowSize, C) {
    const cv = this.cv;
    const blockSize = windowSize % 2 === 1 ? windowSize : windowSize + 1;
    const src = cv.matFromArray(height, width, cv.CV_8UC1, gray);
    const dst = new cv.Mat();
    try {
      cv.adaptiveThreshold(src, dst, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, blockSize, C);
      return new Uint8ClampedArray(dst.data);
    } finally {
      src.delete();
      dst.delete();
    }
  }

  toRgba(gray, width, height) {
    return grayscaleToRgba(gray, width, height);
  }
}
