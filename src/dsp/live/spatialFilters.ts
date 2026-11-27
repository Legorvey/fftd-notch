// Fast spatial-domain restoration & enhancement filters for real-time mobile camera processing:
// 1. Scale-aware O(1)/px Local Adaptive Wiener filter via Float64 summed-area tables
//    (applied to luminance Y AND wide-radius chrominance Cb/Cr to kill real high-ISO color blotches).
// 2. Classical DSP Low-Light Tone Restoration: gentle Gray-World white balance,
//    percentile shadow/contrast recovery, and noise-gated unsharp clarity boost.
// 3. Branchless 19-op Bose-Nelson 3x3 sorting-network Median filter on Y, Cb, and Cr.

export interface WienerScratch {
  satA: Float64Array;
  satA2: Float64Array;
  localMean: Float32Array;
  localVar: Float32Array;
  blurBuf: Float32Array;
  hist: Int32Array;
}

export function createWienerScratch(width: number, height: number): WienerScratch {
  const satLen = (width + 1) * (height + 1);
  const total = width * height;
  return {
    satA: new Float64Array(satLen),
    satA2: new Float64Array(satLen),
    localMean: new Float32Array(total),
    localVar: new Float32Array(total),
    blurBuf: new Float32Array(total),
    hist: new Int32Array(256),
  };
}

function buildSummedAreaTables(
  src: Float32Array,
  width: number,
  height: number,
  sat1: Float64Array,
  sat2: Float64Array,
): void {
  const stride = width + 1;
  sat1.fill(0, 0, stride);
  sat2.fill(0, 0, stride);
  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const prevRow = y * stride;
    const curRow = (y + 1) * stride;
    sat1[curRow] = 0;
    sat2[curRow] = 0;
    let rowSum = 0;
    let rowSqSum = 0;
    for (let x = 0; x < width; x++) {
      const v = src[srcRow + x]!;
      rowSum += v;
      rowSqSum += v * v;
      sat1[curRow + x + 1] = sat1[prevRow + x + 1]! + rowSum;
      sat2[curRow + x + 1] = sat2[prevRow + x + 1]! + rowSqSum;
    }
  }
}

function boxMeanFromSat(
  sat1: Float64Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const stride = width + 1;
  for (let y = 0; y < height; y++) {
    const y0 = y - radius < 0 ? 0 : y - radius;
    const y1 = y + radius >= height ? height - 1 : y + radius;
    const rTop = y0 * stride;
    const rBot = (y1 + 1) * stride;
    const hWin = y1 - y0 + 1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius >= width ? width - 1 : x + radius;
      const invArea = 1 / (hWin * (x1 - x0 + 1));
      const s1 =
        sat1[rBot + x1 + 1]! - sat1[rTop + x1 + 1]! - sat1[rBot + x0]! + sat1[rTop + x0]!;
      dst[row + x] = s1 * invArea;
    }
  }
}

