/**
 * Browser/Worker-safe HTML5 Canvas, OffscreenCanvas, ImageData, and RGB/HSV pixel utilities.
 */

export function createSurface(width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return { canvas, ctx };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return { canvas, ctx };
  }
  throw new Error('Canvas surface unavailable in this runtime environment.');
}

export async function decodeImageSource(source) {
  if (source && typeof source === 'object' && source.data instanceof Uint8ClampedArray && source.width && source.height) {
    return {
      width: source.width,
      height: source.height,
      data: new Uint8ClampedArray(source.data),
    };
  }

  let bitmap = null;
  let shouldClose = false;

  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    bitmap = source;
  } else if (typeof Blob !== 'undefined' && source instanceof Blob && typeof createImageBitmap === 'function') {
    bitmap = await createImageBitmap(source);
    shouldClose = true;
  } else if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    const { ctx } = createSurface(w, h);
    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: imgData.data };
  } else if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    const ctx = source.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, source.width, source.height);
    return { width: source.width, height: source.height, data: imgData.data };
  } else if (typeof source === 'string') {
    const response = await fetch(source);
    const blob = await response.blob();
    return decodeImageSource(blob);
  }

  if (bitmap) {
    const { ctx } = createSurface(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    if (shouldClose && typeof bitmap.close === 'function') bitmap.close();
    return { width: bitmap.width, height: bitmap.height, data: imgData.data };
  }

  throw new Error('Unsupported image source passed to decodeImageSource.');
}

export function imageDataToCanvas(frame) {
  const { canvas, ctx } = createSurface(frame.width, frame.height);
  const imgData = ctx.createImageData(frame.width, frame.height);
  imgData.data.set(frame.data);
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

export async function frameToBlob(frame, mimeType = 'image/png') {
  const canvas = imageDataToCanvas(frame);
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: mimeType });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to convert canvas to Blob.'));
    }, mimeType);
  });
}

export function cropFrame(frame, bbox, padding = 0) {
  const x0 = Math.max(0, Math.floor(bbox.x - padding));
  const y0 = Math.max(0, Math.floor(bbox.y - padding));
  const x1 = Math.min(frame.width, Math.ceil(bbox.x + bbox.width + padding));
  const y1 = Math.min(frame.height, Math.ceil(bbox.y + bbox.height + padding));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  const src = frame.data;
  const srcW = frame.width;

  for (let y = 0; y < h; y++) {
    const srcRow = ((y0 + y) * srcW + x0) * 4;
    const dstRow = y * w * 4;
    out.set(src.subarray(srcRow, srcRow + w * 4), dstRow);
  }
  return { width: w, height: h, data: out, offsetX: x0, offsetY: y0 };
}

export function resizeFrameBilinear(frame, targetWidth, targetHeight) {
  const w = Math.max(1, Math.round(targetWidth));
  const h = Math.max(1, Math.round(targetHeight));
  if (w === frame.width && h === frame.height) {
    return { width: w, height: h, data: new Uint8ClampedArray(frame.data) };
  }

  if (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') {
    const srcCanvas = imageDataToCanvas(frame);
    const { ctx } = createSurface(w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: imgData.data };
  }

  const out = new Uint8ClampedArray(w * h * 4);
  const scaleX = frame.width / w;
  const scaleY = frame.height / h;
  const src = frame.data;
  const sw = frame.width;
  const sh = frame.height;

  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const dy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const dx = sx - x0;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const di = (y * w + x) * 4;

      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] * (1 - dx) + src[i10 + c] * dx;
        const bot = src[i01 + c] * (1 - dx) + src[i11 + c] * dx;
        out[di + c] = Math.round(top * (1 - dy) + bot * dy);
      }
    }
  }
  return { width: w, height: h, data: out };
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return {
    h: Number(h.toFixed(1)),
    s: Number(s.toFixed(1)),
    v: Number(v.toFixed(1)),
  };
}

export function rgbToLuminance(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function rgbaToGrayscale(frame) {
  const { width, height, data } = frame;
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  }
  return { width, height, gray };
}

export function grayscaleToRgba(gray, width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    const v = gray[p];
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

export function padFrame(frame, padPx = 10, fillValue = 255) {
  const w = frame.width + padPx * 2;
  const h = frame.height + padPx * 2;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = fillValue;
    out[i + 1] = fillValue;
    out[i + 2] = fillValue;
    out[i + 3] = 255;
  }
  for (let y = 0; y < frame.height; y++) {
    const srcStart = y * frame.width * 4;
    const dstStart = ((y + padPx) * w + padPx) * 4;
    out.set(frame.data.subarray(srcStart, srcStart + frame.width * 4), dstStart);
  }
  return { width: w, height: h, data: out };
}
