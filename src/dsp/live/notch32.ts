import { fft2d32, fftShift2d32InPlace, type Fft32Scratch } from './fft32';
import type { ButterworthOrder, NormalizedPeak, NotchFilterType } from './types';

export const RADIAL_BINS = 48;

export interface NotchLiveScratch {
  expY: Float32Array;
  expX: Float32Array;
  hannY: Float32Array;
  hannX: Float32Array;
  detRe: Float32Array;
  detIm: Float32Array;
  detSpec: Float32Array;
  bgTemp: Float32Array;
  bgMean: Float32Array;
  resid: Float32Array;
  hist: Int32Array;
  radialBinMap: Uint8Array;
  radialCounts: Float32Array;
}

export function createNotchLiveScratch(
  activeW: number,
  activeH: number,
  fftW: number,
  fftH: number,
): NotchLiveScratch {
  const total = fftW * fftH;
  const hannY = new Float32Array(activeH);
  const hannX = new Float32Array(activeW);
  for (let y = 0; y < activeH; y++) {
    hannY[y] = activeH > 1 ? 0.5 * (1 - Math.cos((2 * Math.PI * y) / (activeH - 1))) : 1;
  }
  for (let x = 0; x < activeW; x++) {
    hannX[x] = activeW > 1 ? 0.5 * (1 - Math.cos((2 * Math.PI * x) / (activeW - 1))) : 1;
  }

  const radialBinMap = new Uint8Array(total);
  const radialCounts = new Float32Array(RADIAL_BINS);
  const dcY = fftH >> 1;
  const dcX = fftW >> 1;
  const maxR = Math.max(1, Math.min(dcX, dcY));

  for (let y = 0; y < fftH; y++) {
    const dy = y - dcY;
    const row = y * fftW;
    for (let x = 0; x < fftW; x++) {
      const dx = x - dcX;
      const r = Math.hypot(dx, dy);
      if (r < 1 || r > maxR) {
        radialBinMap[row + x] = 255;
      } else {
        const bin = Math.min(RADIAL_BINS - 1, Math.floor(((r - 1) / maxR) * RADIAL_BINS));
        radialBinMap[row + x] = bin;
        radialCounts[bin] = radialCounts[bin]! + 1;
      }
    }
  }

  return {
    expY: new Float32Array(fftH),
    expX: new Float32Array(fftW),
    hannY,
    hannX,
    detRe: new Float32Array(total),
    detIm: new Float32Array(total),
    detSpec: new Float32Array(total),
    bgTemp: new Float32Array(total),
    bgMean: new Float32Array(total),
    resid: new Float32Array(total),
    hist: new Int32Array(256),
    radialBinMap,
    radialCounts,
  };
}

function periodicDist(a: number, b: number, size: number): number {
  const d = Math.abs(a - b);
  return d < size - d ? d : size - d;
}

export function normalizedPeakToFftCoord(
  peak: NormalizedPeak,
  activeW: number,
  activeH: number,
  fftW: number,
  fftH: number,
): { y: number; x: number; u: number; v: number } {
  const dcX = fftW >> 1;
  const dcY = fftH >> 1;
  const u = Math.round(peak.cyclesX * (fftW / activeW));
  const v = Math.round(peak.cyclesY * (fftH / activeH));
  const x = (((dcX + u) % fftW) + fftW) % fftW;
  const y = (((dcY + v) % fftH) + fftH) % fftH;
  return { y, x, u, v };
}

