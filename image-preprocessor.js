/**
 * PitchStats Pro — Advanced Cricket OCR Image Preprocessor & Visual Layout Detector
 * 100% Client-Side, Offline-First Canvas/Pixel Computer Vision Pipeline
 *
 * Key Guarantees:
 * - Processes the COMPLETE screenshot (zero hardcoded top/bottom cropping).
 * - Automatic orientation normalization (EXIF-aware) and dark/light theme detection.
 * - Multi-variant preprocessing (clean_upscaled, color_isolated_crisp, adaptive_threshold)
 *   with white border padding so text near image edges is never clipped.
 * - Detects narrow left-margin Not-Out indicator bars (e.g., CREX orange/gold vertical bar)
 *   and erases them from OCR pixels after storing their Y-coordinates so they never become
 *   spurious "|", "I", or "l" characters in player names.
 * - Detects visual table rows, column clusters, and dark innings headers to enable
 *   completeness verification and targeted row-crop retry OCR.
 */

const clampByte = (v) => (v < 0 ? 0 : (v > 255 ? 255 : v));

/**
 * Decode File/Blob/Image into a normalized offscreen source canvas (handles EXIF orientation).
 */
export async function decodeImageToCanvas(fileOrSource) {
    let source = null;
    let closeAfter = false;

    if (fileOrSource instanceof HTMLCanvasElement) {
        return { canvas: fileOrSource, width: fileOrSource.width, height: fileOrSource.height };
    }

    if (typeof createImageBitmap === 'function' && (fileOrSource instanceof Blob || fileOrSource instanceof File)) {
        try {
            source = await createImageBitmap(fileOrSource, { imageOrientation: 'from-image' });
            closeAfter = true;
        } catch (e) {
            try {
                source = await createImageBitmap(fileOrSource);
                closeAfter = true;
            } catch (e2) {
                source = null;
            }
        }
    }

    if (!source) {
        source = await new Promise((resolve, reject) => {
            if (fileOrSource instanceof HTMLImageElement && fileOrSource.complete) {
                resolve(fileOrSource);
                return;
            }
            const url = URL.createObjectURL(fileOrSource);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(url);
                resolve(img);
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('Failed to decode screenshot image'));
            };
            img.src = url;
        });
    }

    const width = source.width || source.naturalWidth || 0;
    const height = source.height || source.naturalHeight || 0;
    if (!width || !height) {
        if (closeAfter && typeof source.close === 'function') source.close();
        throw new Error('Screenshot has invalid zero dimensions');
    }

    // Cap extreme raw dimensions safely for mobile RAM without cropping any content
    const maxRawDim = 2600;
    const rawScale = Math.max(width, height) > maxRawDim ? (maxRawDim / Math.max(width, height)) : 1;
    const outW = Math.max(1, Math.round(width * rawScale));
    const outH = Math.max(1, Math.round(height * rawScale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, outW, outH);

    if (closeAfter && typeof source.close === 'function') {
        source.close();
    }

    return { canvas, width: outW, height: outH, originalWidth: width, originalHeight: height, rawScale };
}

/**
 * Free a temporary HTMLCanvasElement immediately to keep mobile memory low.
 */
export function releaseCanvas(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (e) {}
}

/**
 * Stage 1: Analyze image geometry, theme (dark vs light), contrast, and sharpness/blur.
 */
export function analyzeImageMetrics(sourceCanvas) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    const hist = new Uint32Array(256);
    let lumSum = 0;
    let sampleCount = 0;
    const step = Math.max(1, Math.floor((w * h) / 60000));

    for (let p = 0; p < w * h; p += step) {
        const i = p * 4;
        const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
        hist[lum]++;
        lumSum += lum;
        sampleCount++;
    }

    const meanLuminance = sampleCount ? (lumSum / sampleCount) : 240;
    const isDarkTheme = meanLuminance < 126;

    // Percentile p2 and p98 for adaptive contrast stretching
    const findPercentile = (frac) => {
        const target = sampleCount * frac;
        let acc = 0;
        for (let b = 0; b < 256; b++) {
            acc += hist[b];
            if (acc >= target) return b;
        }
        return 255;
    };
    const p2 = findPercentile(0.02);
    const p98 = findPercentile(0.98);
    const contrastSpan = Math.max(1, p98 - p2);

    // Quick Laplacian variance sharpness estimate on center region
    let lapSum = 0;
    let lapSqSum = 0;
    let lapCnt = 0;
    const yStep = Math.max(2, Math.floor(h / 120));
    const xStep = Math.max(2, Math.floor(w / 80));
    const lumAt = (x, y) => {
        const idx = (y * w + x) * 4;
        return 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
    };
    for (let y = 2; y < h - 2; y += yStep) {
        for (let x = 2; x < w - 2; x += xStep) {
            const c = lumAt(x, y);
            const lap = Math.abs(4 * c - lumAt(x - 1, y) - lumAt(x + 1, y) - lumAt(x, y - 1) - lumAt(x, y + 1));
            lapSum += lap;
            lapSqSum += lap * lap;
            lapCnt++;
        }
    }
    const lapMean = lapCnt ? (lapSum / lapCnt) : 0;
    const sharpnessScore = lapCnt ? Math.sqrt(Math.max(0, (lapSqSum / lapCnt) - lapMean * lapMean)) : 0;

    return {
        width: w,
        height: h,
        aspectRatio: Number((h / Math.max(1, w)).toFixed(2)),
        orientation: h >= w ? 'portrait' : 'landscape',
        meanLuminance: Number(meanLuminance.toFixed(1)),
        isDarkTheme,
        p2,
        p98,
        contrastSpan,
        sharpnessScore: Number(sharpnessScore.toFixed(1)),
        isLowRes: w < 700,
        isBlurry: sharpnessScore < 14
    };
}

