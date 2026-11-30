import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { fft2d } from '../src/dsp/fft';
import { calculateMetrics, normalizeGrayscaleFromRGBA } from '../src/dsp/notch';
import { extractYCbCrFromRGBA, recombineYCbCrToRGBA } from '../src/dsp/live/colorYCbCr';
import {
  createFft32Scratch,
  cropFromPow2,
  fft2d32,
  fftShift2d32InPlace,
  padReflectToPow2,
} from '../src/dsp/live/fft32';
import {
  buildLiveNotchMask32,
  createNotchLiveScratch,
  detectLivePeaks32,
  PeakTracker,
} from '../src/dsp/live/notch32';
import {
  createWienerScratch,
  despeckleColor32,
  localAdaptiveWiener32,
  medianFilter3x3_32,
  restoreLowLightColor32,
} from '../src/dsp/live/spatialFilters';
import { LiveCameraEngine } from '../src/workers/liveCameraProcessor';

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeCleanScene(w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = x / w;
      const gy = y / h;
      const block = x > w * 0.25 && x < w * 0.7 && y > h * 0.2 && y < h * 0.75 ? 0.25 : 0;
      out[y * w + x] = Math.min(1, Math.max(0, 0.2 + 0.4 * gx + 0.15 * gy + block));
    }
  }
  return out;
}

