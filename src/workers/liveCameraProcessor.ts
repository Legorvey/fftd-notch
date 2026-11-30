import { extractYCbCrFromRGBA, recombineYCbCrToRGBA } from '../dsp/live/colorYCbCr';
import {
  createFft32Scratch,
  cropFromPow2,
  fft2d32,
  fftShift2d32InPlace,
  nextPowerOfTwo,
  padReflectToPow2,
  type Fft32Scratch,
} from '../dsp/live/fft32';
import {
  buildLiveNotchMask32,
  createNotchLiveScratch,
  detectLivePeaks32,
  normalizedPeakToFftCoord,
  packSpectrumAndRadial,
  PeakTracker,
  type NotchLiveScratch,
} from '../dsp/live/notch32';
import {
  createWienerScratch,
  despeckleColor32,
  restoreLowLightColor32,
  type WienerScratch,
} from '../dsp/live/spatialFilters';
import type {
  LiveDiagnostics,
  LiveFilterConfig,
  LiveWorkerRequest,
  LiveWorkerResponse,
  NormalizedPeak,
} from '../dsp/live/types';

interface FrameWorkspace {
  activeW: number;
  activeH: number;
  fftW: number;
  fftH: number;
  yIn: Float32Array;
  yOut: Float32Array;
  cb: Float32Array;
  cr: Float32Array;
  fftRe: Float32Array;
  fftIm: Float32Array;
  mask: Float32Array;
  fftScratch: Fft32Scratch;
  notchScratch: NotchLiveScratch;
  wienerScratch: WienerScratch;
}

const MAX_CAPTURE_POW2 = 1024;
const DETECT_EVERY_N_FRAMES = 2;

export class LiveCameraEngine {
  private liveWs: FrameWorkspace | null = null;
  private tracker = new PeakTracker();
  private detectTick = 0;

  private ensureWorkspace(activeW: number, activeH: number, maxPow2: number): FrameWorkspace {
    const fftW = Math.min(maxPow2, nextPowerOfTwo(activeW));
    const fftH = Math.min(maxPow2, nextPowerOfTwo(activeH));
    if (
      this.liveWs &&
      this.liveWs.activeW === activeW &&
      this.liveWs.activeH === activeH &&
      this.liveWs.fftW === fftW &&
      this.liveWs.fftH === fftH
    ) {
      return this.liveWs;
    }

    const activeTotal = activeW * activeH;
    const fftTotal = fftW * fftH;
    this.liveWs = {
      activeW,
      activeH,
      fftW,
      fftH,
      yIn: new Float32Array(activeTotal),
      yOut: new Float32Array(activeTotal),
      cb: new Float32Array(activeTotal),
      cr: new Float32Array(activeTotal),
      fftRe: new Float32Array(fftTotal),
      fftIm: new Float32Array(fftTotal),
      mask: new Float32Array(fftTotal),
      fftScratch: createFft32Scratch(fftW, fftH),
      notchScratch: createNotchLiveScratch(activeW, activeH, fftW, fftH),
      wienerScratch: createWienerScratch(activeW, activeH),
    };
    return this.liveWs;
  }

  resetTracker(): void {
    this.tracker.reset();
    this.detectTick = 0;
  }

  release(): void {
    this.liveWs = null;
    this.tracker.reset();
    this.detectTick = 0;
  }

