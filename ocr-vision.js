/**
 * PitchStats Pro V97 — Deterministic Offline Computer Vision & RGB/HSV Pipeline
 * Fixes:
 * - Awaits full image decode (img.decode() / createImageBitmap) to prevent 1st-upload blank canvas reads.
 * - Detects CREX dark/light & Cricbuzz dark/light themes, active tab red underline, gold trophy side,
 *   active blue innings pill (1st vs 2nd), amber result banner, and floating bottom-right Discuss bubble.
 * - Always masks Android status bar, bottom home bar, and Discuss bubble so their digits never leak.
 * - Provides 3 deterministic preprocessing profiles for automatic single-click retries (2.2x, 3.0x, binarized)
 *   plus per-cell cropping for CREX Session Table digits-only OCR.
 */

export function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;

    let h = 0;
    if (delta > 1e-6) {
        if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
        else if (max === gn) h = 60 * (((bn - rn) / delta) + 2);
        else h = 60 * (((rn - gn) / delta) + 4);
    }
    if (h < 0) h += 360;

    const s = max <= 1e-6 ? 0 : (delta / max) * 100;
    const v = max * 100;
    return { h, s, v };
}

function medianOfSorted(arr) {
    if (!arr.length) return 0;
    const mid = arr.length >> 1;
    return arr.length % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) * 0.5;
}

/**
 * Fully decodes an image File before canvas drawing.
 * Eliminates the classic mobile 1st-upload race where onload fires before pixels are decoded.
 */
export async function decodeImageFile(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            const bmp = await createImageBitmap(file);
            if (bmp && bmp.width > 0 && bmp.height > 0) return bmp;
        } catch (e) {}
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.decoding = 'sync';
        img.onload = async () => {
            try {
                if (typeof img.decode === 'function') {
                    await img.decode();
                }
            } catch (e) {}
            URL.revokeObjectURL(url);
            if ((img.naturalWidth || img.width) > 0 && (img.naturalHeight || img.height) > 0) {
                resolve(img);
            } else {
                reject(new Error('Decoded image has zero dimensions'));
            }
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Failed to decode screenshot image'));
        };
        img.src = url;
    });
}