// Build Gaussian or Butterworth (order n) notch-reject mask in-place into Float32Array.
// Butterworth uses D0 = sigma * sqrt(2*ln(2)) so both filters match at the -3dB (0.5) cutoff.
export function buildLiveNotchMask32(
  mask: Float32Array,
  fftW: number,
  fftH: number,
  activeW: number,
  activeH: number,
  peaks: readonly NormalizedPeak[],
  notchType: NotchFilterType,
  sigma: number,
  butterworthOrder: ButterworthOrder,
  expY: Float32Array,
  expX: Float32Array,
): void {
  const total = fftW * fftH;
  mask.fill(1.0, 0, total);
  if (peaks.length === 0 || !(sigma > 0)) return;

  const dcX = fftW >> 1;
  const dcY = fftH >> 1;
  const seen = new Set<number>();

  if (notchType === 'gaussian') {
    const invTwoSigmaSq = 1 / (2 * sigma * sigma);
    for (const peak of peaks) {
      const { y: cy, x: cx } = normalizedPeakToFftCoord(peak, activeW, activeH, fftW, fftH);
      const symY = (((2 * dcY - cy) % fftH) + fftH) % fftH;
      const symX = (((2 * dcX - cx) % fftW) + fftW) % fftW;
      const pts: readonly [number, number][] = [
        [cy, cx],
        [symY, symX],
      ];

      for (const [py, px] of pts) {
        const key = py * fftW + px;
        if (seen.has(key)) continue;
        seen.add(key);

        for (let y = 0; y < fftH; y++) {
          const d = periodicDist(y, py, fftH);
          expY[y] = Math.exp(-(d * d) * invTwoSigmaSq);
        }
        for (let x = 0; x < fftW; x++) {
          const d = periodicDist(x, px, fftW);
          expX[x] = Math.exp(-(d * d) * invTwoSigmaSq);
        }

        for (let y = 0; y < fftH; y++) {
          const ey = expY[y]!;
          if (ey < 1e-5) continue;
          const row = y * fftW;
          for (let x = 0; x < fftW; x++) {
            const p = ey * expX[x]!;
            if (p > 1e-5) {
              mask[row + x] = mask[row + x]! * (1 - p);
            }
          }
        }
      }
    }
    return;
  }

  // Butterworth notch reject: H(d) = 1 / (1 + (D0^2 / (d^2 + eps))^n)
  const d0 = sigma * 1.1774100225;
  const d0Sq = d0 * d0;
  // Bound evaluation box where attenuation > ~0.001 for speed.
  const cutoffFactor = butterworthOrder === 1 ? 32 : butterworthOrder === 2 ? 6.5 : 3.2;
  const boxR = Math.min(Math.max(fftW, fftH) >> 1, Math.ceil(d0 * cutoffFactor) + 1);

  for (const peak of peaks) {
    const { y: cy, x: cx } = normalizedPeakToFftCoord(peak, activeW, activeH, fftW, fftH);
    const symY = (((2 * dcY - cy) % fftH) + fftH) % fftH;
    const symX = (((2 * dcX - cx) % fftW) + fftW) % fftW;
    const pts: readonly [number, number][] = [
      [cy, cx],
      [symY, symX],
    ];

    for (const [py, px] of pts) {
      const key = py * fftW + px;
      if (seen.has(key)) continue;
      seen.add(key);

      for (let dy = -boxR; dy <= boxR; dy++) {
        const y = (((py + dy) % fftH) + fftH) % fftH;
        const row = y * fftW;
        const dy2 = dy * dy;
        for (let dx = -boxR; dx <= boxR; dx++) {
          const x = (((px + dx) % fftW) + fftW) % fftW;
          const d2 = dy2 + dx * dx;
          let h: number;
          if (d2 === 0) {
            h = 0;
          } else {
            const ratio = d0Sq / d2;
            if (butterworthOrder === 1) {
              h = 1 / (1 + ratio);
            } else if (butterworthOrder === 2) {
              h = 1 / (1 + ratio * ratio);
            } else {
              const r2 = ratio * ratio;
              h = 1 / (1 + r2 * r2);
            }
          }
          mask[row + x] = mask[row + x]! * h;
        }
      }
    }
  }
}

// Fast O(1)-per-pixel separable box mean with edge clamping for live spectral background estimation.
function separableBoxMean32(
  src: Float32Array,
  temp: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const win = 2 * radius + 1;
  const invWin = 1 / win;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let acc = src[row]! * (radius + 1);
    for (let k = 1; k <= radius; k++) {
      acc += src[row + Math.min(width - 1, k)]!;
    }
    temp[row] = acc * invWin;
    for (let x = 1; x < width; x++) {
      const addIdx = x + radius < width ? x + radius : width - 1;
      const subIdx = x - radius - 1 >= 0 ? x - radius - 1 : 0;
      acc += src[row + addIdx]! - src[row + subIdx]!;
      temp[row + x] = acc * invWin;
    }
  }

  for (let x = 0; x < width; x++) {
    let acc = temp[x]! * (radius + 1);
    for (let k = 1; k <= radius; k++) {
      acc += temp[Math.min(height - 1, k) * width + x]!;
    }
    dst[x] = acc * invWin;
    for (let y = 1; y < height; y++) {
      const addY = y + radius < height ? y + radius : height - 1;
      const subY = y - radius - 1 >= 0 ? y - radius - 1 : 0;
      acc += temp[addY * width + x]! - temp[subY * width + x]!;
      dst[y * width + x] = acc * invWin;
    }
  }
}

