export type LivePreset = 'original' | 'anti-moire' | 'low-light' | 'impulse';
export type NotchFilterType = 'gaussian' | 'butterworth';
export type ButterworthOrder = 1 | 2 | 4;
export type LiveResolution = 128 | 256;
export type LiveMaxFps = 15 | 30;

export interface LivePerfProfile {
  resolution: LiveResolution;
  maxFps: LiveMaxFps;
}

/**
 * Resolution-invariant spectral peak measured in cycles across active image width/height.
 * Maps cleanly between Eco 128px, Balanced 256px, full-res Capture, and Restoration Lab.
 */
export interface NormalizedPeak {
  cyclesX: number;
  cyclesY: number;
  zScore: number;
}

export interface LiveFilterConfig {
  preset: LivePreset;
  notchType: NotchFilterType;
  butterworthOrder: ButterworthOrder;
  notchSigma: number;
  zThresh: number;
  wienerGain: number;
  toneBoost: number;
  lockedPeaks: NormalizedPeak[] | null;
}

export interface LiveDiagnostics {
  fftW: number;
  fftH: number;
  peaks: NormalizedPeak[];
  dominantU: number | null;
  dominantV: number | null;
  peakZScore: number | null;
  noiseVariance: number | null;
  impulsePercent: number | null;
  spectrumBytes: Uint8Array | null;
  radialBefore: Float32Array | null;
  radialAfter: Float32Array | null;
}

export type LiveWorkerRequest =
  | {
      type: 'processFrame';
      frameId: number;
      activeW: number;
      activeH: number;
      rgbaBuffer: ArrayBuffer;
      config: LiveFilterConfig;
      wantDiagnostics: boolean;
      includeSpatialSpectrum: boolean;
    }
  | {
      type: 'processCapture';
      captureId: number;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      config: LiveFilterConfig;
      includeSpatialSpectrum?: boolean;
    }
  | {
      type: 'resetTracker';
    }
  | {
      type: 'release';
    };

export type LiveWorkerResponse =
  | {
      type: 'frameResult';
      frameId: number;
      activeW: number;
      activeH: number;
      rgbaBuffer: ArrayBuffer;
      workerMs: number;
      activePeaks: NormalizedPeak[];
      diagnostics: LiveDiagnostics | null;
    }
  | {
      type: 'captureResult';
      captureId: number;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      workerMs: number;
      activePeaks: NormalizedPeak[];
      diagnostics: LiveDiagnostics;
    }
  | {
      type: 'error';
      message: string;
    };