export function analyzeImageVisualProfile(imageData) {
    const { width: w, height: h, data } = imageData;
    const bodyLums = [];
    const bodyR = [];
    const bodyG = [];
    const bodyB = [];

    const yBodyStart = Math.floor(h * 0.16);
    const yBodyEnd = Math.floor(h * 0.90);
    const xBodyStart = Math.floor(w * 0.04);
    const xBodyEnd = Math.floor(w * 0.96);
    const step = Math.max(2, Math.floor(Math.min(w, h) / 180));

    let greenHdrCount = 0, greenHdrTotal = 0;
    let blueLeftCount = 0, amberLeftCount = 0, leftTotal = 0;
    let pillLeftBlue = 0, pillLeftTotal = 0;
    let pillRightBlue = 0, pillRightTotal = 0;
    let yellowResHits = 0, yellowResTotal = 0;
    let greenPassHits = 0, redPassHits = 0, passColTotal = 0;

    for (let y = yBodyStart; y < yBodyEnd; y += step) {
        const ro = y * w;
        const ny = y / h;
        for (let x = xBodyStart; x < xBodyEnd; x += step) {
            const nx = x / w;
            const idx = (ro + x) << 2;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            bodyLums.push(lum);
            bodyR.push(r);
            bodyG.push(g);
            bodyB.push(b);

            const hsv = rgbToHsv(r, g, b);
            if (ny < 0.30) {
                greenHdrTotal++;
                if (hsv.h >= 138 && hsv.h <= 188 && hsv.s >= 42 && hsv.v >= 35) greenHdrCount++;
            }
            // Amber/gold match result banner works across collapsed (0.19..0.245) & uncollapsed (0.24..0.295) headers
            if (ny >= 0.19 && ny <= 0.295 && nx >= 0.08 && nx <= 0.92) {
                yellowResTotal++;
                if (hsv.h >= 30 && hsv.h <= 64 && hsv.s >= 28 && hsv.v >= 45) yellowResHits++;
            }
            // Active innings pill button (y = 0.25..0.39)
            if (ny >= 0.25 && ny <= 0.39) {
                if (nx >= 0.04 && nx <= 0.48) {
                    pillLeftTotal++;
                    if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 28) pillLeftBlue++;
                } else if (nx >= 0.52 && nx <= 0.96) {
                    pillRightTotal++;
                    if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 28) pillRightBlue++;
                }
            }
            // Session Pass green (80-150 deg) and red (340-15 deg) column on right
            if (ny >= 0.35 && ny <= 0.87 && nx >= 0.85 && nx <= 0.97) {
                passColTotal++;
                if (hsv.h >= 80 && hsv.h <= 150 && hsv.s >= 28 && hsv.v >= 35) greenPassHits++;
                else if ((hsv.h <= 15 || hsv.h >= 340) && hsv.s >= 28 && hsv.v >= 38) redPassHits++;
            }
            if (ny >= 0.20 && ny <= 0.90 && nx <= 0.48) {
                leftTotal++;
                if (hsv.h >= 184 && hsv.h <= 242 && hsv.s >= 18 && hsv.v >= 28) blueLeftCount++;
                else if (hsv.h >= 22 && hsv.h <= 54 && hsv.s >= 20 && hsv.v >= 35) amberLeftCount++;
            }
        }
    }

    bodyLums.sort((a, b) => a - b);
    bodyR.sort((a, b) => a - b);
    bodyG.sort((a, b) => a - b);
    bodyB.sort((a, b) => a - b);

    const bgLum = medianOfSorted(bodyLums);
    const bgRgb = { r: medianOfSorted(bodyR), g: medianOfSorted(bodyG), b: medianOfSorted(bodyB) };
    const isDark = bgLum < 128;

    const greenRatio = greenHdrTotal > 0 ? greenHdrCount / greenHdrTotal : 0;
    const blueLeftRatio = leftTotal > 0 ? blueLeftCount / leftTotal : 0;
    const amberLeftRatio = leftTotal > 0 ? amberLeftCount / leftTotal : 0;
    const pillLeftRatio = pillLeftTotal > 0 ? pillLeftBlue / pillLeftTotal : 0;
    const pillRightRatio = pillRightTotal > 0 ? pillRightBlue / pillRightTotal : 0;
    const yellowResRatio = yellowResTotal > 0 ? yellowResHits / yellowResTotal : 0;
    const greenPassRatio = passColTotal > 0 ? greenPassHits / passColTotal : 0;
    const redPassRatio = passColTotal > 0 ? redPassHits / passColTotal : 0;

    const hasCrexInningsPill = Math.max(pillLeftRatio, pillRightRatio) >= 0.16;
    const hasSessionPassColors = (greenPassRatio + redPassRatio) >= 0.0020;

    let activeInnings = null;
    if (pillLeftRatio >= 0.16 && pillLeftRatio > pillRightRatio + 0.05) activeInnings = 1;
    else if (pillRightRatio >= 0.16 && pillRightRatio > pillLeftRatio + 0.05) activeInnings = 2;

    let provider = isDark ? 'generic-dark' : 'generic-light';
    if (isDark && bgLum <= 28 && (hasCrexInningsPill || hasSessionPassColors || yellowResRatio >= 0.010)) {
        provider = 'crex-dark';
    } else if (isDark && blueLeftRatio > 0.002) {
        provider = 'cricbuzz-dark';
    } else if (!isDark && (greenRatio > 0.07 || blueLeftRatio > 0.002)) {
        provider = 'cricbuzz-light';
    } else if (!isDark && amberLeftRatio > 0.002) {
        provider = 'crex-light';
    }

    // Detect gold trophy icon next to winner's code (y in 0.105..0.210, left x=0.15..0.42 vs right x=0.58..0.85)
    let trophyLeft = 0, trophyRight = 0;
    const ty0 = Math.floor(h * 0.105), ty1 = Math.floor(h * 0.210);
    for (let y = ty0; y < ty1; y += 2) {
        const ro = y * w;
        for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x += 2) {
            if (x > w * 0.42 && x < w * 0.58) continue;
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            if (hsv.h >= 24 && hsv.h <= 56 && hsv.s >= 45 && hsv.v >= 45) {
                if (x <= w * 0.42) trophyLeft++;
                else trophyRight++;
            }
        }
    }
    const trophySide = trophyLeft > trophyRight + 6 ? 'left' : (trophyRight > trophyLeft + 6 ? 'right' : null);

    // Detect active red tab underline in top nav bar (y in 0.072..0.155)
    let redLineY = null, redMinX = w, redMaxX = 0, redLineHits = 0;
    for (let y = Math.floor(h * 0.072); y < Math.floor(h * 0.155); y++) {
        const ro = y * w;
        let rowHits = 0, rowMin = w, rowMax = 0;
        for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x++) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            if ((hsv.h <= 14 || hsv.h >= 346) && hsv.s >= 48 && hsv.v >= 45) {
                rowHits++;
                if (x < rowMin) rowMin = x;
                if (x > rowMax) rowMax = x;
            }
        }
        if (rowHits > Math.floor(w * 0.09) && rowHits > redLineHits) {
            redLineHits = rowHits;
            redLineY = y / h;
            redMinX = rowMin;
            redMaxX = rowMax;
        }
    }
    const activeTabUnderline = redLineY !== null
        ? { ny: Number(redLineY.toFixed(3)), nx0: Number((redMinX / w).toFixed(3)), nx1: Number((redMaxX / w).toFixed(3)), nxc: Number(((redMinX + redMaxX) / (2 * w)).toFixed(3)) }
        : null;

    // Detect floating bottom-right Discuss/chat bubble (saturated red-blue gradient circle/pill at x=0.66..0.98, y=0.865..0.968)
    let discSatHits = 0, discTotal = 0;
    const dy0 = Math.floor(h * 0.868), dy1 = Math.floor(h * 0.965);
    const dx0 = Math.floor(w * 0.66), dx1 = Math.floor(w * 0.975);
    for (let y = dy0; y < dy1; y += 2) {
        const ro = y * w;
        for (let x = dx0; x < dx1; x += 2) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            discTotal++;
            if (hsv.s >= 32 && hsv.v >= 35) discSatHits++;
        }
    }
    const discussBubbleBox = (discTotal > 0 && discSatHits / discTotal >= 0.07)
        ? { nx0: 0.66, ny0: 0.865, nx1: 0.99, ny1: 0.975 }
        : null;

    // Detect Cricbuzz floating "Move to top" dark pill
    let floatingPillBox = null;
    if (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light') {
        let pillDark = 0, pillTotal = 0;
        for (let y = Math.floor(h * 0.145); y < Math.floor(h * 0.198); y += 2) {
            const ro = y * w;
            for (let x = Math.floor(w * 0.36); x < Math.floor(w * 0.64); x += 2) {
                const idx = (ro + x) << 2;
                const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
                pillTotal++;
                if (lum < 24) pillDark++;
            }
        }
        if (pillTotal > 0 && pillDark / pillTotal > 0.42) {
            floatingPillBox = { nx0: 0.34, ny0: 0.140, nx1: 0.66, ny1: 0.205 };
        }
    }

    // Detect CREX Light left-margin orange not-out vertical bars
    const crexNotOutBars = [];
    if (provider === 'crex-light' || (!isDark && amberLeftRatio > 0.001)) {
        const mx0 = Math.max(0, Math.floor(w * 0.012));
        const mx1 = Math.min(w, Math.ceil(w * 0.048));
        let inBar = false, barStart = 0, lastHit = 0;
        for (let y = Math.floor(h * 0.14); y < Math.floor(h * 0.94); y++) {
            const ro = y * w;
            let hits = 0;
            for (let x = mx0; x < mx1; x++) {
                const idx = (ro + x) << 2;
                const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
                if (hsv.h >= 18 && hsv.h <= 52 && hsv.s >= 45 && hsv.v >= 40) hits++;
            }
            if (hits >= 2) {
                if (!inBar) { inBar = true; barStart = y; }
                lastHit = y;
            } else if (inBar && y - lastHit > Math.max(4, Math.floor(h * 0.006))) {
                if (lastHit - barStart >= Math.max(6, Math.floor(h * 0.008))) {
                    crexNotOutBars.push({ ny0: barStart / h, ny1: lastHit / h, nyc: ((barStart + lastHit) * 0.5) / h });
                }
                inBar = false;
            }
        }
        if (inBar && lastHit - barStart >= Math.max(6, Math.floor(h * 0.008))) {
            crexNotOutBars.push({ ny0: barStart / h, ny1: lastHit / h, nyc: ((barStart + lastHit) * 0.5) / h });
        }
    }

    const aspectRatio = h / Math.max(1, w);
    const aspectBucket = aspectRatio >= 2.1 ? 'tall_20_9' : (aspectRatio >= 1.85 ? 'std_19_9' : 'compact');

    return {
        width: w,
        height: h,
        aspectRatio: Math.round(aspectRatio * 100) / 100,
        aspectBucket,
        isDark,
        theme: isDark ? 'dark' : 'light',
        provider,
        activeInnings,
        trophySide,
        activeTabUnderline,
        hasCrexInningsPill,
        hasSessionPassColors,
        hasYellowResultBanner: yellowResRatio >= 0.010,
        discussBubbleBox,
        floatingPillBox,
        crexNotOutBars,
        bgLum: Math.round(bgLum * 10) / 10,
        bgRgb
    };
}

