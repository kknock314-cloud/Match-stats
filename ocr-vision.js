/**
 * PitchStats Pro V98 — Lossless Full-Resolution Offline CV & RGB/HSV Pipeline (Addendum v3)
 *
 * Image Quality Guarantees (Section 2):
 * 1. Decodes original File at FULL NATIVE resolution (`createImageBitmap(file)` with NO resize option).
 *    NEVER downscales original pixels and NEVER re-encodes as JPEG before OCR.
 * 2. Low-resolution copy (max 540px wide) is used ONLY for layout & colour probing.
 *    All OCR strips and cell crops are cut directly from the ORIGINAL full-resolution source!
 * 3. Upward-only enhancement:
 *    - If image width < 1080 OR estimated digit height < 28px -> upscale 2x–3x (bicubic / imageSmoothingQuality='high').
 *    - If image width >= 1080 -> Pass 1 runs at 1.0x native lossless (or 1.5x on Pass 2/3 when confidence is low).
 *    - Never scales downward (< 1.0) and never distorts aspect ratio.
 * 4. Very tall images (height > 4000px): split into overlapping lossless vertical strips (<= 2400px tall)
 *    instead of downscaling the whole image.
 * 5. Dynamic sticky-zone detection: finds the exact bottom edge of the deep-blue innings selector pills
 *    (`stickyBottomY`) while distinguishing them from the narrower right-side "Watch Recap" button inside AI Recap.
 * 6. Right-edge chevron mask starts at x >= 0.954 (safely past FOW Over ~0.926, Batting SR ~0.933, Bowling Eco ~0.930).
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
 * Decodes original file at FULL NATIVE resolution (no resize option, lossless).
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
                if (typeof img.decode === 'function') await img.decode();
            } catch (e) {}
            URL.revokeObjectURL(url);
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;
            if (w > 0 && h > 0) resolve(img);
            else reject(new Error('Decoded image has zero dimensions'));
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Failed to decode screenshot image'));
        };
        img.src = url;
    });
}

/**
 * Builds a fast low-res copy ONLY for layout/HSV visual profiling.
 * NEVER fed to Tesseract OCR!
 */
export function buildLayoutProbeImageData(source) {
    const origW = source.width || source.naturalWidth || 0;
    const origH = source.height || source.naturalHeight || 0;
    const probeScale = origW > 540 ? (540 / origW) : 1;
    const pw = Math.max(1, Math.round(origW * probeScale));
    const ph = Math.max(1, Math.round(origH * probeScale));

    const c = document.createElement('canvas');
    c.width = pw;
    c.height = ph;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, origW, origH, 0, 0, pw, ph);
    const imgData = ctx.getImageData(0, 0, pw, ph);
    c.width = c.height = 0;
    return { imageData: imgData, originalWidth: origW, originalHeight: origH };
}