/**
 * Stage 3: Visual Layout, Table Band, Dark Header & Not-Out Bar Detection
 * Operates on the full uncropped image so we know every visible row BEFORE OCR runs.
 */
export function detectVisualTableStructure(sourceCanvas, metrics) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    const isDark = metrics.isDarkTheme;

    // 1. Build color-isolated luminance buffer: darkens chromatic text (CREX orange dismissals, blue links)
    const enhanced = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
        const i = p * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const sat = maxC - minC;
        let lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (isDark) lum = 255 - lum;
        enhanced[p] = clampByte(Math.round(lum - 0.55 * sat));
    }

    // 2. Detect narrow left-margin vertical Not-Out accent bars (e.g., CREX orange/amber bar at x ~ 1.5%-4.2%)
    const barX0 = Math.max(2, Math.floor(w * 0.012));
    const barX1 = Math.max(barX0 + 5, Math.floor(w * 0.045));
    const checkWideX1 = Math.min(w - 1, Math.floor(w * 0.12));
    const barRowHits = [];

    for (let y = Math.floor(h * 0.05); y < Math.floor(h * 0.98); y++) {
        let satPx = 0;
        for (let x = barX0; x <= barX1; x++) {
            const idx = (y * w + x) * 4;
            const r = d[idx], g = d[idx + 1], b = d[idx + 2];
            const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const sat = maxC - minC;
            if (sat > 38) satPx++;
        }
        if (satPx >= 2) barRowHits.push(y);
    }

    const notOutBars = [];
    if (barRowHits.length > 0) {
        let start = barRowHits[0];
        let prev = barRowHits[0];
        const pushBarIfValid = (y0, y1) => {
            const bh = y1 - y0 + 1;
            const minH = Math.max(10, Math.round(h * 0.012));
            const maxH = Math.max(60, Math.round(h * 0.075));
            if (bh < minH || bh > maxH) return;
            // Verify it's a narrow vertical bar (not a wide team badge or button)
            let wideSat = 0;
            let wideTotal = 0;
            for (let y = y0; y <= y1; y++) {
                for (let x = barX1 + 2; x <= checkWideX1; x++) {
                    const idx = (y * w + x) * 4;
                    const r = d[idx], g = d[idx + 1], b = d[idx + 2];
                    const sat = Math.max(r, g, b) - Math.min(r, g, b);
                    if (sat > 38) wideSat++;
                    wideTotal++;
                }
            }
            if (wideTotal > 0 && (wideSat / wideTotal) < 0.14) {
                notOutBars.push({ x0: Math.max(0, barX0 - 2), x1: Math.min(w - 1, barX1 + 2), y0, y1 });
            }
        };

        for (let k = 1; k < barRowHits.length; k++) {
            if (barRowHits[k] - prev > 4) {
                pushBarIfValid(start, prev);
                start = barRowHits[k];
            }
            prev = barRowHits[k];
        }
        pushBarIfValid(start, prev);
    }

    // 3. Detect dark banner bars (like team innings header "Gulf Giants 163/9 (19.5)")
    const darkBanners = [];
    if (!isDark) {
        const darkRows = [];
        for (let y = 0; y < h; y++) {
            let sum = 0;
            const xStart = Math.floor(w * 0.05);
            const xEnd = Math.floor(w * 0.95);
            for (let x = xStart; x < xEnd; x += 2) {
                const idx = (y * w + x) * 4;
                sum += 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
            }
            const avg = sum / Math.max(1, Math.ceil((xEnd - xStart) / 2));
            if (avg < 98) darkRows.push(y);
        }
        if (darkRows.length > 0) {
            let s = darkRows[0], p = darkRows[0];
            for (let k = 1; k < darkRows.length; k++) {
                if (darkRows[k] - p > 12) {
                    if (p - s >= 14) darkBanners.push({ y0: s, y1: p });
                    s = darkRows[k];
                }
                p = darkRows[k];
            }
            if (p - s >= 14) darkBanners.push({ y0: s, y1: p });
        }
    }

    // 4. Detect horizontal text bands across the full image
    const marginX0 = Math.floor(w * 0.035);
    const marginX1 = Math.floor(w * 0.965);
    const activeYs = [];
    const inkThresh = 195;

    for (let y = Math.floor(h * 0.035); y < Math.floor(h * 0.99); y++) {
        // Skip rows inside dark solid banner bars (they get inverted separately if needed)
        const inBanner = darkBanners.some(b => y >= b.y0 && y <= b.y1);
        if (inBanner) continue;
        let darkPx = 0;
        for (let x = marginX0; x < marginX1; x++) {
            if (enhanced[y * w + x] < inkThresh) darkPx++;
        }
        if (darkPx >= Math.max(4, Math.floor(w * 0.008))) {
            activeYs.push(y);
        }
    }

    const rawBands = [];
    if (activeYs.length > 0) {
        const gapMerge = Math.max(4, Math.round(h * 0.0045));
        let y0 = activeYs[0];
        let prev = activeYs[0];
        const pushBand = (a, b) => {
            const bh = b - a + 1;
            if (bh < Math.max(5, Math.round(h * 0.005))) return;
            // Count horizontal ink clusters (columns) in this band
            const colGap = Math.max(9, Math.round(w * 0.025));
            const colRuns = [];
            let inRun = false;
            let runStart = 0;
            let gap = 0;
            for (let x = marginX0; x < marginX1; x++) {
                let hasInk = false;
                for (let y = a; y <= b; y++) {
                    if (enhanced[y * w + x] < inkThresh) { hasInk = true; break; }
                }
                if (hasInk) {
                    if (!inRun) { inRun = true; runStart = x; }
                    gap = 0;
                } else if (inRun) {
                    gap++;
                    if (gap > colGap) {
                        const runEnd = x - gap;
                        if (runEnd - runStart >= 2) colRuns.push({ x0: runStart, x1: runEnd });
                        inRun = false;
                    }
                }
            }
            if (inRun) {
                const runEnd = marginX1 - 1;
                if (runEnd - runStart >= 2) colRuns.push({ x0: runStart, x1: runEnd });
            }

            const hasNotOutBar = notOutBars.some(nb => !(b < nb.y0 || a > nb.y1));
            const rightSideCols = colRuns.filter(c => c.x0 > w * 0.36).length;
            const hasLeftNameCol = colRuns.some(c => c.x0 < w * 0.25);

            rawBands.push({
                id: rawBands.length,
                y0: a,
                y1: b,
                yMid: (a + b) / 2,
                height: bh,
                colCount: colRuns.length,
                rightSideCols,
                hasLeftNameCol,
                colRuns,
                hasNotOutBar,
                isMultiColumnRow: hasLeftNameCol && rightSideCols >= 4 && colRuns.length >= 5
            });
        };

        for (let k = 1; k < activeYs.length; k++) {
            if (activeYs[k] - prev > gapMerge) {
                pushBand(y0, prev);
                y0 = activeYs[k];
            }
            prev = activeYs[k];
        }
        pushBand(y0, prev);
    }

    return {
        width: w,
        height: h,
        notOutBars,
        darkBanners,
        bands: rawBands,
        multiColumnRows: rawBands.filter(b => b.isMultiColumnRow)
    };
}

