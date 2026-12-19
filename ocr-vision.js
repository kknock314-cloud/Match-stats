/**
 * PitchStats Pro V96 — Computer Vision & RGB/HSV Colour Analysis Pipeline
 * 100% Client-Side Offline Canvas CV (Zero External APIs, Zero Image Storage)
 *
 * Supports:
 * - CREX Dark (`crex-dark`) including blue active-innings pill detection (1st vs 2nd inn),
 *   yellow/gold match result banner detection, and green/red Session Pass colour tagging
 * - CREX Light (`crex-light`) including left-margin orange not-out vertical bars
 * - Cricbuzz Dark (`cricbuzz-dark`) with 2.45x chroma-boosted blue player-link enhancement
 *   and floating "Move to top" overlay masking
 * - Cricbuzz Light (`cricbuzz-light`)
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

    let greenHdrCount = 0;
    let greenHdrTotal = 0;
    let blueLeftCount = 0;
    let amberLeftCount = 0;
    let leftTotal = 0;

    // CREX Dark indicators:
    // 1. Active innings blue pill button (y = 0.25..0.38, left vs right)
    let pillLeftBlue = 0, pillLeftTotal = 0;
    let pillRightBlue = 0, pillRightTotal = 0;
    // 2. Yellow/gold match result banner (y = 0.19..0.24)
    let yellowResHits = 0, yellowResTotal = 0;
    // 3. Green / Red Pass values on right column (x = 0.85..0.97, y = 0.35..0.86)
    let greenPassHits = 0, redPassHits = 0, passColTotal = 0;

    for (let y = yBodyStart; y < yBodyEnd; y += step) {
        const rowOffset = y * w;
        const ny = y / h;
        for (let x = xBodyStart; x < xBodyEnd; x += step) {
            const nx = x / w;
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
            if (ny < 0.30) {
                greenHdrTotal++;
                if (hsv.h >= 138 && hsv.h <= 188 && hsv.s >= 42 && hsv.v >= 35) {
                    greenHdrCount++;
                }
            }
            if (ny >= 0.19 && ny <= 0.245 && nx >= 0.08 && nx <= 0.92) {
                yellowResTotal++;
                if (hsv.h >= 34 && hsv.h <= 66 && hsv.s >= 26 && hsv.v >= 45) {
                    yellowResHits++;
                }
            }
            if (ny >= 0.25 && ny <= 0.38) {
                if (nx >= 0.04 && nx <= 0.48) {
                    pillLeftTotal++;
                    if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 28) pillLeftBlue++;
                } else if (nx >= 0.52 && nx <= 0.96) {
                    pillRightTotal++;
                    if (hsv.h >= 190 && hsv.h <= 236 && hsv.s >= 45 && hsv.v >= 28) pillRightBlue++;
                }
            }
            if (ny >= 0.35 && ny <= 0.86 && nx >= 0.85 && nx <= 0.97) {
                passColTotal++;
                if (hsv.h >= 90 && hsv.h <= 165 && hsv.s >= 32 && hsv.v >= 35) greenPassHits++;
                else if ((hsv.h <= 22 || hsv.h >= 338) && hsv.s >= 32 && hsv.v >= 38) redPassHits++;
            }
            if (ny >= 0.20 && ny <= 0.90 && nx <= 0.48) {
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
    const pillLeftRatio = pillLeftTotal > 0 ? pillLeftBlue / pillLeftTotal : 0;
    const pillRightRatio = pillRightTotal > 0 ? pillRightBlue / pillRightTotal : 0;
    const yellowResRatio = yellowResTotal > 0 ? yellowResHits / yellowResTotal : 0;
    const greenPassRatio = passColTotal > 0 ? greenPassHits / passColTotal : 0;
    const redPassRatio = passColTotal > 0 ? redPassHits / passColTotal : 0;

    const hasCrexInningsPill = Math.max(pillLeftRatio, pillRightRatio) >= 0.20;
    const hasSessionPassColors = (greenPassRatio + redPassRatio) >= 0.0025;

    let activeInnings = null;
    if (pillLeftRatio >= 0.20 && pillLeftRatio > pillRightRatio + 0.06) {
        activeInnings = 1;
    } else if (pillRightRatio >= 0.20 && pillRightRatio > pillLeftRatio + 0.06) {
        activeInnings = 2;
    }

    let provider = isDark ? 'generic-dark' : 'generic-light';
    if (isDark && bgLum <= 26 && (hasCrexInningsPill || hasSessionPassColors || yellowResRatio >= 0.015)) {
        provider = 'crex-dark';
    } else if (isDark && blueLeftRatio > 0.002) {
        provider = 'cricbuzz-dark';
    } else if (!isDark && (greenRatio > 0.07 || blueLeftRatio > 0.002)) {
        provider = 'cricbuzz-light';
    } else if (!isDark && amberLeftRatio > 0.002) {
        provider = 'crex-light';
    }

    // Detect floating black "Move to top" pill (Cricbuzz scroll indicator only — not OLED black CREX dark)
    let floatingPillBox = null;
    if (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light') {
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
        if (pillTotal > 0 && pillDark / pillTotal > 0.42) {
            floatingPillBox = { nx0: 0.34, ny0: 0.140, nx1: 0.66, ny1: 0.205 };
        }
    }

    // Detect CREX Light vertical orange/amber not-out bars on left margin (x: 0.01..0.048)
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
        hasCrexInningsPill,
        hasSessionPassColors,
        hasYellowResultBanner: yellowResRatio >= 0.012,
        bgLum: Math.round(bgLum * 10) / 10,
        bgRgb,
        floatingPillBox,
        crexNotOutBars
    };
}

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
    const { floatingPillBox, provider } = visualProfile;

    // Per-row local background RGB estimation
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

    const topBarY = Math.floor(outH * 0.042);
    const bottomBarY = Math.floor(outH * 0.982);
    const chevronMaskX = (provider === 'cricbuzz-dark' || provider === 'cricbuzz-light' || provider === 'crex-dark')
        ? Math.floor(outW * 0.946)
        : outW;
    const pillPx = floatingPillBox ? {
        x0: Math.floor(floatingPillBox.nx0 * outW),
        y0: Math.floor(floatingPillBox.ny0 * outH),
        x1: Math.ceil(floatingPillBox.nx1 * outW),
        y1: Math.ceil(floatingPillBox.ny1 * outH)
    } : null;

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
            if (pillPx && x >= pillPx.x0 && x <= pillPx.x1 && y >= pillPx.y0 && y <= pillPx.y1) {
                lumBuf[ro + x] = 255;
                continue;
            }
            // Mask tiny right-margin dropdown chevron 'v' on scorecard/FOW screens (not on Session Table!)
            if (!visualProfile.hasSessionPassColors && x >= chevronMaskX && y > outH * 0.25 && y < outH * 0.94) {
                const idxC = (ro + x) << 2;
                const cLum = 0.299 * d[idxC] + 0.587 * d[idxC + 1] + 0.114 * d[idxC + 2];
                if (Math.abs(cLum - bLum) < 135) {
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

            // Boost blue links, red/green Session Pass digits, and yellow banners equally
            const chromaDist = Math.sqrt((dr * dr * 1.30) + (dg * dg * 1.25) + (db * db * 1.80));
            const grayDist = Math.abs((0.299 * r + 0.587 * g + 0.114 * b) - bLum);
            const effSignal = Math.max(grayDist * 1.15, chromaDist * 1.15);

            let outVal;
            if (effSignal <= 14) {
                outVal = 255;
            } else if (effSignal >= 95) {
                outVal = 0;
            } else {
                const t = (effSignal - 14) / (95 - 14);
                const s = t * t * (3 - 2 * t);
                outVal = Math.round(255 * (1 - s));
            }
            lumBuf[ro + x] = outVal;
        }
    }

    // Light 3x3 Unsharp Mask for crisp digits (0.4, 55, 80, 163, 1.0)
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
    } else if (hueDeg >= 85 && hueDeg <= 165 && satPct >= 28 && normBox.nxc > 0.80) {
        tag = 'pass_green';
    } else if ((hueDeg <= 22 || hueDeg >= 338) && satPct >= 28 && normBox.nxc > 0.78) {
        tag = 'pass_red';
    } else if (hueDeg >= 34 && hueDeg <= 66 && satPct >= 26 && normBox.nyc >= 0.17 && normBox.nyc <= 0.26) {
        tag = 'result_gold';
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