/**
 * Deterministic 3-strategy preprocessor for dark/light CREX & Cricbuzz screenshots.
 * Modes:
 *   - 'chroma_invert_2x'       (Pass 1: 2.2x-2.6x chroma-boosted dark-on-white + unsharp mask)
 *   - 'grayscale_invert_3x'    (Pass 2: 3.0x crisp grayscale invert for tiny decimals like "0.4" & "1.0")
 *   - 'adaptive_binarize_2_5x' (Pass 3: 2.5x clean binary threshold for low-res / noisy images)
 */
export function buildEnhancedOcrCanvas(sourceCanvas, visualProfile, strategy = 'chroma_invert_2x') {
    const srcW = sourceCanvas.width;
    const srcH = sourceCanvas.height;

    let baseScale = srcW <= 600 ? 2.5 : (srcW <= 1100 ? 2.0 : 1.5);
    if (strategy === 'grayscale_invert_3x') baseScale = srcW <= 600 ? 3.0 : (srcW <= 1100 ? 2.5 : 1.8);
    else if (strategy === 'adaptive_binarize_2_5x') baseScale = srcW <= 600 ? 2.6 : (srcW <= 1100 ? 2.2 : 1.6);

    const outW = Math.min(2800, Math.max(1, Math.round(srcW * baseScale)));
    const outH = Math.min(4400, Math.max(1, Math.round(srcH * baseScale)));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, 0, 0, outW, outH);

    const imgData = ctx.getImageData(0, 0, outW, outH);
    const d = imgData.data;
    const { floatingPillBox, discussBubbleBox, provider, hasSessionPassColors } = visualProfile;

    // Row-by-row background RGB estimation
    const rowBgR = new Float32Array(outH);
    const rowBgG = new Float32Array(outH);
    const rowBgB = new Float32Array(outH);
    const sampleXs = [0.015, 0.435, 0.565, 0.665, 0.755, 0.845, 0.985].map(f => Math.min(outW - 1, Math.floor(outW * f)));

    for (let y = 0; y < outH; y++) {
        const ro = y * outW;
        const rs = [], gs = [], bs = [];
        for (let k = 0; k < sampleXs.length; k++) {
            const idx = (ro + sampleXs[k]) << 2;
            rs.push(d[idx]); gs.push(d[idx + 1]); bs.push(d[idx + 2]);
        }
        rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
        const m = rs.length >> 1;
        rowBgR[y] = rs[m]; rowBgG[y] = gs[m]; rowBgB[y] = bs[m];
    }

    // Strict UI Chrome Masks: Android status bar (y < 0.044), bottom home bar (y > 0.972),
    // floating Discuss bubble, Cricbuzz "Move to top" pill, right-edge chevrons
    const topBarY = Math.floor(outH * 0.044);
    const bottomBarY = Math.floor(outH * 0.972);
    const chevronMaskX = (!hasSessionPassColors && (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light' || provider === 'crex-dark'))
        ? Math.floor(outW * 0.946)
        : outW;
    const pillPx = floatingPillBox ? {
        x0: Math.floor(floatingPillBox.nx0 * outW), y0: Math.floor(floatingPillBox.ny0 * outH),
        x1: Math.ceil(floatingPillBox.nx1 * outW), y1: Math.ceil(floatingPillBox.ny1 * outH)
    } : null;
    const discPx = discussBubbleBox ? {
        x0: Math.floor(discussBubbleBox.nx0 * outW), y0: Math.floor(discussBubbleBox.ny0 * outH),
        x1: Math.ceil(discussBubbleBox.nx1 * outW), y1: Math.ceil(discussBubbleBox.ny1 * outH)
    } : null;

    const lumBuf = new Uint8ClampedArray(outW * outH);
    for (let y = 0; y < outH; y++) {
        const ro = y * outW;
        if (y < topBarY || y > bottomBarY) {
            lumBuf.fill(255, ro, ro + outW);
            continue;
        }
        const bR = rowBgR[y], bG = rowBgG[y], bB = rowBgB[y];
        const bLum = 0.299 * bR + 0.587 * bG + 0.114 * bB;

        for (let x = 0; x < outW; x++) {
            if (pillPx && x >= pillPx.x0 && x <= pillPx.x1 && y >= pillPx.y0 && y <= pillPx.y1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            if (discPx && x >= discPx.x0 && x <= discPx.x1 && y >= discPx.y0 && y <= discPx.y1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            if (x >= chevronMaskX && y > outH * 0.25 && y < outH * 0.94) {
                const idxC = (ro + x) << 2;
                const cLum = 0.299 * d[idxC] + 0.587 * d[idxC + 1] + 0.114 * d[idxC + 2];
                if (Math.abs(cLum - bLum) < 135) {
                    lumBuf[ro + x] = 255;
                    continue;
                }
            }

            const idx = (ro + x) << 2;
            const r = d[idx], g = d[idx + 1], b = d[idx + 2];
            const dr = r - bR, dg = g - bG, db = b - bB;
            const grayDist = Math.abs((0.299 * r + 0.587 * g + 0.114 * b) - bLum);

            if (strategy === 'grayscale_invert_3x') {
                const eff = Math.max(grayDist * 1.35, Math.sqrt(dr * dr + dg * dg + db * db) * 1.15);
                lumBuf[ro + x] = eff <= 16 ? 255 : (eff >= 88 ? 0 : Math.round(255 * (1 - (eff - 16) / 72)));
            } else if (strategy === 'adaptive_binarize_2_5x') {
                const eff = Math.max(grayDist * 1.25, Math.sqrt(dr * dr * 1.25 + dg * dg * 1.2 + db * db * 1.7));
                lumBuf[ro + x] = eff >= 42 ? 0 : 255;
            } else {
                const chromaDist = Math.sqrt((dr * dr * 1.30) + (dg * dg * 1.25) + (db * db * 1.80));
                const effSignal = Math.max(grayDist * 1.15, chromaDist * 1.15);
                if (effSignal <= 14) lumBuf[ro + x] = 255;
                else if (effSignal >= 95) lumBuf[ro + x] = 0;
                else {
                    const t = (effSignal - 14) / 81;
                    const s = t * t * (3 - 2 * t);
                    lumBuf[ro + x] = Math.round(255 * (1 - s));
                }
            }
        }
    }

    // Light 3x3 unsharp mask for non-binarized strategies
    if (strategy !== 'adaptive_binarize_2_5x') {
        for (let y = 1; y < outH - 1; y++) {
            const ro = y * outW;
            for (let x = 1; x < outW - 1; x++) {
                const p = ro + x;
                const center = lumBuf[p];
                const blur = (lumBuf[p - outW] + lumBuf[p + outW] + lumBuf[p - 1] + lumBuf[p + 1] + center * 2) / 6;
                const sharp = Math.max(0, Math.min(255, Math.round(center + (center - blur) * 0.65)));
                const idx = p << 2;
                d[idx] = d[idx + 1] = d[idx + 2] = sharp;
                d[idx + 3] = 255;
            }
        }
    } else {
        for (let p = 0; p < lumBuf.length; p++) {
            const idx = p << 2;
            d[idx] = d[idx + 1] = d[idx + 2] = lumBuf[p];
            d[idx + 3] = 255;
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return { canvas: outCanvas, scaleX: outW / srcW, scaleY: outH / srcH, width: outW, height: outH, strategy };
}

/**
 * Crops a single cell (normalized box), upscales 2.8x, grayscales, inverts (for dark theme),
 * and returns a clean padded canvas for single-line digits-only Tesseract OCR (PSM 7).
 */
export function buildCroppedCellCanvas(sourceCanvas, normBox, isDark = true) {
    const sw = sourceCanvas.width;
    const sh = sourceCanvas.height;
    const sx = Math.max(0, Math.floor(normBox.nx0 * sw));
    const sy = Math.max(0, Math.floor(normBox.ny0 * sh));
    const cw = Math.max(4, Math.min(sw - sx, Math.ceil((normBox.nx1 - normBox.nx0) * sw)));
    const ch = Math.max(4, Math.min(sh - sy, Math.ceil((normBox.ny1 - normBox.ny0) * sh)));

    const scale = 2.8;
    const pad = 12;
    const outW = Math.round(cw * scale) + pad * 2;
    const outH = Math.round(ch * scale) + pad * 2;

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, sx, sy, cw, ch, pad, pad, Math.round(cw * scale), Math.round(ch * scale));

    const imgData = ctx.getImageData(pad, pad, Math.round(cw * scale), Math.round(ch * scale));
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        // Boost green/red/white text equally via max channel on dark theme
        let v = isDark ? (255 - Math.max(r, g, b)) : (0.299 * r + 0.587 * g + 0.114 * b);
        v = v < 120 ? 0 : (v > 205 ? 255 : Math.round(((v - 120) / 85) * 255));
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
    }
    ctx.putImageData(imgData, pad, pad);
    return canvas;
}

export function classifyWordBoxColor(origImageData, normBox, visualProfile) {
    const { width: w, height: h, data } = origImageData;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor(normBox.nx0 * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(normBox.ny0 * h)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil(normBox.nx1 * w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil(normBox.ny1 * h)));

    const bgRs = [], bgGs = [], bgBs = [];
    for (let x = x0; x < x1; x++) {
        const iTop = (y0 * w + x) << 2;
        const iBot = ((y1 - 1) * w + x) << 2;
        bgRs.push(data[iTop], data[iBot]);
        bgGs.push(data[iTop + 1], data[iBot + 1]);
        bgBs.push(data[iTop + 2], data[iBot + 2]);
    }
    bgRs.sort((a, b) => a - b); bgGs.sort((a, b) => a - b); bgBs.sort((a, b) => a - b);
    const m = bgRs.length >> 1;
    const bgR = bgRs[m] ?? visualProfile.bgRgb.r;
    const bgG = bgGs[m] ?? visualProfile.bgRgb.g;
    const bgB = bgBs[m] ?? visualProfile.bgRgb.b;
    const localBgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

    const fgPixels = [];
    for (let y = y0; y < y1; y++) {
        const ro = y * w;
        for (let x = x0; x < x1; x++) {
            const idx = (ro + x) << 2;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const dist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
            if (dist >= 22) {
                const hsv = rgbToHsv(r, g, b);
                fgPixels.push({ r, g, b, dist, h: hsv.h, s: hsv.s, v: hsv.v });
            }
        }
    }

    if (fgPixels.length === 0) {
        return { tag: 'neutral_text', hueDeg: 0, satPct: 0, valPct: Math.round((localBgLum / 255) * 100), contrastDelta: 0, localBgLum: Math.round(localBgLum) };
    }

    fgPixels.sort((a, b) => b.dist - a.dist);
    const top = fgPixels.slice(0, Math.max(3, Math.floor(fgPixels.length * 0.35)));
    const medDist = top[top.length >> 1].dist;

    const hues = top.map(p => p.h).sort((a, b) => a - b);
    const sats = top.map(p => p.s).sort((a, b) => a - b);
    const vals = top.map(p => p.v).sort((a, b) => a - b);
    const hueDeg = Math.round(hues[hues.length >> 1]);
    const satPct = Math.round(sats[sats.length >> 1]);
    const valPct = Math.round(vals[vals.length >> 1]);

    const boxW = normBox.nx1 - normBox.nx0;
    const bgHsv = rgbToHsv(bgR, bgG, bgB);
    const isBluePillBg = bgHsv.h >= 190 && bgHsv.h <= 238 && bgHsv.s >= 45 && bgHsv.v >= 25;
    const isHeaderBg = isBluePillBg || (visualProfile.isDark
        ? (localBgLum < visualProfile.bgLum - 18)
        : (bgHsv.s > 35 || localBgLum < visualProfile.bgLum - 22));

    let tag = 'neutral_text';
    if (isBluePillBg) {
        tag = 'innings_pill_active';
    } else if (isHeaderBg) {
        tag = 'header_banner';
    } else if (hueDeg >= 80 && hueDeg <= 150 && satPct >= 26 && normBox.nxc > 0.78) {
        tag = 'pass_green';
    } else if ((hueDeg <= 15 || hueDeg >= 340) && satPct >= 26 && normBox.nxc > 0.78) {
        tag = 'pass_red';
    } else if (hueDeg >= 28 && hueDeg <= 64 && satPct >= 26 && normBox.nyc >= 0.17 && normBox.nyc <= 0.31) {
        tag = 'result_gold';
    } else if (hueDeg >= 140 && hueDeg <= 185 && satPct >= 30 && boxW < 0.045) {
        tag = 'arrow_accent';
    } else if (hueDeg >= 184 && hueDeg <= 240 && satPct >= 18) {
        tag = 'player_link_blue';
    } else if (hueDeg >= 20 && hueDeg <= 56 && satPct >= 18) {
        tag = 'dismissal_amber';
    } else if (satPct < 16) {
        if (medDist >= 90) tag = 'stat_primary';
        else if (medDist >= 55) tag = 'stat_secondary';
        else tag = 'dismissal_muted';
    }

    return { tag, hueDeg, satPct, valPct, contrastDelta: Math.round(medDist), localBgLum: Math.round(localBgLum) };
}