/**
 * Plan overlapping horizontal tiles for full-image processing so tall screenshots
 * never exceed mobile memory/canvas limits and never slice a row in half.
 */
export function planOverlappingTiles(width, height, scale) {
    const scaledH = Math.round(height * scale);
    const maxTileScaledH = 2600;
    if (scaledH <= maxTileScaledH) {
        return [{ tileIndex: 0, y0: 0, y1: height, overlapTop: 0, overlapBottom: 0 }];
    }

    const tileSrcH = Math.floor(maxTileScaledH / scale);
    const overlapSrc = Math.max(80, Math.round(tileSrcH * 0.14));
    const step = Math.max(120, tileSrcH - overlapSrc);
    const tiles = [];
    let y = 0;
    let idx = 0;

    while (y < height) {
        const yEnd = Math.min(height, y + tileSrcH);
        tiles.push({
            tileIndex: idx++,
            y0: y,
            y1: yEnd,
            overlapTop: y === 0 ? 0 : overlapSrc,
            overlapBottom: yEnd >= height ? 0 : overlapSrc
        });
        if (yEnd >= height) break;
        y += step;
    }

    return tiles;
}

/**
 * Compute optimal upscaling factor for Tesseract accuracy while staying mobile-RAM safe.
 */
export function computeOptimalScale(width, height) {
    if (width < 520) return 2.8;
    if (width < 750) return 2.3;
    if (width < 1100) return 1.85;
    return 1.5;
}