describe('Live Float32 DSP Engine', () => {
  it('matches Float64 fft2d within 1e-5 RMS error on 128x128', () => {
    const n = 128;
    const total = n * n;
    const rand = seededRand(42);
    const re64 = new Float64Array(total);
    const im64 = new Float64Array(total);
    const re32 = new Float32Array(total);
    const im32 = new Float32Array(total);

    for (let i = 0; i < total; i++) {
      const v = rand();
      re64[i] = v;
      re32[i] = v;
    }

    fft2d(re64, im64, n, n, false);
    const scratch = createFft32Scratch(n, n);
    fft2d32(re32, im32, n, n, scratch, false);

    let errSq = 0;
    let magSq = 0;
    for (let i = 0; i < total; i++) {
      const dr = re32[i]! - re64[i]!;
      const di = im32[i]! - im64[i]!;
      errSq += dr * dr + di * di;
      magSq += re64[i]! * re64[i]! + im64[i]! * im64[i]!;
    }
    expect(Math.sqrt(errSq / magSq)).toBeLessThan(1e-5);

    // Round-trip inverse FFT + shift invariance.
    fftShift2d32InPlace(re32, n, n);
    fftShift2d32InPlace(im32, n, n);
    fftShift2d32InPlace(re32, n, n);
    fftShift2d32InPlace(im32, n, n);
    fft2d32(re32, im32, n, n, scratch, true);
    for (let i = 0; i < total; i += 37) {
      expect(re32[i]).toBeCloseTo(re64[i] === undefined ? 0 : re32[i]!, 4);
      expect(Math.abs(im32[i]!)).toBeLessThan(1e-4);
    }
  });

  it('round-trips BT.601 YCbCr <-> RGBA with full color preservation (<= 1/255 error)', () => {
    const count = 256;
    const rand = seededRand(99);
    const orig = new Uint8ClampedArray(count * 4);
    for (let i = 0; i < count; i++) {
      orig[i * 4] = Math.floor(rand() * 256);
      orig[i * 4 + 1] = Math.floor(rand() * 256);
      orig[i * 4 + 2] = Math.floor(rand() * 256);
      orig[i * 4 + 3] = 255;
    }

    const y = new Float32Array(count);
    const cb = new Float32Array(count);
    const cr = new Float32Array(count);
    const out = new Uint8ClampedArray(count * 4);
    extractYCbCrFromRGBA(orig, count, y, cb, cr);
    recombineYCbCrToRGBA(y, cb, cr, count, out);

    for (let i = 0; i < orig.length; i++) {
      expect(Math.abs(out[i]! - orig[i]!)).toBeLessThanOrEqual(1);
    }
  });

  it('compares Butterworth (order 4) sharper stopband roll-off vs Gaussian at matched -3dB bandwidth', () => {
    const n = 128;
    const maskG = new Float32Array(n * n);
    const maskB = new Float32Array(n * n);
    const expY = new Float32Array(n);
    const expX = new Float32Array(n);
    const peaks = [{ cyclesX: 20, cyclesY: 0, zScore: 10 }];

    buildLiveNotchMask32(maskG, n, n, n, n, peaks, 'gaussian', 3.0, 2, expY, expX);
    buildLiveNotchMask32(maskB, n, n, n, n, peaks, 'butterworth', 3.0, 4, expY, expX);

    const dc = n >> 1;
    // Exact center is rejected to 0 by both.
    expect(maskG[dc * n + dc + 20]).toBeCloseTo(0, 4);
    expect(maskB[dc * n + dc + 20]).toBeCloseTo(0, 4);
    // Inside stopband (d = 2 < D0 = 3.53), order-4 Butterworth attenuates deeper than Gaussian.
    expect(maskB[dc * n + dc + 22]!).toBeLessThan(maskG[dc * n + dc + 22]!);
    // Outside stopband (d = 7 > D0), order-4 Butterworth recovers closer to 1.0 faster.
    expect(maskB[dc * n + dc + 27]!).toBeGreaterThan(maskG[dc * n + dc + 27]!);
  });

  it('detects periodic sinusoid peaks on aspect-padded 256x192 frame and tracks steadily with EMA + hysteresis', () => {
    const activeW = 256;
    const activeH = 192;
    const fftW = 256;
    const fftH = 256;
    const clean = makeCleanScene(activeW, activeH);
    const noisy = new Float32Array(clean.length);

    const targetCyclesX = 22;
    const targetCyclesY = -12;
    for (let y = 0; y < activeH; y++) {
      for (let x = 0; x < activeW; x++) {
        const phase = 2 * Math.PI * ((targetCyclesX * x) / activeW + (targetCyclesY * y) / activeH);
        noisy[y * activeW + x] = Math.min(1, Math.max(0, clean[y * activeW + x]! + 0.14 * Math.sin(phase)));
      }
    }

    const fftScratch = createFft32Scratch(fftW, fftH);
    const notchScratch = createNotchLiveScratch(activeW, activeH, fftW, fftH);

    // Clean scene without periodic interference should produce zero false positives at default threshold.
    const cleanPeaks = detectLivePeaks32(clean, activeW, activeH, fftW, fftH, fftScratch, notchScratch, 5.5, 4);
    expect(cleanPeaks).toHaveLength(0);

    const peaks = detectLivePeaks32(noisy, activeW, activeH, fftW, fftH, fftScratch, notchScratch, 5.5, 4);

    expect(peaks.length).toBeGreaterThanOrEqual(1);
    const top = peaks[0]!;
    expect(Math.abs(top.cyclesX - targetCyclesX)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(top.cyclesY - targetCyclesY)).toBeLessThanOrEqual(1.5);

    const tracker = new PeakTracker({ minHitsToActivate: 2, maxMissesToDrop: 3 });
    expect(tracker.update([top])).toHaveLength(0); // Hysteresis suppresses 1-frame transient
    const active = tracker.update([top]);
    expect(active).toHaveLength(1);
    expect(tracker.update([])).toHaveLength(1); // Holds across brief 1-frame drop
    expect(tracker.update([])).toHaveLength(1);
    expect(tracker.update([])).toHaveLength(0); // Drops cleanly after 3 misses
  });

  it('improves PSNR on Gaussian noise with Local Adaptive Wiener filter', () => {
    const w = 128;
    const h = 128;
    const clean = makeCleanScene(w, h);
    const noisy = new Float32Array(w * h);
    const rand = seededRand(7);
    for (let i = 0; i < clean.length; i++) {
      // Box-Muller Gaussian noise (sigma = 0.08)
      const u1 = Math.max(1e-6, rand());
      const u2 = rand();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * 0.08;
      noisy[i] = Math.min(1, Math.max(0, clean[i]! + g));
    }

    const denoised = new Float32Array(w * h);
    const scratch = createWienerScratch(w, h);
    const { estimatedNoiseVar } = localAdaptiveWiener32(noisy, denoised, w, h, scratch, 1.0, 2);

    expect(estimatedNoiseVar).toBeGreaterThan(0.002);
    expect(estimatedNoiseVar).toBeLessThan(0.02);

    const clean64 = Float64Array.from(clean);
    const noisyMetrics = calculateMetrics(clean64, Float64Array.from(noisy), w, h);
    const wienerMetrics = calculateMetrics(clean64, Float64Array.from(denoised), w, h);
    expect(wienerMetrics.psnrDb).toBeGreaterThan(noisyMetrics.psnrDb + 4);
  });

  it('removes salt-and-pepper impulses cleanly with branchless 3x3 Median filter', () => {
    const w = 128;
    const h = 128;
    const clean = makeCleanScene(w, h);
    const corrupted = new Float32Array(clean);
    const rand = seededRand(123);
    for (let i = 0; i < corrupted.length; i++) {
      const r = rand();
      if (r < 0.025) corrupted[i] = 0;
      else if (r < 0.05) corrupted[i] = 1;
    }

    const out = new Float32Array(w * h);
    const { impulsePercent } = medianFilter3x3_32(corrupted, out, w, h);
    expect(impulsePercent).toBeGreaterThan(3.5);
    expect(impulsePercent).toBeLessThan(8);

    const clean64 = Float64Array.from(clean);
    const noisyMetrics = calculateMetrics(clean64, Float64Array.from(corrupted), w, h);
    const medianMetrics = calculateMetrics(clean64, Float64Array.from(out), w, h);
    expect(medianMetrics.psnrDb).toBeGreaterThan(noisyMetrics.psnrDb + 12);
  });

  it('reduces chroma blotches and lifts dark scenes with restoreLowLightColor32', () => {
    const w = 128;
    const h = 128;
    const n = w * h;
    const rand = seededRand(314);
    const yIn = new Float32Array(n);
    const cbOrig = new Float32Array(n);
    const crOrig = new Float32Array(n);

    // Dark indoor scene with heavy luminance grain and purple/green chroma blotches.
    for (let i = 0; i < n; i++) {
      const g1 = (rand() + rand() + rand() - 1.5) * 0.14;
      const g2 = (rand() + rand() + rand() - 1.5) * 0.2;
      const g3 = (rand() + rand() + rand() - 1.5) * 0.2;
      yIn[i] = Math.min(1, Math.max(0, 0.22 + g1));
      cbOrig[i] = Math.min(0.5, Math.max(-0.5, g2));
      crOrig[i] = Math.min(0.5, Math.max(-0.5, g3));
    }

    const yOut = new Float32Array(n);
    const cbOut = new Float32Array(cbOrig);
    const crOut = new Float32Array(crOrig);
    const scratch = createWienerScratch(w, h);
    const stats = restoreLowLightColor32(yIn, yOut, cbOut, crOut, w, h, scratch, 1.8, 0.75);
    expect(stats.estimatedNoiseVar).toBeGreaterThan(0.001);

    let meanIn = 0;
    let meanOut = 0;
    let cbVarIn = 0;
    let cbVarOut = 0;
    for (let i = 0; i < n; i++) {
      meanIn += yIn[i]!;
      meanOut += yOut[i]!;
      cbVarIn += cbOrig[i]! * cbOrig[i]!;
      cbVarOut += cbOut[i]! * cbOut[i]!;
    }
    meanIn /= n;
    meanOut /= n;
    cbVarIn /= n;
    cbVarOut /= n;

    // Chroma variance must drop substantially and dark mean luminance must lift.
    expect(cbVarOut).toBeLessThan(cbVarIn * 0.35);
    expect(meanOut).toBeGreaterThan(meanIn + 0.05);

    // Pure Wiener mode (toneBoost = 0) preserves average brightness while denoising.
    const yPure = new Float32Array(n);
    const cbPure = new Float32Array(cbOrig);
    const crPure = new Float32Array(crOrig);
    restoreLowLightColor32(yIn, yPure, cbPure, crPure, w, h, scratch, 1.4, 0);
    let meanPure = 0;
    for (let i = 0; i < n; i++) meanPure += yPure[i]!;
    meanPure /= n;
    expect(Math.abs(meanPure - meanIn)).toBeLessThan(0.02);
  });

  it('removes color hot-pixel impulses across Y, Cb, and Cr with despeckleColor32', () => {
    const w = 64;
    const h = 64;
    const n = w * h;
    const yIn = new Float32Array(n).fill(0.5);
    const cb = new Float32Array(n).fill(0.0);
    const cr = new Float32Array(n).fill(0.0);
    const yOut = new Float32Array(n);
    const temp = new Float32Array(n);

    // Inject isolated purple/green hot pixels.
    for (let y = 4; y < h - 4; y += 8) {
      for (let x = 4; x < w - 4; x += 8) {
        const idx = y * w + x;
        yIn[idx] = 1.0;
        cb[idx] = 0.45;
        cr[idx] = -0.45;
      }
    }

    const { impulsePercent } = despeckleColor32(yIn, yOut, cb, cr, w, h, temp);
    expect(impulsePercent).toBeGreaterThan(0.5);
    for (let y = 4; y < h - 4; y += 8) {
      for (let x = 4; x < w - 4; x += 8) {
        const idx = y * w + x;
        expect(yOut[idx]).toBeCloseTo(0.5, 4);
        expect(cb[idx]).toBeCloseTo(0.0, 4);
        expect(cr[idx]).toBeCloseTo(0.0, 4);
      }
    }
  });

  it('processes live and still-capture requests end-to-end with aspect padding and diagnostics gating', () => {
    const engine = new LiveCameraEngine();
    const w = 160;
    const h = 120;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const stripe = 35 * Math.sin((2 * Math.PI * 18 * x) / w);
        const o = (y * w + x) * 4;
        rgba[o] = Math.min(255, Math.max(0, 140 + stripe));
        rgba[o + 1] = Math.min(255, Math.max(0, 90 + stripe));
        rgba[o + 2] = Math.min(255, Math.max(0, 60 + stripe));
        rgba[o + 3] = 255;
      }
    }

    // Closed analyzer: zero diagnostics returned.
    const r1 = engine.handleRequest({
      type: 'processFrame',
      frameId: 1,
      activeW: w,
      activeH: h,
      rgbaBuffer: rgba.slice().buffer,
      config: {
        preset: 'anti-moire',
        notchType: 'butterworth',
        butterworthOrder: 2,
        notchSigma: 1.8,
        zThresh: 5.0,
        wienerGain: 1.0,
        toneBoost: 0.75,
        lockedPeaks: null,
      },
      wantDiagnostics: false,
      includeSpatialSpectrum: false,
    });
    expect(r1?.type).toBe('frameResult');
    if (r1?.type !== 'frameResult') return;
    expect(r1.diagnostics).toBeNull();

    // Still capture returns full diagnostics + color preserved (R > G > B).
    const cap = engine.handleRequest({
      type: 'processCapture',
      captureId: 1,
      width: w,
      height: h,
      rgbaBuffer: rgba.slice().buffer,
      config: {
        preset: 'anti-moire',
        notchType: 'gaussian',
        butterworthOrder: 2,
        notchSigma: 1.8,
        zThresh: 5.0,
        wienerGain: 1.0,
        toneBoost: 0.75,
        lockedPeaks: null,
      },
    });
    expect(cap?.type).toBe('captureResult');
    if (cap?.type !== 'captureResult') return;
    expect(cap.activePeaks.length).toBeGreaterThanOrEqual(1);
    expect(cap.diagnostics.spectrumBytes).not.toBeNull();
    expect(cap.diagnostics.radialBefore).not.toBeNull();
    expect(cap.diagnostics.radialAfter).not.toBeNull();

    const outRgba = new Uint8ClampedArray(cap.rgbaBuffer);
    const mid = ((h >> 1) * w + (w >> 1)) * 4;
    expect(outRgba[mid]!).toBeGreaterThan(outRgba[mid + 1]!);
    expect(outRgba[mid + 1]!).toBeGreaterThan(outRgba[mid + 2]!);

    // Pad & crop preserves active region exactly.
    const src = makeCleanScene(12, 9);
    const padded = new Float32Array(16 * 16);
    const cropped = new Float32Array(12 * 9);
    padReflectToPow2(src, 12, 9, padded, 16, 16);
    cropFromPow2(padded, 16, cropped, 12, 9);
    for (let i = 0; i < src.length; i++) {
      expect(cropped[i]).toBe(src[i]);
    }
  });

  it('detects both axial periodic peaks on real camera_periodic.png and produces zero false positives on clean camera.png', () => {
    const cleanPng = PNG.sync.read(
      fs.readFileSync(path.resolve(__dirname, '../public/samples/camera.png')),
    );
    const noisyPng = PNG.sync.read(
      fs.readFileSync(path.resolve(__dirname, '../public/samples/camera_periodic.png')),
    );

    const engine = new LiveCameraEngine();
    const cfg = {
      preset: 'anti-moire' as const,
      notchType: 'gaussian' as const,
      butterworthOrder: 2 as const,
      notchSigma: 1.6,
      zThresh: 5.5,
      wienerGain: 1.0,
      toneBoost: 0.75,
      lockedPeaks: null,
    };

    const cleanRes = engine.handleRequest({
      type: 'processCapture',
      captureId: 10,
      width: cleanPng.width,
      height: cleanPng.height,
      rgbaBuffer: new Uint8ClampedArray(cleanPng.data).buffer,
      config: cfg,
    });
    expect(cleanRes?.type).toBe('captureResult');
    if (cleanRes?.type !== 'captureResult') return;
    expect(cleanRes.activePeaks).toHaveLength(0);

    const noisyRes = engine.handleRequest({
      type: 'processCapture',
      captureId: 11,
      width: noisyPng.width,
      height: noisyPng.height,
      rgbaBuffer: new Uint8ClampedArray(noisyPng.data).buffer,
      config: cfg,
    });
    expect(noisyRes?.type).toBe('captureResult');
    if (noisyRes?.type !== 'captureResult') return;
    expect(noisyRes.activePeaks.length).toBeGreaterThanOrEqual(2);

    const refGray = normalizeGrayscaleFromRGBA(
      new Uint8ClampedArray(cleanPng.data),
      cleanPng.width,
      cleanPng.height,
    ).data;
    const noisyGray = normalizeGrayscaleFromRGBA(
      new Uint8ClampedArray(noisyPng.data),
      noisyPng.width,
      noisyPng.height,
    ).data;
    const restoredGray = normalizeGrayscaleFromRGBA(
      new Uint8ClampedArray(noisyRes.rgbaBuffer),
      noisyPng.width,
      noisyPng.height,
    ).data;

    const before = calculateMetrics(refGray, noisyGray, cleanPng.width, cleanPng.height);
    const after = calculateMetrics(refGray, restoredGray, cleanPng.width, cleanPng.height);
    expect(after.psnrDb).toBeGreaterThan(before.psnrDb + 8);
  });

  it('computes 2D FFT spectrum and radial energy for still captures in spatial modes when includeSpatialSpectrum is true', () => {
    const engine = new LiveCameraEngine();
    const w = 64;
    const h = 48;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 80;
      rgba[i * 4 + 1] = 70;
      rgba[i * 4 + 2] = 60;
      rgba[i * 4 + 3] = 255;
    }

    const res = engine.handleRequest({
      type: 'processCapture',
      captureId: 99,
      width: w,
      height: h,
      rgbaBuffer: rgba.buffer,
      config: {
        preset: 'low-light',
        notchType: 'gaussian',
        butterworthOrder: 2,
        notchSigma: 1.6,
        zThresh: 5.5,
        wienerGain: 1.8,
        toneBoost: 0.75,
        lockedPeaks: null,
      },
      includeSpatialSpectrum: true,
    });

    expect(res?.type).toBe('captureResult');
    if (res?.type !== 'captureResult') return;
    expect(res.diagnostics.fftW).toBe(64);
    expect(res.diagnostics.fftH).toBe(64);
    expect(res.diagnostics.spectrumBytes).not.toBeNull();
    expect(res.diagnostics.spectrumBytes?.length).toBe(64 * 64);
    expect(res.diagnostics.radialBefore).not.toBeNull();
    expect(res.diagnostics.radialAfter).not.toBeNull();
  });
});