export function analyzeImageVisualProfile(imageData, originalWidth = null, originalHeight = null) {
    const { width: w, height: h, data } = imageData;
    const origW = originalWidth || w;
    const origH = originalHeight || h;

    const bodyLums = [], bodyR = [], bodyG = [], bodyB = [];
    const yBodyStart = Math.floor(h * 0.16);
    const yBodyEnd = Math.floor(h * 0.90);
    const xBodyStart = Math.floor(w * 0.04);
    const xBodyEnd = Math.floor(w * 0.96);
    const step = Math.max(1, Math.floor(Math.min(w, h) / 180));

    let greenHdrCount = 0, greenHdrTotal = 0;
    let blueLeftCount = 0, amberLeftCount = 0, leftTotal = 0;
    let yellowResHits = 0, yellowResTotal = 0;
    let greenPassHits = 0, redPassHits = 0, passColTotal = 0;

    for (let y = yBodyStart; y < yBodyEnd; y += step) {
        const ro = y * w;
        const ny = y / h;
        for (let x = xBodyStart; x < xBodyEnd; x += step) {
            const nx = x / w;
            const idx = (ro + x) << 2;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            bodyLums.push(0.299 * r + 0.587 * g + 0.114 * b);
            bodyR.push(r); bodyG.push(g); bodyB.push(b);

            const hsv = rgbToHsv(r, g, b);
            if (ny < 0.30) {
                greenHdrTotal++;
                if (hsv.h >= 138 && hsv.h <= 188 && hsv.s >= 42 && hsv.v >= 35) greenHdrCount++;
            }
            if (ny >= 0.19 && ny <= 0.295 && nx >= 0.08 && nx <= 0.92) {
                yellowResTotal++;
                if (hsv.h >= 30 && hsv.h <= 64 && hsv.s >= 28 && hsv.v >= 45) yellowResHits++;
            }
            if (ny >= 0.35 && ny <= 0.88 && nx >= 0.86 && nx <= 0.96) {
                passColTotal++;
                if (hsv.h >= 80 && hsv.h <= 150 && hsv.s >= 26 && hsv.v >= 34) greenPassHits++;
                else if ((hsv.h <= 15 || hsv.h >= 340) && hsv.s >= 26 && hsv.v >= 36) redPassHits++;
            }
            if (ny >= 0.20 && ny <= 0.90 && nx <= 0.48) {
                leftTotal++;
                if (hsv.h >= 184 && hsv.h <= 242 && hsv.s >= 18 && hsv.v >= 28) blueLeftCount++;
                else if (hsv.h >= 22 && hsv.h <= 54 && hsv.s >= 20 && hsv.v >= 35) amberLeftCount++;
            }
        }
    }

    bodyLums.sort((a, b) => a - b); bodyR.sort((a, b) => a - b); bodyG.sort((a, b) => a - b); bodyB.sort((a, b) => a - b);
    const bgLum = medianOfSorted(bodyLums);
    const bgRgb = { r: medianOfSorted(bodyR), g: medianOfSorted(bodyG), b: medianOfSorted(bodyB) };
    const isDark = bgLum < 128;

    // Detect deep-blue CREX selected innings pill (must span >= 32% of screen width inside left 0.04..0.48 OR right 0.50..0.96!)
    // This cleanly rejects the narrower "Watch Recap" button (width ~25% at x=0.67..0.94) inside AI Recap!
    let leftPillRows = [], rightPillRows = [];
    let watchRecapRows = [];
    for (let y = Math.floor(h * 0.22); y < Math.floor(h * 0.40); y++) {
        const ro = y * w;
        let lHits = 0, rHits = 0, rWatchHits = 0;
        for (let x = Math.floor(w * 0.04); x < Math.floor(w * 0.48); x++) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 26) lHits++;
        }
        for (let x = Math.floor(w * 0.50); x < Math.floor(w * 0.96); x++) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 26) {
                rHits++;
                if (x >= w * 0.66) rWatchHits++;
            }
        }
        const halfW = w * 0.44;
        if (lHits >= halfW * 0.72) leftPillRows.push(y);
        if (rHits >= halfW * 0.72) rightPillRows.push(y);
        else if (rWatchHits >= w * 0.16 && rHits < halfW * 0.70) watchRecapRows.push(y);
    }

    let activeInnings = null;
    let inningsPillBox = null;
    let stickyBottomY = null;
    const minPillHeight = Math.max(8, Math.floor(h * 0.025));

    if (leftPillRows.length >= minPillHeight && leftPillRows.length >= rightPillRows.length) {
        activeInnings = 1;
        inningsPillBox = { ny0: leftPillRows[0] / h, ny1: leftPillRows[leftPillRows.length - 1] / h, side: 'left' };
        stickyBottomY = Number((inningsPillBox.ny1 + 0.008).toFixed(4));
    } else if (rightPillRows.length >= minPillHeight) {
        activeInnings = 2;
        inningsPillBox = { ny0: rightPillRows[0] / h, ny1: rightPillRows[rightPillRows.length - 1] / h, side: 'right' };
        stickyBottomY = Number((inningsPillBox.ny1 + 0.008).toFixed(4));
    }

    // Detect "AI Recap" card box (y = 0.22..0.32 when Watch Recap blue pill detected and NO innings pills)
    let aiRecapBox = null;
    if (!inningsPillBox && watchRecapRows.length >= Math.max(6, Math.floor(h * 0.015))) {
        const y0 = Math.max(0.215, (watchRecapRows[0] / h) - 0.020);
        const y1 = Math.min(0.340, (watchRecapRows[watchRecapRows.length - 1] / h) + 0.032);
        aiRecapBox = { nx0: 0.02, ny0: Number(y0.toFixed(4)), nx1: 0.98, ny1: Number(y1.toFixed(4)) };
    }

    const greenRatio = greenHdrTotal > 0 ? greenHdrCount / greenHdrTotal : 0;
    const blueLeftRatio = leftTotal > 0 ? blueLeftCount / leftTotal : 0;
    const amberLeftRatio = leftTotal > 0 ? amberLeftCount / leftTotal : 0;
    const yellowResRatio = yellowResTotal > 0 ? yellowResHits / yellowResTotal : 0;
    const greenPassRatio = passColTotal > 0 ? greenPassHits / passColTotal : 0;
    const redPassRatio = passColTotal > 0 ? redPassHits / passColTotal : 0;

    const hasCrexInningsPill = !!inningsPillBox;
    const hasSessionPassColors = (greenPassRatio + redPassRatio) >= 0.0018;

    let provider = isDark ? 'generic-dark' : 'generic-light';
    if (isDark && bgLum <= 28 && (hasCrexInningsPill || hasSessionPassColors || yellowResRatio >= 0.009 || !!aiRecapBox)) {
        provider = 'crex-dark';
    } else if (isDark && blueLeftRatio > 0.002) {
        provider = 'cricbuzz-dark';
    } else if (!isDark && (greenRatio > 0.07 || blueLeftRatio > 0.002)) {
        provider = 'cricbuzz-light';
    } else if (!isDark && amberLeftRatio > 0.002) {
        provider = 'crex-light';
    }

    // Gold trophy icon next to winner's code
    let trophyLeft = 0, trophyRight = 0;
    for (let y = Math.floor(h * 0.105); y < Math.floor(h * 0.210); y += 2) {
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
    const trophySide = trophyLeft > trophyRight + 5 ? 'left' : (trophyRight > trophyLeft + 5 ? 'right' : null);

    // Active tab coral underline (#F26D6D) in top nav bar
    let redLineY = null, redMinX = w, redMaxX = 0, redLineHits = 0;
    for (let y = Math.floor(h * 0.070); y < Math.floor(h * 0.155); y++) {
        const ro = y * w;
        let rowHits = 0, rowMin = w, rowMax = 0;
        for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x++) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            if ((hsv.h <= 15 || hsv.h >= 345) && hsv.s >= 45 && hsv.v >= 45) {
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

    // Floating bottom-right Discuss/chat bubble (x: 0.66..0.99, y: 0.865..0.975)
    let discSatHits = 0, discTotal = 0;
    for (let y = Math.floor(h * 0.868); y < Math.floor(h * 0.965); y += 2) {
        const ro = y * w;
        for (let x = Math.floor(w * 0.66); x < Math.floor(w * 0.975); x += 2) {
            const idx = (ro + x) << 2;
            const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
            discTotal++;
            if (hsv.s >= 32 && hsv.v >= 35) discSatHits++;
        }
    }
    const discussBubbleBox = (discTotal > 0 && discSatHits / discTotal >= 0.065)
        ? { nx0: 0.66, ny0: 0.865, nx1: 0.99, ny1: 0.975 }
        : null;

    // Cricbuzz floating "Move to top" dark pill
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

    // CREX Light left-margin orange not-out vertical bars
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

    const aspectRatio = origH / Math.max(1, origW);
    const aspectBucket = aspectRatio >= 2.1 ? 'tall_20_9' : (aspectRatio >= 1.85 ? 'std_19_9' : 'compact');

    return {
        width: origW,
        height: origH,
        probeWidth: w,
        probeHeight: h,
        aspectRatio: Math.round(aspectRatio * 100) / 100,
        aspectBucket,
        isDark,
        theme: isDark ? 'dark' : 'light',
        provider,
        activeInnings,
        inningsPillBox,
        stickyBottomY,
        gestureTopY: 0.968,
        aiRecapBox,
        trophySide,
        activeTabUnderline,
        hasCrexInningsPill,
        hasSessionPassColors,
        hasYellowResultBanner: yellowResRatio >= 0.009,
        discussBubbleBox,
        floatingPillBox,
        crexNotOutBars,
        bgLum: Math.round(bgLum * 10) / 10,
        bgRgb
    };
}

/**
 * Computes upward-only scale factor (Section 2):
 * - NEVER < 1.0 (never downscales original image!)
 * - Width < 1080 or estimated digit height < 28px -> upscale 2.0x–3.0x!
 * - Width >= 1080 -> 1.0x native lossless on Pass 1, 1.5x upward on Pass 2/3 when confidence is low.
 */
export function computeUpwardScaleFactor(origW, strategy = 'native_chroma_invert') {
    const estDigitPx = origW * (30 / 1080); // CREX grey text ~30px at 1080w
    const needsUpscale = origW < 1080 || estDigitPx < 28;

    if (needsUpscale) {
        const targetW = strategy === 'upscale_sharpen_high' ? 2160 : (strategy === 'adaptive_binarize' ? 1800 : 1620);
        const factor = Math.max(2.0, Math.min(3.0, targetW / Math.max(1, origW)));
        return Number(factor.toFixed(2));
    }

    // Native >= 1080px: NEVER downscale! 1.0x lossless on Pass 1, mild 1.5x upward on retry passes.
    if (strategy === 'upscale_sharpen_high') return 1.5;
    if (strategy === 'adaptive_binarize') return 1.35;
    return 1.0;
}

/**
 * Builds 1 or more lossless full-resolution (or upward-scaled) OCR strip canvases directly from ORIGINAL source pixels.
 * Very tall images (origH > 4000px) are split into overlapping horizontal strips instead of downscaling!
 */
export function buildFullResOcrStrips(source, visualProfile, strategy = 'native_chroma_invert') {
    const origW = source.width || source.naturalWidth || 0;
    const origH = source.height || source.naturalHeight || 0;
    const scaleFactor = computeUpwardScaleFactor(origW, strategy);

    const maxStripSrcH = origH > 4000 ? 2200 : origH;
    const overlapSrcH = origH > 4000 ? 160 : 0;

    const strips = [];
    let sy = 0;
    while (sy < origH) {
        const sh = Math.min(maxStripSrcH, origH - sy);
        const outW = Math.max(1, Math.round(origW * scaleFactor));
        const outH = Math.max(1, Math.round(sh * scaleFactor));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, sy, origW, sh, 0, 0, outW, outH);

        enhanceCanvasInPlace(ctx, outW, outH, sy / origH, (sy + sh) / origH, visualProfile, strategy);

        strips.push({
            canvas,
            srcY0: sy,
            srcY1: sy + sh,
            normY0: sy / origH,
            normY1: (sy + sh) / origH,
            width: outW,
            height: outH,
            scaleFactor
        });

        if (sy + sh >= origH) break;
        sy += (maxStripSrcH - overlapSrcH);
    }

    return { strips, scaleFactor, originalWidth: origW, originalHeight: origH, downscaled: false };
}

