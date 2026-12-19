/**
 * PitchStats Pro V95 — Computer Vision & RGB/HSV Colour Analysis Pipeline
 * 100% Client-Side Offline Canvas CV (Zero External APIs, Zero Image Storage)
 *
 * Key Capabilities:
 * 1. RGB -> HSV Colour Space Analysis & Theme/Provider Classification:
 *    - Detects cricbuzz-dark, cricbuzz-light, crex-light, generic-dark, generic-light.
 * 2. UI Chrome & Floating Overlay Detection:
 *    - Detects Cricbuzz floating "Move to top" dark pill overlay (y=0.14..0.20, x=0.35..0.65).
 *    - Masks top OS status bar, bottom gesture bar, and right-edge dropdown chevrons (x > 0.948).
 * 3. Chroma-Boosted Adaptive Preprocessing:
 *    - Boosts low-luminance Cricbuzz dark-theme blue player links (~2.45x contrast improvement)
 *      using Euclidean RGB/blue-channel distance from local row background + 3x3 unsharp mask.
 * 4. CREX Not-Out Left-Margin Orange Vertical Bar Detector:
 *    - Detects vertical amber/orange bars (Hue 22°-52°, Sat >= 48%) along x = 0.01..0.048.
 * 5. Word-Box RGB/HSV Visual Semantic Classifier:
 *    - Samples original un-binarized canvas pixels inside each OCR word's bounding box to tag:
 *      player_link_blue | arrow_accent | dismissal_amber | dismissal_muted |
 *      stat_primary | stat_secondary | header_banner | neutral_text.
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
        if (max === rn) {
            h = 60 * (((gn - bn) / delta) % 6);
        } else if (max === gn) {
            h = 60 * (((bn - rn) / delta) + 2);
        } else {
            h = 60 * (((rn - gn) / delta) + 4);
        }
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

export async function decodeImageFile(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            return await createImageBitmap(file);
        } catch (e) {}
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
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

/**
 * Analyzes an RGBA ImageData buffer to extract:
 * - Theme (dark vs light) & provider (cricbuzz-dark, cricbuzz-light, crex-light, generic-*)
 * - Row-by-row background RGB profile
 * - Floating "Move to top" pill bounding box (if present)
 * - CREX left-margin orange not-out vertical indicator bars (normalized y bands)
 * - Horizontal banner/separator bands (dark/green innings headers & table headers)
 */