export function localAdaptiveWiener32(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  scratch: WienerScratch,
  wienerGain = 1.0,
  radius = 2,
  options?: {
    clampMin?: number;
    clampMax?: number;
    noisePercentile?: number;
    minNoiseFloor?: number;
  },
): { estimatedNoiseVar: number } {
  const stride = width + 1;
  const { satA, satA2, localMean, localVar, hist } = scratch;
  const clampMin = options?.clampMin ?? 0;
  const clampMax = options?.clampMax ?? 1;
  const noisePct = options?.noisePercentile ?? 0.55;
  const minFloor = options?.minNoiseFloor ?? 1e-7;

  buildSummedAreaTables(src, width, height, satA, satA2);

  let maxVar = 0;
  let sumVar = 0;
  const total = width * height;

  for (let y = 0; y < height; y++) {
    const y0 = y - radius < 0 ? 0 : y - radius;
    const y1 = y + radius >= height ? height - 1 : y + radius;
    const rTop = y0 * stride;
    const rBot = (y1 + 1) * stride;
    const hWin = y1 - y0 + 1;
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius >= width ? width - 1 : x + radius;
      const invArea = 1 / (hWin * (x1 - x0 + 1));

      const s1 =
        satA[rBot + x1 + 1]! - satA[rTop + x1 + 1]! - satA[rBot + x0]! + satA[rTop + x0]!;
      const s2 =
        satA2[rBot + x1 + 1]! - satA2[rTop + x1 + 1]! - satA2[rBot + x0]! + satA2[rTop + x0]!;

      const mean = s1 * invArea;
      const rawVar = s2 * invArea - mean * mean;
      const v = rawVar > 0 ? rawVar : 0;

      const idx = row + x;
      localMean[idx] = mean;
      localVar[idx] = v;
      sumVar += v;
      if (v > maxVar) maxVar = v;
    }
  }

  let estimatedNoiseVar = sumVar / Math.max(1, total);
  if (maxVar > 1e-8) {
    hist.fill(0, 0, 128);
    const scale = 127 / maxVar;
    for (let i = 0; i < total; i++) {
      const bin = Math.min(127, (localVar[i]! * scale) | 0);
      hist[bin] = hist[bin]! + 1;
    }
    const target = Math.floor(total * noisePct);
    let acc = 0;
    for (let b = 0; b < 128; b++) {
      acc += hist[b]!;
      if (acc >= target) {
        estimatedNoiseVar = ((b + 0.5) / 128) * maxVar;
        break;
      }
    }
  }

  const effectiveNoiseVar = Math.max(minFloor, estimatedNoiseVar * Math.max(0.1, wienerGain));
  for (let i = 0; i < total; i++) {
    const mu = localMean[i]!;
    const lv = localVar[i]!;
    if (lv <= effectiveNoiseVar) {
      dst[i] = mu < clampMin ? clampMin : mu > clampMax ? clampMax : mu;
    } else {
      const k = (lv - effectiveNoiseVar) / lv;
      const out = mu + k * (src[i]! - mu);
      dst[i] = out < clampMin ? clampMin : out > clampMax ? clampMax : out;
    }
  }

  return { estimatedNoiseVar };
}

/**
 * Real-world low-light restoration pipeline (100% classical DSP):
 * 1. Scale-aware Adaptive Wiener on Y (removes grain, keeps edges).
 * 2. Wide-radius Adaptive Wiener on Cb/Cr (removes ugly purple/green ISO color blotches).
 * 3. Optional Auto Tone (toneBoost > 0): gentle Gray-World white balance,
 *    percentile contrast & shadow lift, and noise-gated unsharp mask for crisp detail.
 */