function enhanceCanvasInPlace(ctx, outW, outH, stripNormY0, stripNormY1, visualProfile, strategy) {
    const imgData = ctx.getImageData(0, 0, outW, outH);
    const d = imgData.data;
    const { floatingPillBox, discussBubbleBox, aiRecapBox, provider, hasSessionPassColors } = visualProfile;
    const stripNormSpan = Math.max(1e-6, stripNormY1 - stripNormY0);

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

    // Chevron mask moved to 0.954 so right-aligned FOW Over (~0.926), SR (~0.933), Eco (~0.930) are NEVER clipped!
    const chevronMaskX = (!hasSessionPassColors && (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light' || provider === 'crex-dark'))
        ? Math.floor(outW * 0.954)
        : outW;

    const lumBuf = new Uint8ClampedArray(outW * outH);
    for (let y = 0; y < outH; y++) {
        const ro = y * outW;
        const globalNy = stripNormY0 + (y / outH) * stripNormSpan;

        // Always mask Android status bar (< 0.044) & bottom gesture bar (> 0.968)
        if (globalNy < 0.044 || globalNy > 0.968) {
            lumBuf.fill(255, ro, ro + outW);
            continue;
        }
        // Mask AI Recap card cleanly when present on Summary page
        if (aiRecapBox && globalNy >= aiRecapBox.ny0 && globalNy <= aiRecapBox.ny1) {
            lumBuf.fill(255, ro, ro + outW);
            continue;
        }

        const bR = rowBgR[y], bG = rowBgG[y], bB = rowBgB[y];
        const bLum = 0.299 * bR + 0.587 * bG + 0.114 * bB;

        for (let x = 0; x < outW; x++) {
            const nx = x / outW;
            if (floatingPillBox && nx >= floatingPillBox.nx0 && nx <= floatingPillBox.nx1 && globalNy >= floatingPillBox.ny0 && globalNy <= floatingPillBox.ny1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            if (discussBubbleBox && nx >= discussBubbleBox.nx0 && nx <= discussBubbleBox.nx1 && globalNy >= discussBubbleBox.ny0 && globalNy <= discussBubbleBox.ny1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            if (x >= chevronMaskX && globalNy > 0.25 && globalNy < 0.95) {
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

            if (strategy === 'upscale_sharpen_high') {
                const eff = Math.max(grayDist * 1.35, Math.sqrt(dr * dr + dg * dg + db * db) * 1.18);
                lumBuf[ro + x] = eff <= 15 ? 255 : (eff >= 86 ? 0 : Math.round(255 * (1 - (eff - 15) / 71)));
            } else if (strategy === 'adaptive_binarize') {
                const eff = Math.max(grayDist * 1.28, Math.sqrt(dr * dr * 1.25 + dg * dg * 1.2 + db * db * 1.7));
                lumBuf[ro + x] = eff >= 40 ? 0 : 255;
            } else {
                const chromaDist = Math.sqrt((dr * dr * 1.30) + (dg * dg * 1.25) + (db * db * 1.80));
                const effSignal = Math.max(grayDist * 1.18, chromaDist * 1.18);
                if (effSignal <= 14) lumBuf[ro + x] = 255;
                else if (effSignal >= 92) lumBuf[ro + x] = 0;
                else {
                    const t = (effSignal - 14) / 78;
                    const s = t * t * (3 - 2 * t);
                    lumBuf[ro + x] = Math.round(255 * (1 - s));
                }
            }
        }
    }

    // Mild 3x3 unsharp mask for non-binarized passes
    if (strategy !== 'adaptive_binarize') {
        for (let y = 1; y < outH - 1; y++) {
            const ro = y * outW;
            for (let x = 1; x < outW - 1; x++) {
                const p = ro + x;
                const center = lumBuf[p];
                const blur = (lumBuf[p - outW] + lumBuf[p + outW] + lumBuf[p - 1] + lumBuf[p + 1] + center * 2) / 6;
                const sharp = Math.max(0, Math.min(255, Math.round(center + (center - blur) * 0.55)));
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
}

/**
 * Cuts a lossless crop directly from ORIGINAL full-resolution source pixels (never downscaled!).
 * Upscales upward if digit height < 28px or source width < 1080, converts to grayscale, inverts dark theme.
 */
export function buildCroppedRegionCanvas(source, normBox, isDark = true, minScale = 1.0) {
    const sw = source.width || source.naturalWidth || 0;
    const sh = source.height || source.naturalHeight || 0;
    const sx = Math.max(0, Math.floor(normBox.nx0 * sw));
    const sy = Math.max(0, Math.floor(normBox.ny0 * sh));
    const cw = Math.max(4, Math.min(sw - sx, Math.ceil((normBox.nx1 - normBox.nx0) * sw)));
    const ch = Math.max(4, Math.min(sh - sy, Math.ceil((normBox.ny1 - normBox.ny0) * sh)));

    const scale = Math.max(minScale, sw < 1080 ? Math.min(3.0, 2160 / sw) : 1.5);
    const pad = 14;
    const drawW = Math.round(cw * scale);
    const drawH = Math.round(ch * scale);

    const canvas = document.createElement('canvas');
    canvas.width = drawW + pad * 2;
    canvas.height = drawH + pad * 2;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, cw, ch, pad, pad, drawW, drawH);

    const imgData = ctx.getImageData(pad, pad, drawW, drawH);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        let v = isDark ? (255 - Math.max(r, g, b)) : (0.299 * r + 0.587 * g + 0.114 * b);
        v = v < 115 ? 0 : (v > 205 ? 255 : Math.round(((v - 115) / 90) * 255));
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
    }
    ctx.putImageData(imgData, pad, pad);
    return { canvas, pad, drawW, drawH, scale };
}

export function classifyWordBoxColor(probeImageData, normBox, visualProfile) {
    const { width: w, height: h, data } = probeImageData;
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
    if (isBluePillBg) tag = 'innings_pill_active';
    else if (isHeaderBg) tag = 'header_banner';
    else if (hueDeg >= 80 && hueDeg <= 150 && satPct >= 26 && normBox.nxc > 0.78) tag = 'pass_green';
    else if ((hueDeg <= 15 || hueDeg >= 340) && satPct >= 26 && normBox.nxc > 0.78) tag = 'pass_red';
    else if (hueDeg >= 28 && hueDeg <= 64 && satPct >= 26 && normBox.nyc >= 0.17 && normBox.nyc <= 0.31) tag = 'result_gold';
    else if (hueDeg >= 140 && hueDeg <= 185 && satPct >= 30 && boxW < 0.045) tag = 'arrow_accent';
    else if (hueDeg >= 184 && hueDeg <= 240 && satPct >= 18) tag = 'player_link_blue';
    else if (hueDeg >= 20 && hueDeg <= 56 && satPct >= 18) tag = 'dismissal_amber';
    else if (satPct < 16) {
        if (medDist >= 90) tag = 'stat_primary';
        else if (medDist >= 55) tag = 'stat_secondary';
        else tag = 'dismissal_muted';
    }

    return { tag, hueDeg, satPct, valPct, contrastDelta: Math.round(medDist), localBgLum: Math.round(localBgLum) };
}


/**
 * Probes the rightmost accordion chevron (x = 0.91..0.98) of a team header row.
 * Returns 'up' ('^' = expanded innings), 'down' ('v' = collapsed innings), or null.
 */
export function probeRowChevronDirection(probeImageData, nyc) {
    if (!probeImageData || !Number.isFinite(nyc) || nyc <= 0.05 || nyc >= 0.95) return null;
    const { width: w, height: h, data } = probeImageData;
    const y0 = Math.max(0, Math.floor((nyc - 0.014) * h));
    const y1 = Math.min(h - 1, Math.ceil((nyc + 0.014) * h));
    const x0 = Math.max(0, Math.floor(0.91 * w));
    const x1 = Math.min(w - 1, Math.ceil(0.98 * w));
    if (y1 <= y0 + 2 || x1 <= x0 + 2) return null;

    const lums = [];
    for (let y = y0; y <= y1; y++) {
        const ro = y * w;
        for (let x = x0; x <= x1; x++) {
            const idx = (ro + x) << 2;
            lums.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
        }
    }
    lums.sort((a, b) => a - b);
    const bgLum = lums[lums.length >> 1] ?? 30;

    const pts = [];
    for (let y = y0; y <= y1; y++) {
        const ro = y * w;
        for (let x = x0; x <= x1; x++) {
            const idx = (ro + x) << 2;
            const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            if (Math.abs(lum - bgLum) >= 24) pts.push({ x, y });
        }
    }
    if (pts.length < 8) return null;

    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    if (maxY - minY < 2) return null;
    const midY = (minY + maxY) * 0.5;
    const topXs = pts.filter(p => p.y <= midY).map(p => p.x);
    const botXs = pts.filter(p => p.y > midY).map(p => p.x);
    if (topXs.length < 3 || botXs.length < 3) return null;

    const std = (arr) => {
        const m = arr.reduce((a, b) => a + b, 0) / arr.length;
        return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length);
    };
    const topStd = std(topXs);
    const botStd = std(botXs);
    if (botStd > topStd * 1.18) return 'up';
    if (topStd > botStd * 1.18) return 'down';
    return null;
}