export function analyzeImageVisualProfile(imageData) {
    const { width: w, height: h, data } = imageData;
    const bodyLums = [];
    const bodyR = [];
    const bodyG = [];
    const bodyB = [];

    const yBodyStart = Math.floor(h * 0.14);
    const yBodyEnd = Math.floor(h * 0.92);
    const xBodyStart = Math.floor(w * 0.04);
    const xBodyEnd = Math.floor(w * 0.96);
    const step = Math.max(2, Math.floor(Math.min(w, h) / 180));

    let greenHdrCount = 0;
    let greenHdrTotal = 0;
    let blueLeftCount = 0;
    let amberLeftCount = 0;
    let leftTotal = 0;

    for (let y = yBodyStart; y < yBodyEnd; y += step) {
        const rowOffset = y * w;
        for (let x = xBodyStart; x < xBodyEnd; x += step) {
            const idx = (rowOffset + x) << 2;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            bodyLums.push(lum);
            bodyR.push(r);
            bodyG.push(g);
            bodyB.push(b);

            const hsv = rgbToHsv(r, g, b);
            if (y < h * 0.30) {
                greenHdrTotal++;
                if (hsv.h >= 138 && hsv.h <= 188 && hsv.s >= 42 && hsv.v >= 35) {
                    greenHdrCount++;
                }
            }
            if (y >= h * 0.20 && y <= h * 0.90 && x <= w * 0.48) {
                leftTotal++;
                if (hsv.h >= 184 && hsv.h <= 242 && hsv.s >= 18 && hsv.v >= 28) {
                    blueLeftCount++;
                } else if (hsv.h >= 22 && hsv.h <= 54 && hsv.s >= 20 && hsv.v >= 35) {
                    amberLeftCount++;
                }
            }
        }
    }

    bodyLums.sort((a, b) => a - b);
    bodyR.sort((a, b) => a - b);
    bodyG.sort((a, b) => a - b);
    bodyB.sort((a, b) => a - b);

    const bgLum = medianOfSorted(bodyLums);
    const bgRgb = {
        r: medianOfSorted(bodyR),
        g: medianOfSorted(bodyG),
        b: medianOfSorted(bodyB)
    };
    const isDark = bgLum < 128;

    const greenRatio = greenHdrTotal > 0 ? greenHdrCount / greenHdrTotal : 0;
    const blueLeftRatio = leftTotal > 0 ? blueLeftCount / leftTotal : 0;
    const amberLeftRatio = leftTotal > 0 ? amberLeftCount / leftTotal : 0;

    let provider = isDark ? 'generic-dark' : 'generic-light';
    if (isDark && blueLeftRatio > 0.002) {
        provider = 'cricbuzz-dark';
    } else if (!isDark && (greenRatio > 0.07 || blueLeftRatio > 0.002)) {
        provider = 'cricbuzz-light';
    } else if (!isDark && amberLeftRatio > 0.002) {
        provider = 'crex-light';
    }

    // Detect floating black "Move to top" pill (Cricbuzz scroll indicator)
    let pillDark = 0;
    let pillTotal = 0;
    const py0 = Math.floor(h * 0.145);
    const py1 = Math.floor(h * 0.198);
    const px0 = Math.floor(w * 0.36);
    const px1 = Math.floor(w * 0.64);
    for (let y = py0; y < py1; y += 2) {
        const ro = y * w;
        for (let x = px0; x < px1; x += 2) {
            const idx = (ro + x) << 2;
            const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            pillTotal++;
            if (lum < 24) pillDark++;
        }
    }
    const floatingPillBox = (pillTotal > 0 && pillDark / pillTotal > 0.42)
        ? { nx0: 0.34, ny0: 0.140, nx1: 0.66, ny1: 0.205 }
        : null;

    // Detect CREX vertical orange/amber not-out bars on left margin (x: 0.01..0.048)
    const crexNotOutBars = [];
    if (provider === 'crex-light' || (!isDark && amberLeftRatio > 0.001)) {
        const mx0 = Math.max(0, Math.floor(w * 0.012));
        const mx1 = Math.min(w, Math.ceil(w * 0.048));
        let inBar = false;
        let barStart = 0;
        let lastHit = 0;
        for (let y = Math.floor(h * 0.14); y < Math.floor(h * 0.94); y++) {
            const ro = y * w;
            let hits = 0;
            for (let x = mx0; x < mx1; x++) {
                const idx = (ro + x) << 2;
                const hsv = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
                if (hsv.h >= 18 && hsv.h <= 52 && hsv.s >= 45 && hsv.v >= 40) {
                    hits++;
                }
            }
            if (hits >= 2) {
                if (!inBar) {
                    inBar = true;
                    barStart = y;
                }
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

    // Compute per-row median background luminance to detect dark/green header bands
    const rowBgLum = new Float32Array(h);
    const xSamples = [0.02, 0.44, 0.56, 0.66, 0.75, 0.84, 0.96].map(f => Math.min(w - 1, Math.floor(w * f)));
    for (let y = 0; y < h; y++) {
        const ro = y * w;
        const vals = [];
        for (let k = 0; k < xSamples.length; k++) {
            const idx = (ro + xSamples[k]) << 2;
            vals.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
        }
        vals.sort((a, b) => a - b);
        rowBgLum[y] = vals[vals.length >> 1];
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
        bgLum: Math.round(bgLum * 10) / 10,
        bgRgb,
        floatingPillBox,
        crexNotOutBars,
        rowBgLum
    };
}

/**
 * Produces a chroma-boosted, unsharp-masked, dark-text-on-white canvas for Tesseract.
 * Crucial CV fix: Dark-theme Cricbuzz blue links (RGB ~69,93,107 on ~66,66,66) have weak
 * grayscale delta (~18–37), causing standard grayscale OCR to drop player names like Omarzai
 * and Sean Abbott. Using weighted Euclidean RGB distance from local row background boosts
 * blue link contrast by ~2.45x while keeping white stat digits razor-sharp.
 */
export function buildEnhancedOcrCanvas(sourceCanvas, visualProfile) {
    const srcW = sourceCanvas.width;
    const srcH = sourceCanvas.height;
    const scale = srcW <= 600 ? 2.6 : (srcW <= 1100 ? 2.1 : 1.5);
    const outW = Math.min(2600, Math.max(1, Math.round(srcW * scale)));
    const outH = Math.min(4200, Math.max(1, Math.round(srcH * scale)));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, 0, 0, outW, outH);

    const imgData = ctx.getImageData(0, 0, outW, outH);
    const d = imgData.data;
    const { isDark, bgRgb, floatingPillBox, provider } = visualProfile;

    // Step 1: Per-row local background RGB estimation on scaled canvas (handles dark header bars vs table rows!)
    const rowBgR = new Float32Array(outH);
    const rowBgG = new Float32Array(outH);
    const rowBgB = new Float32Array(outH);
    const sampleXs = [0.015, 0.435, 0.565, 0.665, 0.755, 0.845, 0.985].map(f => Math.min(outW - 1, Math.floor(outW * f)));

    for (let y = 0; y < outH; y++) {
        const ro = y * outW;
        const rs = [], gs = [], bs = [];
        for (let k = 0; k < sampleXs.length; k++) {
            const idx = (ro + sampleXs[k]) << 2;
            rs.push(d[idx]);
            gs.push(d[idx + 1]);
            bs.push(d[idx + 2]);
        }
        rs.sort((a, b) => a - b);
        gs.sort((a, b) => a - b);
        bs.sort((a, b) => a - b);
        const m = rs.length >> 1;
        rowBgR[y] = rs[m];
        rowBgG[y] = gs[m];
        rowBgB[y] = bs[m];
    }

    // Mask coordinates in scaled pixels
    const topBarY = Math.floor(outH * 0.042);
    const bottomBarY = Math.floor(outH * 0.982);
    const chevronMaskX = (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light')
        ? Math.floor(outW * 0.946)
        : outW;
    const pillPx = floatingPillBox ? {
        x0: Math.floor(floatingPillBox.nx0 * outW),
        y0: Math.floor(floatingPillBox.ny0 * outH),
        x1: Math.ceil(floatingPillBox.nx1 * outW),
        y1: Math.ceil(floatingPillBox.ny1 * outH)
    } : null;

    // Step 2: Chroma-boosted foreground ink map -> black text (0) on pure white (255)
    const lumBuf = new Uint8ClampedArray(outW * outH);
    for (let y = 0; y < outH; y++) {
        const ro = y * outW;
        if (y < topBarY || y > bottomBarY) {
            lumBuf.fill(255, ro, ro + outW);
            continue;
        }
        const bR = rowBgR[y];
        const bG = rowBgG[y];
        const bB = rowBgB[y];
        const bLum = 0.299 * bR + 0.587 * bG + 0.114 * bB;

        for (let x = 0; x < outW; x++) {
            // Whiten floating pill overlay and right-edge expand chevrons (except in Partnerships/Fan Poll rows)
            if (pillPx && x >= pillPx.x0 && x <= pillPx.x1 && y >= pillPx.y0 && y <= pillPx.y1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            if (x >= chevronMaskX && y > outH * 0.25 && y < outH * 0.94) {
                // Only mask small low-saturation chevron icons at right margin; preserve wide text in Partnerships
                const idxC = (ro + x) << 2;
                const cLum = 0.299 * d[idxC] + 0.587 * d[idxC + 1] + 0.114 * d[idxC + 2];
                const cDelta = Math.abs(cLum - bLum);
                if (cDelta < 130) {
                    lumBuf[ro + x] = 255;
                    continue;
                }
            }

            const idx = (ro + x) << 2;
            const r = d[idx];
            const g = d[idx + 1];
            const b = d[idx + 2];

            const dr = r - bR;
            const dg = g - bG;
            const db = b - bB;

            // Weighted Euclidean chroma distance boosts blue links (db) and warm amber dismissals (dr)
            const chromaDist = Math.sqrt((dr * dr * 1.15) + (dg * dg * 1.0) + (db * db * 1.85));
            const grayDist = Math.abs((0.299 * r + 0.587 * g + 0.114 * b) - bLum);
            const effSignal = Math.max(grayDist * 1.15, chromaDist * 1.15);

            // Soft-knee contrast curve -> crisp black ink on white paper (ideal for Tesseract LSTM)
            let outVal;
            if (effSignal <= 14) {
                outVal = 255;
            } else if (effSignal >= 95) {
                outVal = 0;
            } else {
                const t = (effSignal - 14) / (95 - 14);
                // S-curve sharpening
                const s = t * t * (3 - 2 * t);
                outVal = Math.round(255 * (1 - s));
            }
            lumBuf[ro + x] = outVal;
        }
    }

    // Step 3: Light 3x3 Unsharp Mask to crisp thin digits ("5", "6", "8", "9", "0")
    for (let y = 1; y < outH - 1; y++) {
        const ro = y * outW;
        for (let x = 1; x < outW - 1; x++) {
            const p = ro + x;
            const center = lumBuf[p];
            const blur = (
                lumBuf[p - outW] + lumBuf[p + outW] +
                lumBuf[p - 1] + lumBuf[p + 1] +
                center * 2
            ) / 6;
            const sharp = Math.max(0, Math.min(255, Math.round(center + (center - blur) * 0.65)));
            const idx = p << 2;
            d[idx] = d[idx + 1] = d[idx + 2] = sharp;
            d[idx + 3] = 255;
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return {
        canvas: outCanvas,
        scaleX: outW / srcW,
        scaleY: outH / srcH,
        width: outW,
        height: outH
    };
}

/**
 * Samples RGB/HSV colour signature inside a word's normalized bounding box on the ORIGINAL
 * un-binarized ImageData. Returns visual semantic tag used by the layout & classification engine.
 */
export function classifyWordBoxColor(origImageData, normBox, visualProfile) {
    const { width: w, height: h, data } = origImageData;
    const x0 = Math.max(0, Math.min(w - 1, Math.floor(normBox.nx0 * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(normBox.ny0 * h)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil(normBox.nx1 * w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil(normBox.ny1 * h)));

    // Estimate local box background from perimeter pixels
    const bgRs = [], bgGs = [], bgBs = [];
    for (let x = x0; x < x1; x++) {
        const iTop = (y0 * w + x) << 2;
        const iBot = ((y1 - 1) * w + x) << 2;
        bgRs.push(data[iTop], data[iBot]);
        bgGs.push(data[iTop + 1], data[iBot + 1]);
        bgBs.push(data[iTop + 2], data[iBot + 2]);
    }
    bgRs.sort((a, b) => a - b);
    bgGs.sort((a, b) => a - b);
    bgBs.sort((a, b) => a - b);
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
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const dist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
            if (dist >= 22) {
                const hsv = rgbToHsv(r, g, b);
                fgPixels.push({ r, g, b, dist, h: hsv.h, s: hsv.s, v: hsv.v });
            }
        }
    }

    if (fgPixels.length === 0) {
        return {
            tag: 'neutral_text',
            hueDeg: 0,
            satPct: 0,
            valPct: Math.round((localBgLum / 255) * 100),
            contrastDelta: 0,
            localBgLum: Math.round(localBgLum)
        };
    }

    // Take top 35% strongest foreground pixels to avoid anti-aliased edge dilution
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
    const isHeaderBg = visualProfile.isDark
        ? (localBgLum < visualProfile.bgLum - 18)
        : (rgbToHsv(bgR, bgG, bgB).s > 35 || localBgLum < visualProfile.bgLum - 22);

    let tag = 'neutral_text';
    if (isHeaderBg) {
        tag = 'header_banner';
    } else if (hueDeg >= 140 && hueDeg <= 185 && satPct >= 30 && boxW < 0.045) {
        tag = 'arrow_accent';
    } else if (hueDeg >= 184 && hueDeg <= 240 && satPct >= 18) {
        tag = 'player_link_blue';
    } else if (hueDeg >= 20 && hueDeg <= 56 && satPct >= 18) {
        tag = 'dismissal_amber';
    } else if (satPct < 16) {
        if (medDist >= 90) {
            tag = 'stat_primary';
        } else if (medDist >= 55) {
            tag = 'stat_secondary';
        } else {
            tag = 'dismissal_muted';
        }
    }

    return {
        tag,
        hueDeg,
        satPct,
        valPct,
        contrastDelta: Math.round(medDist),
        localBgLum: Math.round(localBgLum)
    };
}