function histogramMedian(
  values: Float32Array,
  total: number,
  minVal: number,
  maxVal: number,
  hist: Int32Array,
): number {
  const span = maxVal - minVal;
  if (!(span > 1e-8)) return minVal;
  hist.fill(0);
  const scale = 255 / span;
  for (let i = 0; i < total; i++) {
    const bin = Math.min(255, Math.max(0, ((values[i]! - minVal) * scale) | 0));
    hist[bin] = hist[bin]! + 1;
  }
  const mid = total >> 1;
  let acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b]!;
    if (acc >= mid) {
      return minVal + ((b + 0.5) / 256) * span;
    }
  }
  return minVal + 0.5 * span;
}

// Fast Hann-windowed FFT + 9x9 box-mean background + histogram MAD Z-score peak detector (~2-4ms at 256px).
export function detectLivePeaks32(
  yChannel: Float32Array,
  activeW: number,
  activeH: number,
  fftW: number,
  fftH: number,
  fftScratch: Fft32Scratch,
  scratch: NotchLiveScratch,
  zThresh = 5.5,
  maxPeaks = 4,
): NormalizedPeak[] {
  const activeTotal = activeW * activeH;
  const total = fftW * fftH;
  const { detRe, detIm, detSpec, bgTemp, bgMean, resid, hist, hannX, hannY } = scratch;

  let sum = 0;
  for (let i = 0; i < activeTotal; i++) sum += yChannel[i]!;
  const mean = sum / Math.max(1, activeTotal);

  detRe.fill(0, 0, total);
  detIm.fill(0, 0, total);
  for (let y = 0; y < activeH; y++) {
    const wy = hannY[y]!;
    const srcRow = y * activeW;
    const dstRow = y * fftW;
    for (let x = 0; x < activeW; x++) {
      detRe[dstRow + x] = (yChannel[srcRow + x]! - mean) * wy * hannX[x]!;
    }
  }

  fft2d32(detRe, detIm, fftW, fftH, fftScratch, false);
  fftShift2d32InPlace(detRe, fftW, fftH);
  fftShift2d32InPlace(detIm, fftW, fftH);

  for (let i = 0; i < total; i++) {
    const r = detRe[i]!;
    const im = detIm[i]!;
    detSpec[i] = Math.log1p(Math.sqrt(r * r + im * im));
  }

  // Hollow annular box-mean background (outer ring minus 5x5 peak core) in O(1)/px:
  // excludes the peak's own Hann main lobe just like a 2D median filter, at ~500x the speed.
  const outerR = Math.max(5, Math.min(8, Math.round(Math.min(fftW, fftH) / 32)));
  const innerR = 2;
  separableBoxMean32(detSpec, bgTemp, bgMean, fftW, fftH, outerR);
  separableBoxMean32(detSpec, bgTemp, resid, fftW, fftH, innerR);

  const outerArea = (2 * outerR + 1) * (2 * outerR + 1);
  const innerArea = (2 * innerR + 1) * (2 * innerR + 1);
  const invRingArea = 1 / (outerArea - innerArea);

  let minR = Infinity;
  let maxR = -Infinity;
  for (let i = 0; i < total; i++) {
    const ringBg = (outerArea * bgMean[i]! - innerArea * resid[i]!) * invRingArea;
    const v = detSpec[i]! - ringBg;
    resid[i] = v;
    if (v < minR) minR = v;
    if (v > maxR) maxR = v;
  }

  const med = histogramMedian(resid, total, minR, maxR, hist);
  let maxDev = 0;
  for (let i = 0; i < total; i++) {
    const d = Math.abs(resid[i]! - med);
    bgTemp[i] = d;
    if (d > maxDev) maxDev = d;
  }
  const rawMad = histogramMedian(bgTemp, total, 0, maxDev, hist);
  // Floor MAD & require real spectral amplitude so noiseless scenes or step edges never trigger false notches.
  const mad = Math.max(rawMad, 0.22);
  const invScale = 1 / (1.4826 * mad);
  const minResidualProminence = 1.35;
  const minPeakLogMag = Math.log1p(Math.sqrt(activeTotal) * 0.14);

  const dcY = fftH >> 1;
  const dcX = fftW >> 1;
  // Exclude ~6-8 cycles around DC (resolution-invariant so 512/1024px captures still catch low-freq Moire).
  const minRadius = Math.max(6, Math.round(7 * (Math.min(fftW, fftH) / Math.min(activeW, activeH))));
  const minR2 = minRadius * minRadius;

  const rawCandidates: Array<{ y: number; x: number; z: number }> = [];
  for (let y = 0; y < fftH; y++) {
    const dy = y - dcY;
    if (dy > 0) continue; // Canonical upper half-plane only (conjugate symmetry).
    const dy2 = dy * dy;
    const row = y * fftW;
    for (let x = 0; x < fftW; x++) {
      const dx = x - dcX;
      if (dy === 0 && dx <= 0) continue;
      if (dy2 + dx * dx < minR2) continue;

      if (detSpec[row + x]! < minPeakLogMag) continue;
      const curRes = resid[row + x]!;
      if (curRes < minResidualProminence) continue;
      const z = (curRes - med) * invScale;
      if (z <= zThresh) continue;

      // On horizontal/vertical DC axes (dx=0 or dy=0), verify 1D prominence along the axis itself
      // so continuous edge-leakage ridges are rejected while true periodic stripes pass cleanly.
      if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1) {
        const curMag = detSpec[row + x]!;
        let axisNeighbors = 0;
        let axisCount = 0;
        if (Math.abs(dx) <= 1) {
          for (const oy of [-4, -3, 3, 4]) {
            const ny = y + oy;
            if (ny >= 0 && ny < fftH) {
              axisNeighbors += detSpec[ny * fftW + x]!;
              axisCount++;
            }
          }
        } else {
          for (const ox of [-4, -3, 3, 4]) {
            const nx = x + ox;
            if (nx >= 0 && nx < fftW) {
              axisNeighbors += detSpec[row + nx]!;
              axisCount++;
            }
          }
        }
        if (axisCount > 0 && curMag - axisNeighbors / axisCount < 0.85) continue;
      }

      // Sparse 5x5 local-maximum check only for pixels that already pass zThresh.
      let isMax = true;
      for (let oy = -2; oy <= 2 && isMax; oy++) {
        const ny = y + oy;
        if (ny < 0 || ny >= fftH) continue;
        const nRow = ny * fftW;
        for (let ox = -2; ox <= 2; ox++) {
          const nx = x + ox;
          if (nx < 0 || nx >= fftW || (ox === 0 && oy === 0)) continue;
          if (resid[nRow + nx]! > curRes) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) {
        rawCandidates.push({ y, x, z });
      }
    }
  }

  rawCandidates.sort((a, b) => b.z - a.z);
  const strongestZ = rawCandidates[0]?.z ?? 0;
  const minRelativeZ = strongestZ * 0.35;

  const minSep = Math.max(4, Math.round(Math.min(fftW, fftH) * 0.035));
  const minSep2 = minSep * minSep;
  const picked: Array<{ y: number; x: number; z: number }> = [];

  for (const cand of rawCandidates) {
    if (cand.z < minRelativeZ) break;
    let tooClose = false;
    for (const s of picked) {
      const d1 = periodicDist(cand.y, s.y, fftH);
      const d2 = periodicDist(cand.x, s.x, fftW);
      if (d1 * d1 + d2 * d2 < minSep2) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      picked.push(cand);
      if (picked.length >= maxPeaks) break;
    }
  }

  const scaleX = activeW / fftW;
  const scaleY = activeH / fftH;
  return picked.map((p) => ({
    cyclesX: (p.x - dcX) * scaleX,
    cyclesY: (p.y - dcY) * scaleY,
    zScore: p.z,
  }));
}