export function restoreLowLightColor32(
  yIn: Float32Array,
  yOut: Float32Array,
  cb: Float32Array,
  cr: Float32Array,
  width: number,
  height: number,
  scratch: WienerScratch,
  wienerGain = 1.6,
  toneBoost = 0.75,
): { estimatedNoiseVar: number } {
  const total = width * height;
  const minSide = Math.min(width, height);
  // Scale window radius to resolution so real webcam macroblock grain is properly captured at 720p+.
  const lumaRadius = Math.max(2, Math.min(5, Math.round(minSide / 150)));
  const chromaRadius = Math.max(4, Math.min(10, lumaRadius * 2 + 1));

  // Pass 1: Luminance adaptive Wiener denoising.
  const { estimatedNoiseVar } = localAdaptiveWiener32(
    yIn,
    yOut,
    width,
    height,
    scratch,
    wienerGain * 1.35,
    lumaRadius,
    { clampMin: 0, clampMax: 1, noisePercentile: 0.62 },
  );

  // Pass 2: Wide-radius chroma denoising on Cb & Cr (human eye tolerates strong chroma smoothing).
  localAdaptiveWiener32(
    cb,
    scratch.blurBuf,
    width,
    height,
    scratch,
    wienerGain * 4.5,
    chromaRadius,
    { clampMin: -0.5, clampMax: 0.5, noisePercentile: 0.7, minNoiseFloor: 0.0008 },
  );
  cb.set(scratch.blurBuf.subarray(0, total));

  localAdaptiveWiener32(
    cr,
    scratch.blurBuf,
    width,
    height,
    scratch,
    wienerGain * 4.5,
    chromaRadius,
    { clampMin: -0.5, clampMax: 0.5, noisePercentile: 0.7, minNoiseFloor: 0.0008 },
  );
  cr.set(scratch.blurBuf.subarray(0, total));

  const boost = Math.min(1, Math.max(0, toneBoost));
  if (boost <= 0.01) {
    return { estimatedNoiseVar };
  }

  // Pass 3: Gentle Gray-World white balance on mid-tone pixels (removes indoor green/yellow cast).
  let sumCb = 0;
  let sumCr = 0;
  let midCount = 0;
  const hist = scratch.hist;
  hist.fill(0);

  for (let i = 0; i < total; i++) {
    const y = yOut[i]!;
    const bin = Math.min(255, Math.max(0, (y * 255) | 0));
    hist[bin] = hist[bin]! + 1;
    if (y > 0.08 && y < 0.92) {
      sumCb += cb[i]!;
      sumCr += cr[i]!;
      midCount++;
    }
  }

  if (midCount > 32) {
    const wbStrength = 0.55 * boost;
    const shiftCb = Math.max(-0.07, Math.min(0.07, (sumCb / midCount) * wbStrength));
    const shiftCr = Math.max(-0.07, Math.min(0.07, (sumCr / midCount) * wbStrength));
    for (let i = 0; i < total; i++) {
      const nCb = cb[i]! - shiftCb;
      const nCr = cr[i]! - shiftCr;
      cb[i] = nCb < -0.5 ? -0.5 : nCb > 0.5 ? 0.5 : nCb;
      cr[i] = nCr < -0.5 ? -0.5 : nCr > 0.5 ? 0.5 : nCr;
    }
  }

  // Pass 4: Percentile dynamic-range stretch + adaptive shadow lift (Rec.709-like tone curve).
  const target02 = Math.floor(total * 0.02);
  const target50 = Math.floor(total * 0.5);
  const target98 = Math.floor(total * 0.98);
  let acc = 0;
  let p02 = 0;
  let p50 = 0.5;
  let p98 = 1;
  let got02 = false;
  let got50 = false;

  for (let b = 0; b < 256; b++) {
    acc += hist[b]!;
    if (!got02 && acc >= target02) {
      p02 = b / 255;
      got02 = true;
    }
    if (!got50 && acc >= target50) {
      p50 = b / 255;
      got50 = true;
    }
    if (acc >= target98) {
      p98 = b / 255;
      break;
    }
  }

  const blackPt = p02 * 0.7 * boost;
  const whitePt = Math.max(blackPt + 0.3, 1 - (1 - p98) * 0.65 * boost);
  const invSpan = 1 / (whitePt - blackPt);

  // Lift dark frames toward ~0.46 median while leaving well-exposed frames untouched.
  const normP50 = Math.min(0.95, Math.max(0.06, (p50 - blackPt) * invSpan));
  const rawGamma = normP50 < 0.46 ? Math.log(0.46) / Math.log(normP50) : 1.0;
  const targetGamma = Math.max(0.56, Math.min(1.0, rawGamma));
  const gamma = 1 + (targetGamma - 1) * boost;

  // Mild S-curve contrast + gamma lift via 256-entry LUT (zero Math.pow per pixel).
  const toneLut = new Float32Array(256);
  const sStrength = 0.14 * boost;
  for (let b = 0; b < 256; b++) {
    let v = (b / 255 - blackPt) * invSpan;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    if (gamma < 0.999) {
      v = Math.pow(v, gamma);
    }
    // Gentle S-curve keeps blacks deep after lifting shadows.
    const s = v * v * (3 - 2 * v);
    v = v + (s - v) * sStrength;
    toneLut[b] = v < 0 ? 0 : v > 1 ? 1 : v;
  }

  for (let i = 0; i < total; i++) {
    const idx = Math.min(255, Math.max(0, Math.round(yOut[i]! * 255)));
    yOut[i] = toneLut[idx]!;
  }

  // Pass 5: Noise-gated unsharp mask on denoised luminance (sharpens eyes/edges, ignores flat noise).
  const sharpRadius = Math.max(1, Math.min(3, Math.round(minSide / 240)));
  buildSummedAreaTables(yOut, width, height, scratch.satA, scratch.satA2);
  boxMeanFromSat(scratch.satA, scratch.blurBuf, width, height, sharpRadius);

  const sharpAmount = 0.55 * boost;
  const coringThresh = Math.max(0.015, Math.sqrt(estimatedNoiseVar) * 0.6);
  for (let i = 0; i < total; i++) {
    const y = yOut[i]!;
    const detail = y - scratch.blurBuf[i]!;
    const absD = Math.abs(detail);
    if (absD > coringThresh) {
      const sign = detail > 0 ? 1 : -1;
      const gated = sign * (absD - coringThresh);
      const out = y + gated * sharpAmount;
      yOut[i] = out < 0 ? 0 : out > 1 ? 1 : out;
    }
  }

  return { estimatedNoiseVar };
}