  private runPipeline(
    ws: FrameWorkspace,
    rgba: Uint8ClampedArray,
    config: LiveFilterConfig,
    wantDiagnostics: boolean,
    includeSpatialSpectrum: boolean,
    isStillCapture: boolean,
  ): { activePeaks: NormalizedPeak[]; diagnostics: LiveDiagnostics | null } {
    const { activeW, activeH, fftW, fftH, yIn, yOut, cb, cr, fftRe, fftIm, mask } = ws;
    const activeTotal = activeW * activeH;
    const fftTotal = fftW * fftH;

    extractYCbCrFromRGBA(rgba, activeTotal, yIn, cb, cr);

    let activePeaks: NormalizedPeak[] = config.lockedPeaks ?? [];
    let noiseVariance: number | null = null;
    let impulsePercent: number | null = null;
    let spectrumReady = false;
    let appliedMask: Float32Array | null = null;

    if (config.preset === 'original') {
      yOut.set(yIn);
    } else if (config.preset === 'anti-moire') {
      if (config.lockedPeaks) {
        activePeaks = config.lockedPeaks;
      } else if (isStillCapture) {
        activePeaks = detectLivePeaks32(
          yIn,
          activeW,
          activeH,
          fftW,
          fftH,
          ws.fftScratch,
          ws.notchScratch,
          config.zThresh,
          4,
        );
      } else {
        // Amortize Hann detection across every 2nd live frame to keep mobile >=25 FPS.
        if (this.detectTick % DETECT_EVERY_N_FRAMES === 0) {
          const det = detectLivePeaks32(
            yIn,
            activeW,
            activeH,
            fftW,
            fftH,
            ws.fftScratch,
            ws.notchScratch,
            config.zThresh,
            4,
          );
          activePeaks = this.tracker.update(det);
        } else {
          activePeaks = this.tracker.getActivePeaks();
        }
        this.detectTick++;
      }

      padReflectToPow2(yIn, activeW, activeH, fftRe, fftW, fftH);
      fftIm.fill(0, 0, fftTotal);
      fft2d32(fftRe, fftIm, fftW, fftH, ws.fftScratch, false);
      fftShift2d32InPlace(fftRe, fftW, fftH);
      fftShift2d32InPlace(fftIm, fftW, fftH);
      spectrumReady = true;

      if (activePeaks.length > 0) {
        buildLiveNotchMask32(
          mask,
          fftW,
          fftH,
          activeW,
          activeH,
          activePeaks,
          config.notchType,
          config.notchSigma,
          config.butterworthOrder,
          ws.notchScratch.expY,
          ws.notchScratch.expX,
        );
        appliedMask = mask;
      }

      // Pack diagnostics before multiplying fftRe/fftIm by mask so radialBefore vs radialAfter are exact.
      let prepacked: ReturnType<typeof packSpectrumAndRadial> | null = null;
      if (wantDiagnostics) {
        prepacked = packSpectrumAndRadial(
          fftRe,
          fftIm,
          appliedMask,
          fftW,
          fftH,
          ws.notchScratch.radialBinMap,
          ws.notchScratch.radialCounts,
        );
      }

      if (appliedMask) {
        for (let i = 0; i < fftTotal; i++) {
          const m = appliedMask[i]!;
          fftRe[i] = fftRe[i]! * m;
          fftIm[i] = fftIm[i]! * m;
        }
        fftShift2d32InPlace(fftRe, fftW, fftH);
        fftShift2d32InPlace(fftIm, fftW, fftH);
        fft2d32(fftRe, fftIm, fftW, fftH, ws.fftScratch, true);
        cropFromPow2(fftRe, fftW, yOut, activeW, activeH);
      } else {
        yOut.set(yIn);
      }

      recombineYCbCrToRGBA(yOut, cb, cr, activeTotal, rgba);

      if (!wantDiagnostics) {
        return { activePeaks, diagnostics: null };
      }

      const top = activePeaks[0] ?? null;
      const topCoord = top ? normalizedPeakToFftCoord(top, activeW, activeH, fftW, fftH) : null;
      return {
        activePeaks,
        diagnostics: {
          fftW,
          fftH,
          peaks: activePeaks,
          dominantU: topCoord ? topCoord.u : null,
          dominantV: topCoord ? topCoord.v : null,
          peakZScore: top ? top.zScore : null,
          noiseVariance: null,
          impulsePercent: null,
          spectrumBytes: prepacked?.spectrumBytes ?? null,
          radialBefore: prepacked?.radialBefore ?? null,
          radialAfter: prepacked?.radialAfter ?? null,
        },
      };
    } else if (config.preset === 'low-light') {
      const res = restoreLowLightColor32(
        yIn,
        yOut,
        cb,
        cr,
        activeW,
        activeH,
        ws.wienerScratch,
        config.wienerGain,
        config.toneBoost,
      );
      noiseVariance = res.estimatedNoiseVar;
    } else if (config.preset === 'impulse') {
      const res = despeckleColor32(
        yIn,
        yOut,
        cb,
        cr,
        activeW,
        activeH,
        ws.wienerScratch.blurBuf,
      );
      impulsePercent = res.impulsePercent;
    }

    recombineYCbCrToRGBA(yOut, cb, cr, activeTotal, rgba);

    if (!wantDiagnostics) {
      return { activePeaks, diagnostics: null };
    }

    let spectrumBytes: Uint8Array | null = null;
    let radialBefore: Float32Array | null = null;
    let radialAfter: Float32Array | null = null;

    if (includeSpatialSpectrum && !spectrumReady) {
      padReflectToPow2(yIn, activeW, activeH, fftRe, fftW, fftH);
      fftIm.fill(0, 0, fftTotal);
      fft2d32(fftRe, fftIm, fftW, fftH, ws.fftScratch, false);
      fftShift2d32InPlace(fftRe, fftW, fftH);
      fftShift2d32InPlace(fftIm, fftW, fftH);
      const beforePack = packSpectrumAndRadial(
        fftRe,
        fftIm,
        null,
        fftW,
        fftH,
        ws.notchScratch.radialBinMap,
        ws.notchScratch.radialCounts,
      );

      padReflectToPow2(yOut, activeW, activeH, fftRe, fftW, fftH);
      fftIm.fill(0, 0, fftTotal);
      fft2d32(fftRe, fftIm, fftW, fftH, ws.fftScratch, false);
      fftShift2d32InPlace(fftRe, fftW, fftH);
      fftShift2d32InPlace(fftIm, fftW, fftH);
      const afterPack = packSpectrumAndRadial(
        fftRe,
        fftIm,
        null,
        fftW,
        fftH,
        ws.notchScratch.radialBinMap,
        ws.notchScratch.radialCounts,
      );

      spectrumBytes = afterPack.spectrumBytes;
      radialBefore = beforePack.radialBefore;
      radialAfter = afterPack.radialBefore;
    }

    return {
      activePeaks,
      diagnostics: {
        fftW,
        fftH,
        peaks: activePeaks,
        dominantU: null,
        dominantV: null,
        peakZScore: null,
        noiseVariance,
        impulsePercent,
        spectrumBytes,
        radialBefore,
        radialAfter,
      },
    };
  }