interface TrackedPeak {
  cyclesX: number;
  cyclesY: number;
  zScore: number;
  hits: number;
  misses: number;
}

/**
 * Temporal EMA + hysteresis tracker so live auto-detected notches stay rock-steady without flicker.
 */
export class PeakTracker {
  private tracks: TrackedPeak[] = [];
  private readonly alpha: number;
  private readonly maxPeaks: number;
  private readonly minHitsToActivate: number;
  private readonly maxMissesToDrop: number;
  private readonly matchRadius: number;

  constructor(options?: {
    alpha?: number;
    maxPeaks?: number;
    minHitsToActivate?: number;
    maxMissesToDrop?: number;
    matchRadius?: number;
  }) {
    this.alpha = options?.alpha ?? 0.25;
    this.maxPeaks = options?.maxPeaks ?? 4;
    this.minHitsToActivate = options?.minHitsToActivate ?? 2;
    this.maxMissesToDrop = options?.maxMissesToDrop ?? 5;
    this.matchRadius = options?.matchRadius ?? 2.8;
  }

  reset(): void {
    this.tracks = [];
  }

  update(detections: readonly NormalizedPeak[]): NormalizedPeak[] {
    const matchedTracks = new Set<number>();

    for (const det of detections) {
      let bestIdx = -1;
      let bestDist = this.matchRadius;
      for (let i = 0; i < this.tracks.length; i++) {
        if (matchedTracks.has(i)) continue;
        const tr = this.tracks[i]!;
        const d = Math.hypot(det.cyclesX - tr.cyclesX, det.cyclesY - tr.cyclesY);
        if (d <= bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }

      if (bestIdx >= 0) {
        matchedTracks.add(bestIdx);
        const tr = this.tracks[bestIdx]!;
        tr.cyclesX = (1 - this.alpha) * tr.cyclesX + this.alpha * det.cyclesX;
        tr.cyclesY = (1 - this.alpha) * tr.cyclesY + this.alpha * det.cyclesY;
        tr.zScore = (1 - this.alpha) * tr.zScore + this.alpha * det.zScore;
        tr.hits = Math.min(8, tr.hits + 1);
        tr.misses = 0;
      } else {
        this.tracks.push({
          cyclesX: det.cyclesX,
          cyclesY: det.cyclesY,
          zScore: det.zScore,
          hits: 1,
          misses: 0,
        });
      }
    }

    for (let i = this.tracks.length - 1; i >= 0; i--) {
      if (!matchedTracks.has(i)) {
        const tr = this.tracks[i]!;
        tr.misses++;
        if (tr.misses >= this.maxMissesToDrop) {
          this.tracks.splice(i, 1);
        }
      }
    }

    return this.getActivePeaks();
  }

  getActivePeaks(): NormalizedPeak[] {
    return this.tracks
      .filter((t) => t.hits >= this.minHitsToActivate)
      .sort((a, b) => b.zScore - a.zScore)
      .slice(0, this.maxPeaks)
      .map((t) => ({ cyclesX: t.cyclesX, cyclesY: t.cyclesY, zScore: t.zScore }));
  }
}

export function packSpectrumAndRadial(
  re: Float32Array,
  im: Float32Array,
  mask: Float32Array | null,
  fftW: number,
  fftH: number,
  radialBinMap: Uint8Array,
  radialCounts: Float32Array,
): {
  spectrumBytes: Uint8Array;
  radialBefore: Float32Array;
  radialAfter: Float32Array;
} {
  const total = fftW * fftH;
  const radialBefore = new Float32Array(RADIAL_BINS);
  const radialAfter = new Float32Array(RADIAL_BINS);
  const rawLog = new Float32Array(total);
  let lo = Infinity;
  let hi = -Infinity;

  for (let i = 0; i < total; i++) {
    const r = re[i]!;
    const iv = im[i]!;
    const mag = Math.sqrt(r * r + iv * iv);
    const logBefore = Math.log1p(mag);
    rawLog[i] = logBefore;
    if (logBefore < lo) lo = logBefore;
    if (logBefore > hi) hi = logBefore;

    const bin = radialBinMap[i]!;
    if (bin < RADIAL_BINS) {
      radialBefore[bin] = radialBefore[bin]! + logBefore;
      const m = mask ? mask[i]! : 1;
      radialAfter[bin] = radialAfter[bin]! + Math.log1p(mag * m);
    }
  }

  for (let b = 0; b < RADIAL_BINS; b++) {
    const c = radialCounts[b]!;
    if (c > 0) {
      radialBefore[b] = radialBefore[b]! / c;
      radialAfter[b] = radialAfter[b]! / c;
    }
  }

  const spectrumBytes = new Uint8Array(total);
  const invSpan = hi > lo ? 255 / (hi - lo) : 0;
  for (let i = 0; i < total; i++) {
    spectrumBytes[i] = Math.min(255, Math.max(0, Math.round((rawLog[i]! - lo) * invSpan)));
  }

  return { spectrumBytes, radialBefore, radialAfter };
}