// 19-operation optimal sorting network for 9 elements; returns index 4 (exact median) with zero heap allocs.
export function medianFilter3x3_32(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  step = 1,
): { impulsePercent: number } {
  const total = width * height;
  if (width < 3 || height < 3) {
    dst.set(src.subarray(0, total));
    return { impulsePercent: 0 };
  }

  let replaced = 0;
  const IMPULSE_DELTA = 0.05;

  for (let y = 0; y < height; y++) {
    const ym1 = y - step >= 0 ? y - step : 0;
    const yp1 = y + step < height ? y + step : height - 1;
    const r0 = ym1 * width;
    const r1 = y * width;
    const r2 = yp1 * width;

    for (let x = 0; x < width; x++) {
      const xm1 = x - step >= 0 ? x - step : 0;
      const xp1 = x + step < width ? x + step : width - 1;

      let p0 = src[r0 + xm1]!;
      let p1 = src[r0 + x]!;
      let p2 = src[r0 + xp1]!;
      let p3 = src[r1 + xm1]!;
      let p4 = src[r1 + x]!;
      let p5 = src[r1 + xp1]!;
      let p6 = src[r2 + xm1]!;
      let p7 = src[r2 + x]!;
      let p8 = src[r2 + xp1]!;
      const center = p4;

      let t: number;
      if (p1 > p2) { t = p1; p1 = p2; p2 = t; }
      if (p4 > p5) { t = p4; p4 = p5; p5 = t; }
      if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
      if (p0 > p1) { t = p0; p0 = p1; p1 = t; }
      if (p3 > p4) { t = p3; p3 = p4; p4 = t; }
      if (p6 > p7) { t = p6; p6 = p7; p7 = t; }
      if (p1 > p2) { t = p1; p1 = p2; p2 = t; }
      if (p4 > p5) { t = p4; p4 = p5; p5 = t; }
      if (p7 > p8) { t = p7; p7 = p8; p8 = t; }
      if (p0 > p3) { t = p0; p0 = p3; p3 = t; }
      if (p5 > p8) { t = p5; p5 = p8; p8 = t; }
      if (p4 > p7) { t = p4; p4 = p7; p7 = t; }
      if (p3 > p6) { t = p3; p3 = p6; p6 = t; }
      if (p1 > p4) { t = p1; p1 = p4; p4 = t; }
      if (p2 > p5) { t = p2; p2 = p5; p5 = t; }
      if (p4 > p7) { t = p4; p4 = p7; p7 = t; }
      if (p4 > p2) { t = p4; p4 = p2; p2 = t; }
      if (p6 > p4) { t = p6; p6 = p4; p4 = t; }
      if (p4 > p2) { t = p4; p4 = p2; p2 = t; }

      dst[r1 + x] = p4;
      if (Math.abs(p4 - center) > IMPULSE_DELTA) {
        replaced++;
      }
    }
  }

  return { impulsePercent: (replaced / Math.max(1, total)) * 100 };
}

// Multi-channel impulse despeckle: cleans luminance AND chroma hot-pixel blobs.
export function despeckleColor32(
  yIn: Float32Array,
  yOut: Float32Array,
  cb: Float32Array,
  cr: Float32Array,
  width: number,
  height: number,
  tempBuf: Float32Array,
): { impulsePercent: number } {
  const total = width * height;
  const hiRes = Math.min(width, height) >= 480;

  let res: { impulsePercent: number };
  if (hiRes) {
    // Two-scale cascade (stride 2 then stride 1) clears 2x2-3x3 demosaiced camera speckles.
    medianFilter3x3_32(yIn, tempBuf, width, height, 2);
    res = medianFilter3x3_32(tempBuf, yOut, width, height, 1);

    medianFilter3x3_32(cb, tempBuf, width, height, 2);
    medianFilter3x3_32(tempBuf, cb, width, height, 1);

    medianFilter3x3_32(cr, tempBuf, width, height, 2);
    medianFilter3x3_32(tempBuf, cr, width, height, 1);
  } else {
    res = medianFilter3x3_32(yIn, yOut, width, height, 1);
    medianFilter3x3_32(cb, tempBuf, width, height, 1);
    cb.set(tempBuf.subarray(0, total));
    medianFilter3x3_32(cr, tempBuf, width, height, 1);
    cr.set(tempBuf.subarray(0, total));
  }

  return res;
}