/**
 * Apply 3x3 unsharp mask sharpening on a single-channel grayscale array.
 */
function applyUnsharpMask(gray, w, h, amount = 0.55) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const yPrev = y > 0 ? y - 1 : 0;
        const yNext = y < h - 1 ? y + 1 : h - 1;
        for (let x = 0; x < w; x++) {
            const xPrev = x > 0 ? x - 1 : 0;
            const xNext = x < w - 1 ? x + 1 : w - 1;
            const idx = y * w + x;
            const blur = (
                gray[yPrev * w + xPrev] + gray[yPrev * w + x] + gray[yPrev * w + xNext] +
                gray[y * w + xPrev]     + gray[idx]           + gray[y * w + xNext] +
                gray[yNext * w + xPrev] + gray[yNext * w + x] + gray[yNext * w + xNext]
            ) / 9;
            const sharp = gray[idx] + amount * (gray[idx] - blur);
            out[idx] = clampByte(Math.round(sharp));
        }
    }
    return out;
}

/**
 * Fast O(W*H) integral-image adaptive local thresholding (Bradley/Sauvola hybrid).
 */
function applyAdaptiveThreshold(gray, w, h, radius = 12, tFrac = 0.11) {
    const intImg = new Float64Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 1; y <= h; y++) {
        let rowSum = 0;
        const gRow = (y - 1) * w;
        const iRow = y * stride;
        const iPrev = (y - 1) * stride;
        for (let x = 1; x <= w; x++) {
            rowSum += gray[gRow + (x - 1)];
            intImg[iRow + x] = intImg[iPrev + x] + rowSum;
        }
    }

    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - radius);
        const y2 = Math.min(h - 1, y + radius);
        for (let x = 0; x < w; x++) {
            const x1 = Math.max(0, x - radius);
            const x2 = Math.min(w - 1, x + radius);
            const area = (x2 - x1 + 1) * (y2 - y1 + 1);
            const sum =
                intImg[(y2 + 1) * stride + (x2 + 1)] -
                intImg[y1 * stride + (x2 + 1)] -
                intImg[(y2 + 1) * stride + x1] +
                intImg[y1 * stride + x1];
            const localMean = sum / area;
            const val = gray[y * w + x];
            // Soft threshold preserves antialiasing better for LSTM Tesseract v5 than harsh 0/255
            if (val < localMean * (1 - tFrac) && val < 215) {
                out[y * w + x] = clampByte(Math.round(val * 0.45));
            } else {
                out[y * w + x] = 255;
            }
        }
    }
    return out;
}

/**
 * Render a preprocessed tile canvas with white edge padding and coordinate mapping info.
 * variant: 'clean_upscaled' | 'color_isolated_crisp' | 'adaptive_threshold'
 */