  handleRequest(req: LiveWorkerRequest): LiveWorkerResponse | null {
    try {
      if (req.type === 'resetTracker') {
        this.resetTracker();
        return null;
      }
      if (req.type === 'release') {
        this.release();
        return null;
      }

      if (req.type === 'processFrame') {
        if (req.activeW < 8 || req.activeH < 8 || req.activeW > 512 || req.activeH > 512) {
          return { type: 'error', message: 'Invalid live frame dimensions.' };
        }
        const t0 = performance.now();
        const ws = this.ensureWorkspace(req.activeW, req.activeH, 256);
        const rgba = new Uint8ClampedArray(req.rgbaBuffer);
        const { activePeaks, diagnostics } = this.runPipeline(
          ws,
          rgba,
          req.config,
          req.wantDiagnostics,
          req.includeSpatialSpectrum,
          false,
        );
        return {
          type: 'frameResult',
          frameId: req.frameId,
          activeW: req.activeW,
          activeH: req.activeH,
          rgbaBuffer: req.rgbaBuffer,
          workerMs: performance.now() - t0,
          activePeaks,
          diagnostics,
        };
      }

      if (req.type === 'processCapture') {
        if (req.width < 8 || req.height < 8 || req.width > MAX_CAPTURE_POW2 || req.height > MAX_CAPTURE_POW2) {
          return { type: 'error', message: 'Capture dimensions exceed safe processing limit (1024px).' };
        }
        const t0 = performance.now();
        // Separate ephemeral workspace for high-res still capture so live scratch stays compact.
        const fftW = Math.min(MAX_CAPTURE_POW2, nextPowerOfTwo(req.width));
        const fftH = Math.min(MAX_CAPTURE_POW2, nextPowerOfTwo(req.height));
        const activeTotal = req.width * req.height;
        const fftTotal = fftW * fftH;
        const capWs: FrameWorkspace = {
          activeW: req.width,
          activeH: req.height,
          fftW,
          fftH,
          yIn: new Float32Array(activeTotal),
          yOut: new Float32Array(activeTotal),
          cb: new Float32Array(activeTotal),
          cr: new Float32Array(activeTotal),
          fftRe: new Float32Array(fftTotal),
          fftIm: new Float32Array(fftTotal),
          mask: new Float32Array(fftTotal),
          fftScratch: createFft32Scratch(fftW, fftH),
          notchScratch: createNotchLiveScratch(req.width, req.height, fftW, fftH),
          wienerScratch: createWienerScratch(req.width, req.height),
        };
        const rgba = new Uint8ClampedArray(req.rgbaBuffer);
        const { activePeaks, diagnostics } = this.runPipeline(
          capWs,
          rgba,
          req.config,
          true,
          Boolean(req.includeSpatialSpectrum),
          true,
        );
        return {
          type: 'captureResult',
          captureId: req.captureId,
          width: req.width,
          height: req.height,
          rgbaBuffer: req.rgbaBuffer,
          workerMs: performance.now() - t0,
          activePeaks,
          diagnostics: diagnostics!,
        };
      }

      return { type: 'error', message: 'Unknown live worker request.' };
    } catch (err) {
      return {
        type: 'error',
        message: err instanceof Error ? err.message : 'Live DSP processing failed.',
      };
    }
  }
}
