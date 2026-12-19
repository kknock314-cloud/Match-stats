/**
 * Normalized and pixel-space geometry utilities for layout detection and spatial association.
 */

export function normalizeBBox(bbox, imageWidth, imageHeight) {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  return {
    normalizedX: Number((bbox.x / safeW).toFixed(6)),
    normalizedY: Number((bbox.y / safeH).toFixed(6)),
    normalizedWidth: Number((bbox.width / safeW).toFixed(6)),
    normalizedHeight: Number((bbox.height / safeH).toFixed(6)),
  };
}

export function denormalizeBBox(norm, imageWidth, imageHeight) {
  const x = Math.max(0, Math.round(norm.normalizedX * imageWidth));
  const y = Math.max(0, Math.round(norm.normalizedY * imageHeight));
  const width = Math.max(1, Math.round(norm.normalizedWidth * imageWidth));
  const height = Math.max(1, Math.round(norm.normalizedHeight * imageHeight));
  return {
    x: Math.min(x, Math.max(0, imageWidth - 1)),
    y: Math.min(y, Math.max(0, imageHeight - 1)),
    width: Math.min(width, Math.max(1, imageWidth - x)),
    height: Math.min(height, Math.max(1, imageHeight - y)),
  };
}

export function createOcrToken({ text, rawText = null, confidence = 0, bbox, imageWidth, imageHeight, colorMeta = null, regionType = 'unknown' }) {
  const cleanBBox = {
    x: Math.round(bbox.x),
    y: Math.round(bbox.y),
    width: Math.max(1, Math.round(bbox.width)),
    height: Math.max(1, Math.round(bbox.height)),
  };
  const centerX = Number((cleanBBox.x + cleanBBox.width / 2).toFixed(2));
  const centerY = Number((cleanBBox.y + cleanBBox.height / 2).toFixed(2));
  const normalized = normalizeBBox(cleanBBox, imageWidth, imageHeight);
  return {
    text: String(text ?? '').trim(),
    rawText: rawText !== null ? String(rawText) : String(text ?? ''),
    confidence: Number(Number(confidence || 0).toFixed(2)),
    bbox: cleanBBox,
    centerX,
    centerY,
    normalizedBBox: normalized,
    normalizedCenterX: Number((centerX / Math.max(1, imageWidth)).toFixed(6)),
    normalizedCenterY: Number((centerY / Math.max(1, imageHeight)).toFixed(6)),
    colorMeta,
    regionType,
  };
}

export function horizontalOverlap(a, b) {
  const start = Math.max(a.x, b.x);
  const end = Math.min(a.x + a.width, b.x + b.width);
  return Math.max(0, end - start);
}

export function verticalOverlap(a, b) {
  const start = Math.max(a.y, b.y);
  const end = Math.min(a.y + a.height, b.y + b.height);
  return Math.max(0, end - start);
}

export function horizontalOverlapRatio(tokenBBox, columnBounds) {
  const overlap = horizontalOverlap(tokenBBox, columnBounds);
  const denom = Math.max(1, Math.min(tokenBBox.width, columnBounds.width));
  return overlap / denom;
}

export function verticalOverlapRatio(tokenBBox, rowBounds) {
  const overlap = verticalOverlap(tokenBBox, rowBounds);
  const denom = Math.max(1, Math.min(tokenBBox.height, rowBounds.height));
  return overlap / denom;
}

export function computeIoU(a, b) {
  const interW = horizontalOverlap(a, b);
  const interH = verticalOverlap(a, b);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, a.width * a.height);
  const areaB = Math.max(1, b.width * b.height);
  return inter / (areaA + areaB - inter);
}

export function unionBBoxes(bboxes) {
  if (!bboxes || bboxes.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of bboxes) {
    if (!b) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

export function median(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function isVerticallyClipped(bbox, imageHeight, marginRatio = 0.012) {
  const marginPx = Math.max(4, Math.round(imageHeight * marginRatio));
  const clippedTop = bbox.y <= marginPx;
  const clippedBottom = (bbox.y + bbox.height) >= (imageHeight - marginPx);
  return { clipped: clippedTop || clippedBottom, clippedTop, clippedBottom };
}