export function renderPreprocessedTile(sourceCanvas, tile, metrics, visualLayout, variant = 'color_isolated_crisp', customScale = null) {
    const srcW = sourceCanvas.width;
    const cropY = Math.max(0, Math.floor(tile.y0));
    const cropH = Math.max(1, Math.min(sourceCanvas.height - cropY, Math.ceil(tile.y1 - tile.y0)));
    const scale = customScale || computeOptimalScale(srcW, sourceCanvas.height);
    const pad = 20;

    const innerW = Math.min(3000, Math.max(1, Math.round(srcW * scale)));
    const actualScale = innerW / srcW;
    const innerH = Math.max(1, Math.round(cropH * actualScale));

    const canvas = document.createElement('canvas');
    canvas.width = innerW + pad * 2;
    canvas.height = innerH + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // Fill pure white border so edge characters never touch canvas edge
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, cropY, srcW, cropH, pad, pad, innerW, innerH);

    // Erase detected narrow left-margin Not-Out bars so Tesseract doesn't read them as '|' or 'I'
    if (visualLayout?.notOutBars?.length) {
        ctx.fillStyle = metrics.isDarkTheme ? '#000000' : '#ffffff';
        for (const bar of visualLayout.notOutBars) {
            if (bar.y1 < cropY || bar.y0 > cropY + cropH) continue;
            const bx = pad + Math.floor(bar.x0 * actualScale);
            const by = pad + Math.floor((Math.max(cropY, bar.y0) - cropY) * actualScale);
            const bw = Math.ceil((bar.x1 - bar.x0 + 2) * actualScale);
            const bh = Math.ceil((Math.min(cropY + cropH, bar.y1) - Math.max(cropY, bar.y0) + 2) * actualScale);
            ctx.fillRect(bx, by, bw, bh);
        }
    }

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    const cw = canvas.width;
    const ch = canvas.height;
    const isDark = metrics.isDarkTheme;
    const gray = new Uint8Array(cw * ch);

    // Invert dark banner bands individually on light screenshots so team total "163/9 (19.5)" reads cleanly!
    const bannerRangesScaled = (!isDark && visualLayout?.darkBanners?.length)
        ? visualLayout.darkBanners
            .filter(b => !(b.y1 < cropY || b.y0 > cropY + cropH))
            .map(b => ({
                y0: pad + Math.floor((Math.max(cropY, b.y0) - cropY) * actualScale),
                y1: pad + Math.ceil((Math.min(cropY + cropH, b.y1) - cropY) * actualScale)
            }))
        : [];

    const p2 = metrics.p2;
    const span = Math.max(20, metrics.p98 - metrics.p2);

    for (let y = 0; y < ch; y++) {
        const inDarkBanner = bannerRangesScaled.some(b => y >= b.y0 && y <= b.y1);
        for (let x = 0; x < cw; x++) {
            const p = y * cw + x;
            const i = p * 4;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            let lum = 0.299 * r + 0.587 * g + 0.114 * b;

            if (isDark || inDarkBanner) {
                lum = 255 - lum;
            }

            if (variant === 'color_isolated_crisp') {
                const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
                const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
                const sat = maxC - minC;
                // Darken orange/brown/blue colored text on light background
                if (!inDarkBanner) {
                    lum = lum - 0.58 * sat;
                }
                // Mild contrast stretch
                lum = ((lum - 25) / 215) * 255;
            } else if (variant === 'clean_upscaled') {
                if (!inDarkBanner) {
                    lum = ((lum - p2) / span) * 255;
                }
            }
            gray[p] = clampByte(Math.round(lum));
        }
    }

    let finalGray = gray;
    if (variant === 'color_isolated_crisp') {
        finalGray = applyUnsharpMask(gray, cw, ch, metrics.isBlurry ? 0.85 : 0.52);
    } else if (variant === 'adaptive_threshold') {
        const sharp = applyUnsharpMask(gray, cw, ch, 0.45);
        finalGray = applyAdaptiveThreshold(sharp, cw, ch, Math.max(9, Math.round(11 * actualScale / 2)), 0.10);
    }

    for (let p = 0; p < cw * ch; p++) {
        const v = finalGray[p];
        const i = p * 4;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);

    return {
        canvas,
        variant,
        scale: actualScale,
        pad,
        cropY,
        cropH,
        tileIndex: tile.tileIndex,
        mapBBoxToSource(bbox) {
            return {
                x0: Math.max(0, (bbox.x0 - pad) / actualScale),
                y0: Math.max(0, cropY + (bbox.y0 - pad) / actualScale),
                x1: Math.min(srcW, (bbox.x1 - pad) / actualScale),
                y1: Math.min(sourceCanvas.height, cropY + (bbox.y1 - pad) / actualScale)
            };
        }
    };
}

/**
 * Render a zoomed (3.2x) padded crop of a single visual row band (plus optional sub-lines)
 * for targeted Pass-2 / Pass-3 recovery of missed or medium/low-confidence rows.
 */
export function renderRowCropCanvas(sourceCanvas, y0, y1, metrics, visualLayout, variant = 'adaptive_threshold') {
    const padSrcY = Math.max(5, Math.round((y1 - y0) * 0.45));
    const safeY0 = Math.max(0, Math.floor(y0 - padSrcY));
    const safeY1 = Math.min(sourceCanvas.height, Math.ceil(y1 + padSrcY));
    const tile = { tileIndex: -1, y0: safeY0, y1: safeY1 };
    const zoomScale = sourceCanvas.width < 600 ? 3.4 : 2.5;
    return renderPreprocessedTile(sourceCanvas, tile, metrics, visualLayout, variant, zoomScale);
}
