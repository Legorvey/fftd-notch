import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { normalizeGrayscaleFromRGBA } from '../dsp/notch';
import type {
  ButterworthOrder,
  LiveDiagnostics,
  LiveFilterConfig,
  LiveMaxFps,
  LivePerfProfile,
  LivePreset,
  LiveResolution,
  NormalizedPeak,
  NotchFilterType,
} from '../dsp/live/types';
import {
  computePaddedFftSize,
  mapLiveSigmaToLab,
  peaksToLabCenters,
  type LabHandoffData,
} from '../utils/handoff';
import {
  attachAndVerifyVideoStream,
  classifyCameraError,
  requestCameraStream,
  stopMediaStream,
  subscribeTrackEnded,
  type CameraErrorInfo,
  type CameraLifecycleState,
} from '../utils/camera';
import {
  captureRgbaFromVideo,
  fitEvenDimensions,
  loadRgbaImageFromFile,
} from '../utils/imageLoader';
import { LiveCameraClient } from '../workers/liveCameraClient';
import { LiveSplitCanvas } from './LiveSplitCanvas';
import { SignalAnalyzerDrawer } from './SignalAnalyzerDrawer';

interface PhotoCleanerWorkspaceProps {
  isActive?: boolean;
  onSendToLab?: (payload: LabHandoffData) => void;
  onOpenGuide?: () => void;
  onOpenExperiment?: () => void;
}

interface CapturedFrameState {
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  wasResized: boolean;
  sourceKind: 'captured-still' | 'uploaded-photo';
  rawRgba: Uint8ClampedArray;
  restoredRgba: Uint8ClampedArray;
  workerMs: number;
  peaks: NormalizedPeak[];
  diagnostics: LiveDiagnostics;
  sourceName: string;
  processedPreset: LivePreset;
}

const PROFILE_STORAGE_KEY = 'fftd-notch-live-profile';
const MAX_CAPTURE_DIM = 1024;
const DIAG_INTERVAL_MS = 140;
const HUD_INTERVAL_MS = 180;

const PRESET_OPTIONS: ReadonlyArray<{ id: LivePreset; label: string; desc: string }> = [
  {
    id: 'low-light',
    label: 'Low Light',
    desc: 'Reduces grainy shadow noise and lifts dark tones in color.',
  },
  {
    id: 'anti-moire',
    label: 'Anti-Moiré',
    desc: 'Removes repeating screen stripes or periodic grids. Produces little change when no repeating pattern is present.',
  },
  {
    id: 'impulse',
    label: 'Despeckle',
    desc: 'Suppresses isolated bright/dark hot pixels and salt-and-pepper dots.',
  },
  {
    id: 'original',
    label: 'Original',
    desc: 'Shows the unprocessed color image for direct comparison.',
  },
];

function readSavedProfile(): LivePerfProfile {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LivePerfProfile>;
      const resolution: LiveResolution = parsed.resolution === 128 ? 128 : 256;
      const maxFps: LiveMaxFps = parsed.maxFps === 15 ? 15 : 30;
      return { resolution, maxFps };
    }
  } catch {
    // Fallback to balanced defaults when storage is unavailable.
  }
  return { resolution: 256, maxFps: 30 };
}

async function rgbaToPngBlob(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable for PNG export.');
  const copy = new Uint8ClampedArray(rgba.length);
  copy.set(rgba);
  ctx.putImageData(new ImageData(copy, width, height), 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG.'));
    }, 'image/png');
  });
}

export function PhotoCleanerWorkspace({
  isActive = true,
  onSendToLab,
  onOpenGuide,
  onOpenExperiment,
}: PhotoCleanerWorkspaceProps) {
  const [cameraState, setCameraState] = useState<CameraLifecycleState>('idle');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [preset, setPreset] = useState<LivePreset>('low-light');
  const [notchType, setNotchType] = useState<NotchFilterType>('gaussian');
  const [butterworthOrder, setButterworthOrder] = useState<ButterworthOrder>(2);
  const [notchSigma, setNotchSigma] = useState(1.6);
  const [zThresh, setZThresh] = useState(5.5);
  const [wienerGain, setWienerGain] = useState(1.8);
  const [toneBoost, setToneBoost] = useState(0.75);
  const [lockedPeaks, setLockedPeaks] = useState<NormalizedPeak[] | null>(null);
  const [perfProfile, setPerfProfile] = useState<LivePerfProfile>(readSavedProfile);

  const [splitEnabled, setSplitEnabled] = useState(false);
  const [analyzerOpen, setAnalyzerOpen] = useState(false);
  const [includeSpatialSpectrum, setIncludeSpatialSpectrum] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : false,
  );

  const [viewSize, setViewSize] = useState({ width: 256, height: 192 });
  const [liveFps, setLiveFps] = useState<number | null>(null);
  const [liveWorkerMs, setLiveWorkerMs] = useState<number | null>(null);
  const [livePeakCount, setLivePeakCount] = useState(0);
  const [diagnostics, setDiagnostics] = useState<LiveDiagnostics | null>(null);
  const [captured, setCaptured] = useState<CapturedFrameState | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cameraError, setCameraError] = useState<CameraErrorInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const restoredCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const clientRef = useRef<LiveCameraClient | null>(null);
  const rafRef = useRef<number | null>(null);
  const isActiveRef = useRef(isActive);
  const permissionSeqRef = useRef(0);
  const captureSeqRef = useRef(0);
  const reprocessTimerRef = useRef<number | null>(null);

  const latestPeaksRef = useRef<NormalizedPeak[]>([]);
  const lastSubmitMsRef = useRef(0);
  const lastFrameDoneMsRef = useRef(0);
  const lastDiagMsRef = useRef(0);
  const lastHudMsRef = useRef(0);
  const emaFpsRef = useRef<number | null>(null);
  const uploadSeqRef = useRef(0);

  const configRef = useRef<LiveFilterConfig>({
    preset,
    notchType,
    butterworthOrder,
    notchSigma,
    zThresh,
    wienerGain,
    toneBoost,
    lockedPeaks,
  });
  configRef.current = {
    preset,
    notchType,
    butterworthOrder,
    notchSigma,
    zThresh,
    wienerGain,
    toneBoost,
    lockedPeaks,
  };

  const perfProfileRef = useRef(perfProfile);
  perfProfileRef.current = perfProfile;
  const splitEnabledRef = useRef(splitEnabled);
  splitEnabledRef.current = splitEnabled;
  const analyzerOpenRef = useRef(analyzerOpen);
  analyzerOpenRef.current = analyzerOpen;
  const includeSpatialSpectrumRef = useRef(includeSpatialSpectrum);
  includeSpatialSpectrumRef.current = includeSpatialSpectrum;
  const capturedRef = useRef(captured);
  capturedRef.current = captured;
  isActiveRef.current = isActive;

  const uploadInputId = useId();

  useEffect(() => {
    try {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(perfProfile));
    } catch {
      // Ignore storage failures in restricted browsing modes.
    }
  }, [perfProfile]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  const ensureClient = useCallback((): LiveCameraClient => {
    if (!clientRef.current) {
      const client = new LiveCameraClient();
      client.setHandlers(
        (res) => {
          if (!isActiveRef.current || capturedRef.current !== null) return;
          const now = performance.now();
          if (lastFrameDoneMsRef.current > 0) {
            const dt = now - lastFrameDoneMsRef.current;
            if (dt > 1 && dt < 2000) {
              const instFps = 1000 / dt;
              emaFpsRef.current =
                emaFpsRef.current === null ? instFps : emaFpsRef.current * 0.8 + instFps * 0.2;
            }
          }
          lastFrameDoneMsRef.current = now;
          latestPeaksRef.current = res.activePeaks;

          if (!capturedRef.current && restoredCanvasRef.current) {
            const canvas = restoredCanvasRef.current;
            if (canvas.width !== res.activeW) canvas.width = res.activeW;
            if (canvas.height !== res.activeH) canvas.height = res.activeH;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.putImageData(
                new ImageData(new Uint8ClampedArray(res.rgbaBuffer), res.activeW, res.activeH),
                0,
                0,
              );
            }
          }

          if (res.diagnostics) {
            setDiagnostics(res.diagnostics);
          }
          if (now - lastHudMsRef.current >= HUD_INTERVAL_MS) {
            lastHudMsRef.current = now;
            setLiveWorkerMs(res.workerMs);
            setLivePeakCount(res.activePeaks.length);
            if (emaFpsRef.current !== null) setLiveFps(emaFpsRef.current);
          }
        },
        (message) => {
          if (!isActiveRef.current) return;
          setActionError(message);
        },
      );
      clientRef.current = client;
    }
    return clientRef.current;
  }, []);

  const resetSpectralState = useCallback((clearLock = true) => {
    latestPeaksRef.current = [];
    setLivePeakCount(0);
    setDiagnostics(null);
    if (clearLock) setLockedPeaks(null);
    clientRef.current?.resetTracker();
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stopStream = useCallback(
    (options?: { cancelWork?: boolean; preserveFailed?: boolean }) => {
      permissionSeqRef.current++;
      if (options?.cancelWork) {
        uploadSeqRef.current++;
        captureSeqRef.current++;
        setCapturing(false);
      }
      stopLoop();
      if (reprocessTimerRef.current !== null) {
        window.clearTimeout(reprocessTimerRef.current);
        reprocessTimerRef.current = null;
      }
      trackEndedCleanupRef.current?.();
      trackEndedCleanupRef.current = null;

      const hadActiveStream =
        streamRef.current !== null || Boolean(videoRef.current?.srcObject);
      if (hadActiveStream) {
        setCameraState((prev) =>
          prev === 'active' || prev === 'starting' || prev === 'requesting' ? 'stopping' : prev,
        );
      }
      if (streamRef.current) {
        stopMediaStream(streamRef.current);
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (workCanvasRef.current) {
        workCanvasRef.current.width = 0;
        workCanvasRef.current.height = 0;
        workCanvasRef.current = null;
      }
      clientRef.current?.dispose();
      clientRef.current = null;
      emaFpsRef.current = null;
      lastFrameDoneMsRef.current = 0;
      setLiveFps(null);
      setCameraState((prev) => {
        if (options?.preserveFailed && prev === 'failed') return 'failed';
        if (prev === 'active' || prev === 'starting' || prev === 'requesting' || prev === 'stopping') {
          return 'idle';
        }
        return prev;
      });
    },
    [stopLoop],
  );

  useEffect(() => {
    if (!isActive) {
      stopStream({ cancelWork: true, preserveFailed: true });
    }
  }, [isActive, stopStream]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stopStream({ cancelWork: true, preserveFailed: true });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopStream({ cancelWork: true });
    };
  }, [stopStream]);

  const displayWidth = captured ? captured.width : viewSize.width;
  const displayHeight = captured ? captured.height : viewSize.height;

  // Paint captured frame AFTER React commits the canvas dimensions (avoids dimension-change wipe).
  useEffect(() => {
    if (!captured) return;
    const rawCanvas = rawCanvasRef.current;
    if (rawCanvas) {
      if (rawCanvas.width !== captured.width) rawCanvas.width = captured.width;
      if (rawCanvas.height !== captured.height) rawCanvas.height = captured.height;
      const rCtx = rawCanvas.getContext('2d');
      if (rCtx) {
        const copy = new Uint8ClampedArray(captured.rawRgba.length);
        copy.set(captured.rawRgba);
        rCtx.putImageData(new ImageData(copy, captured.width, captured.height), 0, 0);
      }
    }
    const outCanvas = restoredCanvasRef.current;
    if (outCanvas) {
      if (outCanvas.width !== captured.width) outCanvas.width = captured.width;
      if (outCanvas.height !== captured.height) outCanvas.height = captured.height;
      const oCtx = outCanvas.getContext('2d');
      if (oCtx) {
        const copy = new Uint8ClampedArray(captured.restoredRgba.length);
        copy.set(captured.restoredRgba);
        oCtx.putImageData(new ImageData(copy, captured.width, captured.height), 0, 0);
      }
    }
  }, [captured, displayWidth, displayHeight]);

  // Live requestAnimationFrame loop with worker drop-frame guard.
  useEffect(() => {
    if (cameraState !== 'active' || captured !== null || !isActive) {
      stopLoop();
      return;
    }

    const client = ensureClient();
    const tick = (now: number) => {
      rafRef.current = window.requestAnimationFrame(tick);
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth < 16 || video.videoHeight < 16) {
        return;
      }

      const minInterval = 1000 / perfProfileRef.current.maxFps;
      if (now - lastSubmitMsRef.current < minInterval || client.isBusy()) {
        return;
      }

      const { width: activeW, height: activeH } = fitEvenDimensions(
        video.videoWidth,
        video.videoHeight,
        perfProfileRef.current.resolution,
      );

      setViewSize((prev) =>
        prev.width === activeW && prev.height === activeH ? prev : { width: activeW, height: activeH },
      );

      if (!workCanvasRef.current) {
        workCanvasRef.current = document.createElement('canvas');
      }
      const work = workCanvasRef.current;
      if (work.width !== activeW) work.width = activeW;
      if (work.height !== activeH) work.height = activeH;
      const wCtx = work.getContext('2d', { willReadFrequently: true });
      if (!wCtx) return;

      wCtx.drawImage(video, 0, 0, activeW, activeH);
      const imageData = wCtx.getImageData(0, 0, activeW, activeH);

      if (splitEnabledRef.current && rawCanvasRef.current) {
        const rc = rawCanvasRef.current;
        if (rc.width !== activeW) rc.width = activeW;
        if (rc.height !== activeH) rc.height = activeH;
        rc.getContext('2d')?.putImageData(imageData, 0, 0);
      }

      const wantDiag =
        analyzerOpenRef.current && now - lastDiagMsRef.current >= DIAG_INTERVAL_MS;
      if (wantDiag) lastDiagMsRef.current = now;

      const sent = client.submitFrame({
        activeW,
        activeH,
        rgbaBuffer: imageData.data.buffer,
        config: configRef.current,
        wantDiagnostics: wantDiag,
        includeSpatialSpectrum: includeSpatialSpectrumRef.current,
      });
      if (sent) {
        lastSubmitMsRef.current = now;
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => stopLoop();
  }, [cameraState, captured, isActive, ensureClient, stopLoop]);

  const startCameraWithFacing = useCallback(
    async (targetFacing: 'environment' | 'user') => {
      setCameraError(null);
      setActionError(null);
      resetSpectralState(true);

      trackEndedCleanupRef.current?.();
      trackEndedCleanupRef.current = null;
      if (streamRef.current) {
        stopMediaStream(streamRef.current);
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }

      const reqSeq = ++permissionSeqRef.current;
      const isCancelled = () =>
        !isActiveRef.current || reqSeq !== permissionSeqRef.current || document.hidden;

      setCameraState('requesting');
      let acquiredStream: MediaStream | null = null;
      try {
        const { stream } = await requestCameraStream({
          facingMode: targetFacing,
          idealWidth: 1024,
          idealHeight: 768,
        });
        acquiredStream = stream;

        if (isCancelled()) {
          stopMediaStream(stream);
          return;
        }

        setCameraState('starting');
        streamRef.current = stream;

        const video = videoRef.current;
        if (!video) {
          stopMediaStream(stream);
          if (streamRef.current === stream) streamRef.current = null;
          throw new Error('Video element is unavailable.');
        }

        await attachAndVerifyVideoStream(video, stream, isCancelled);

        if (isCancelled()) {
          stopMediaStream(stream);
          if (streamRef.current === stream) streamRef.current = null;
          if (video.srcObject === stream) video.srcObject = null;
          return;
        }

        trackEndedCleanupRef.current = subscribeTrackEnded(stream, (label) => {
          if (reqSeq !== permissionSeqRef.current || !isActiveRef.current) return;
          stopLoop();
          if (streamRef.current === stream) {
            stopMediaStream(stream);
            streamRef.current = null;
          }
          if (videoRef.current?.srcObject === stream) {
            videoRef.current.srcObject = null;
          }
          setLiveFps(null);
          setCameraState('failed');
          setCameraError(
            classifyCameraError(
              {
                name: 'TrackEndedError',
                message: `Camera track (${label}) ended unexpectedly.`,
              },
              'en',
            ),
          );
        });

        setCaptured(null);
        setCameraState('active');
      } catch (err) {
        if (acquiredStream) {
          stopMediaStream(acquiredStream);
          if (streamRef.current === acquiredStream) streamRef.current = null;
          if (videoRef.current?.srcObject === acquiredStream) {
            videoRef.current.srcObject = null;
          }
        }
        if (reqSeq !== permissionSeqRef.current || !isActiveRef.current) return;
        setCameraState('failed');
        setCameraError(classifyCameraError(err, 'en'));
      }
    },
    [resetSpectralState, stopLoop],
  );

  const handleStartCamera = () => {
    void startCameraWithFacing(facingMode);
  };

  const handleFlipCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraState === 'active') {
      void startCameraWithFacing(next);
    }
  };

  const runStillProcess = useCallback(
    async (
      rawRgba: Uint8ClampedArray,
      width: number,
      height: number,
      originalWidth: number,
      originalHeight: number,
      wasResized: boolean,
      sourceKind: 'captured-still' | 'uploaded-photo',
      sourceName: string,
      cfg: LiveFilterConfig,
      includeSpatial: boolean,
    ) => {
      if (!isActiveRef.current) return;
      if (reprocessTimerRef.current !== null) {
        window.clearTimeout(reprocessTimerRef.current);
        reprocessTimerRef.current = null;
      }
      const seq = ++captureSeqRef.current;
      setCapturing(true);
      setActionError(null);
      try {
        const client = ensureClient();
        const copy = new Uint8ClampedArray(rawRgba.length);
        copy.set(rawRgba);
        const res = await client.processCapture({
          width,
          height,
          rgbaBuffer: copy.buffer,
          config: cfg,
          includeSpatialSpectrum: includeSpatial,
        });
        if (!isActiveRef.current || seq !== captureSeqRef.current) return;
        const restoredRgba = new Uint8ClampedArray(res.rgbaBuffer);
        latestPeaksRef.current = res.activePeaks;
        setDiagnostics(res.diagnostics);
        setLiveWorkerMs(res.workerMs);
        setLivePeakCount(res.activePeaks.length);
        setCaptured({
          width: res.width,
          height: res.height,
          originalWidth,
          originalHeight,
          wasResized,
          sourceKind,
          rawRgba,
          restoredRgba,
          workerMs: res.workerMs,
          peaks: res.activePeaks,
          diagnostics: res.diagnostics,
          sourceName,
          processedPreset: cfg.preset,
        });
      } catch (err) {
        if (!isActiveRef.current || seq !== captureSeqRef.current) return;
        setActionError(err instanceof Error ? err.message : 'Failed to process captured frame.');
      } finally {
        if (seq === captureSeqRef.current) setCapturing(false);
      }
    },
    [ensureClient],
  );

  // Re-run still restoration smoothly when the user adjusts presets/sliders on a captured/uploaded image.
  const capturedRawRef = useRef<{
    rawRgba: Uint8ClampedArray;
    width: number;
    height: number;
    originalWidth: number;
    originalHeight: number;
    wasResized: boolean;
    sourceKind: 'captured-still' | 'uploaded-photo';
    sourceName: string;
  } | null>(null);

  useEffect(() => {
    if (!captured) {
      capturedRawRef.current = null;
      return;
    }
    capturedRawRef.current = {
      rawRgba: captured.rawRgba,
      width: captured.width,
      height: captured.height,
      originalWidth: captured.originalWidth,
      originalHeight: captured.originalHeight,
      wasResized: captured.wasResized,
      sourceKind: captured.sourceKind,
      sourceName: captured.sourceName,
    };
  }, [captured]);

  useEffect(() => {
    const still = capturedRawRef.current;
    if (!still || !isActive) return;
    if (reprocessTimerRef.current !== null) {
      window.clearTimeout(reprocessTimerRef.current);
    }
    reprocessTimerRef.current = window.setTimeout(() => {
      reprocessTimerRef.current = null;
      if (!isActiveRef.current) return;
      const latestStill = capturedRawRef.current;
      if (!latestStill) return;
      void runStillProcess(
        latestStill.rawRgba,
        latestStill.width,
        latestStill.height,
        latestStill.originalWidth,
        latestStill.originalHeight,
        latestStill.wasResized,
        latestStill.sourceKind,
        latestStill.sourceName,
        {
          preset,
          notchType,
          butterworthOrder,
          notchSigma,
          zThresh,
          wienerGain,
          toneBoost,
          lockedPeaks,
        },
        includeSpatialSpectrum,
      );
    }, 90);
    return () => {
      if (reprocessTimerRef.current !== null) {
        window.clearTimeout(reprocessTimerRef.current);
        reprocessTimerRef.current = null;
      }
    };
  }, [
    isActive,
    preset,
    notchType,
    butterworthOrder,
    notchSigma,
    zThresh,
    wienerGain,
    toneBoost,
    lockedPeaks,
    includeSpatialSpectrum,
    runStillProcess,
  ]);

  const handleCapture = async () => {
    if (!isActiveRef.current) return;
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth < 16 || video.videoHeight < 16) {
      setActionError('Video stream is not ready to capture.');
      return;
    }
    try {
      const frame = captureRgbaFromVideo(video, MAX_CAPTURE_DIM, 'camera_capture.png', 'en');
      if (!isActiveRef.current) return;
      await runStillProcess(
        frame.rgba,
        frame.width,
        frame.height,
        frame.originalWidth,
        frame.originalHeight,
        frame.wasResized,
        'captured-still',
        frame.name,
        configRef.current,
        includeSpatialSpectrumRef.current,
      );
    } catch (err) {
      if (!isActiveRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Failed to capture frame.');
    }
  };

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isActiveRef.current) return;
    const seq = ++uploadSeqRef.current;
    setCameraError(null);
    setActionError(null);
    resetSpectralState(true);
    try {
      const decoded = await loadRgbaImageFromFile(file, MAX_CAPTURE_DIM, {
        evenDimensions: true,
        minDimension: 8,
        locale: 'en',
      });
      if (!isActiveRef.current || seq !== uploadSeqRef.current) return;
      await runStillProcess(
        decoded.rgba,
        decoded.width,
        decoded.height,
        decoded.originalWidth,
        decoded.originalHeight,
        decoded.wasResized,
        'uploaded-photo',
        decoded.name,
        configRef.current,
        includeSpatialSpectrumRef.current,
      );
    } catch (err) {
      if (!isActiveRef.current || seq !== uploadSeqRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Failed to load photo.');
    }
  };

  const handleToggleLock = () => {
    if (lockedPeaks !== null) {
      setLockedPeaks(null);
      clientRef.current?.resetTracker();
      return;
    }
    const snapshot =
      latestPeaksRef.current.length > 0
        ? latestPeaksRef.current
        : captured?.peaks ?? [];
    setLockedPeaks(snapshot.map((p) => ({ ...p })));
  };

  const handleSavePng = async (preferShare = false) => {
    if (!captured) return;
    setSaving(true);
    try {
      const blob = await rgbaToPngBlob(captured.restoredRgba, captured.width, captured.height);
      const filename = `fftd_${preset}_restored.png`;
      if (preferShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const file = new File([blob], filename, { type: 'image/png' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'Restored photo' });
          return;
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError') {
        setActionError(err.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleFreezeToLab = () => {
    if (!onSendToLab) return;
    const isPeriodicMode = preset === 'anti-moire';

    if (captured) {
      const gray = normalizeGrayscaleFromRGBA(captured.rawRgba, captured.width, captured.height);
      const peaks = isPeriodicMode
        ? lockedPeaks ?? (captured.processedPreset === 'anti-moire' ? captured.peaks : [])
        : [];
      const centers = isPeriodicMode ? peaksToLabCenters(peaks, captured.width, captured.height) : [];
      const expectedFft = computePaddedFftSize(captured.width, captured.height, 1024);
      const diagW = captured.diagnostics.fftW;
      const diagH = captured.diagnostics.fftH;
      const liveFftSize =
        diagW === expectedFft.width && diagH === expectedFft.height
          ? { width: diagW, height: diagH }
          : expectedFft;
      const suggestedNotchSigma = isPeriodicMode
        ? mapLiveSigmaToLab(
            notchSigma,
            captured.width,
            captured.height,
            liveFftSize.width,
            liveFftSize.height,
          )
        : null;
      stopStream({ cancelWork: true });
      setAnalyzerOpen(false);
      onSendToLab({
        image: {
          ...gray,
          name: captured.sourceName,
          originalWidth: captured.originalWidth,
          originalHeight: captured.originalHeight,
          wasResized: captured.wasResized,
        },
        centers,
        suggestedNotchSigma,
        provenance: {
          sourceWorkspace: 'cleaner',
          sourceKind: captured.sourceKind,
          sourcePreset: preset,
          notchType: isPeriodicMode ? notchType : undefined,
          butterworthOrder: isPeriodicMode && notchType === 'butterworth' ? butterworthOrder : undefined,
          liveNotchSigma: isPeriodicMode ? notchSigma : undefined,
          liveFftSize: isPeriodicMode ? liveFftSize : undefined,
          peaksLocked: isPeriodicMode ? lockedPeaks !== null : undefined,
          transferredPeakCount: centers.length,
        },
      });
      return;
    }

    const video = videoRef.current;
    if (!video || video.videoWidth < 16 || video.videoHeight < 16) return;
    const frame = captureRgbaFromVideo(video, MAX_CAPTURE_DIM, 'frozen_camera.png', 'en');
    const gray = normalizeGrayscaleFromRGBA(frame.rgba, frame.width, frame.height);
    const peaks = isPeriodicMode ? lockedPeaks ?? latestPeaksRef.current : [];
    const centers = isPeriodicMode ? peaksToLabCenters(peaks, frame.width, frame.height) : [];
    const liveActive = fitEvenDimensions(video.videoWidth, video.videoHeight, perfProfile.resolution);
    const liveFftSize = computePaddedFftSize(liveActive.width, liveActive.height, 256);
    const suggestedNotchSigma = isPeriodicMode
      ? mapLiveSigmaToLab(
          notchSigma,
          liveActive.width,
          liveActive.height,
          liveFftSize.width,
          liveFftSize.height,
        )
      : null;

    stopStream({ cancelWork: true });
    setAnalyzerOpen(false);
    onSendToLab({
      image: {
        ...gray,
        name: frame.name,
        originalWidth: frame.originalWidth,
        originalHeight: frame.originalHeight,
        wasResized: frame.wasResized,
      },
      centers,
      suggestedNotchSigma,
      provenance: {
        sourceWorkspace: 'cleaner',
        sourceKind: 'live-frame',
        sourcePreset: preset,
        notchType: isPeriodicMode ? notchType : undefined,
        butterworthOrder: isPeriodicMode && notchType === 'butterworth' ? butterworthOrder : undefined,
        liveNotchSigma: isPeriodicMode ? notchSigma : undefined,
        liveFftSize: isPeriodicMode ? liveFftSize : undefined,
        peaksLocked: isPeriodicMode ? lockedPeaks !== null : undefined,
        transferredPeakCount: centers.length,
      },
    });
  };

  const streamActive = cameraState === 'active';
  const cameraBusy = cameraState === 'requesting' || cameraState === 'starting' || cameraState === 'stopping';
  const showingVisual = streamActive || captured !== null;
  const canShareFiles =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const isLocked = lockedPeaks !== null;

  const activePeakCount = captured ? captured.peaks.length : livePeakCount;
  const stillMatchesPreset = !captured || captured.processedPreset === preset;
  const moireSuffix =
    preset === 'anti-moire' && showingVisual && !capturing && stillMatchesPreset
      ? isLocked
        ? ` · ${lockedPeaks.length} locked`
        : activePeakCount > 0
          ? ` · ${activePeakCount} pattern${activePeakCount === 1 ? '' : 's'}`
          : ' · 0 patterns'
      : '';

  const statusText = capturing
    ? 'WORKING...'
    : captured
      ? `PHOTO ${captured.width}x${captured.height}${moireSuffix}`
      : streamActive
        ? `LIVE ${perfProfile.resolution}px · ${liveFps !== null ? `${liveFps.toFixed(0)} fps` : `${perfProfile.maxFps} cap`}${moireSuffix}`
        : cameraState === 'requesting'
          ? 'REQUESTING...'
          : cameraState === 'starting'
            ? 'STARTING...'
            : cameraState === 'stopping'
              ? 'STOPPING...'
              : cameraState === 'failed'
                ? 'CAMERA FAILED'
                : 'READY';

  const activePresetMeta =
    PRESET_OPTIONS.find((item) => item.id === preset) ?? PRESET_OPTIONS[0]!;

  const showNoMoireNotice =
    captured !== null &&
    captured.processedPreset === 'anti-moire' &&
    !capturing &&
    preset === 'anti-moire' &&
    !isLocked &&
    captured.peaks.length === 0;

  return (
    <section
      id="panel-cleaner"
      aria-label="Photo Cleaner"
      className="camera-workspace"
    >
      <div className="cleaner-intro">
        <div>
          <h2 className="cleaner-title">Photo Cleaner</h2>
          <p className="cleaner-subtitle">
            Clean camera feeds or uploaded photos locally in your browser — choose a preset for low-light grain, moiré lines, or hot-pixel dots.
          </p>
        </div>
      </div>

      {/* Offscreen native video decoder element (autoPlay + playsInline + muted for cross-browser readiness) */}
      <video ref={videoRef} autoPlay playsInline muted className="camera-video-decoder" aria-hidden="true" />

      <input
        ref={uploadInputRef}
        id={uploadInputId}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.pgm,image/png,image/jpeg,image/webp"
        className="sr-only"
        onChange={handleUploadFile}
      />

      <div className={`camera-layout${analyzerOpen && isDesktop ? ' has-analyzer' : ''}`}>
        <div className="camera-primary-col">
          {/* Camera-first viewport with dedicated non-overlapping HUD bar */}
          <div className="camera-viewport-shell">
            <div className="camera-hud-bar">
              <span className="camera-status-pill" role="status" aria-live="polite">
                {streamActive && !captured ? (
                  <span className="camera-live-dot" aria-hidden="true" />
                ) : null}
                <span className="camera-status-text">{statusText}</span>
              </span>

              <div className="camera-top-actions">
                {showingVisual ? (
                  <button
                    type="button"
                    className={`camera-scrim-btn${splitEnabled ? ' is-active' : ''}`}
                    aria-pressed={splitEnabled}
                    onClick={() => setSplitEnabled((s) => !s)}
                  >
                    Split
                  </button>
                ) : null}
                {streamActive && !captured ? (
                  <button
                    type="button"
                    className="camera-scrim-btn"
                    onClick={handleFlipCamera}
                    aria-label="Switch front or rear camera"
                  >
                    Flip
                  </button>
                ) : null}
                {streamActive ? (
                  <button
                    type="button"
                    className="camera-scrim-btn"
                    onClick={() => stopStream({ cancelWork: true })}
                    aria-label="Stop Camera"
                  >
                    Stop Camera
                  </button>
                ) : null}
              </div>
            </div>

            {showingVisual ? (
              <LiveSplitCanvas
                rawCanvasRef={rawCanvasRef}
                restoredCanvasRef={restoredCanvasRef}
                splitEnabled={splitEnabled}
                width={displayWidth}
                height={displayHeight}
                ariaLabel={captured ? 'Cleaned photo preview' : 'Live camera preview'}
              />
            ) : (
              <div className="camera-empty-stage">
                {cameraState === 'failed' && cameraError ? (
                  <div className="camera-error-card" role="alert">
                    <p className="camera-empty-title">{cameraError.title}</p>
                    <p className="camera-empty-hint">{cameraError.message}</p>
                    <p className="camera-error-hint">{cameraError.hint}</p>
                    <div className="camera-empty-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={handleStartCamera}
                      >
                        Retry Camera
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => uploadInputRef.current?.click()}
                      >
                        Upload Photo
                      </button>
                    </div>
                    <details className="camera-error-details">
                      <summary>Technical details</summary>
                      <div className="camera-error-tech">
                        <div>
                          <span>Error:</span> <code>{cameraError.technical.name}</code>
                        </div>
                        <div>
                          <span>Message:</span> <code>{cameraError.technical.message}</code>
                        </div>
                        {cameraError.technical.constraint ? (
                          <div>
                            <span>Constraint:</span> <code>{cameraError.technical.constraint}</code>
                          </div>
                        ) : null}
                      </div>
                    </details>
                  </div>
                ) : (
                  <>
                    <p className="camera-empty-title">
                      {cameraState === 'requesting'
                        ? 'Requesting camera permission...'
                        : cameraState === 'starting'
                          ? 'Starting camera stream...'
                          : cameraState === 'stopping'
                            ? 'Stopping camera...'
                            : 'Start live camera or upload a photo'}
                    </p>
                    <p className="camera-empty-hint">
                      {cameraState === 'requesting'
                        ? 'Allow camera access in your browser prompt.'
                        : cameraState === 'starting'
                          ? 'Waiting for live video frames from your device.'
                          : 'Everything runs locally on your device. Choose a cleanup preset below before or after loading an image.'}
                    </p>
                    <div className="camera-empty-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={cameraBusy}
                        onClick={handleStartCamera}
                      >
                        {cameraState === 'requesting'
                          ? 'Requesting permission...'
                          : cameraState === 'starting'
                            ? 'Starting camera...'
                            : 'Start Camera'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => uploadInputRef.current?.click()}
                      >
                        Upload Photo
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {actionError ? (
            <div className="status-banner status-banner-error" role="alert">
              <span className="status-prefix">ERROR</span>
              <span>{actionError}</span>
            </div>
          ) : null}

          {showNoMoireNotice ? (
            <div className="status-banner status-banner-info" role="status">
              <span className="status-prefix">NOTE</span>
              <span>
                No repeating lines found in this photo, so Anti-Moiré made little change. Try Low Light for grain or dark photos, or open Analyzer to adjust sensitivity.
              </span>
            </div>
          ) : null}

          {/* Thumb-zone 1-tap restoration presets */}
          <div className="camera-preset-bar" role="group" aria-label="Photo clean modes">
            {PRESET_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="btn btn-compact btn-toggle camera-preset-btn"
                aria-pressed={preset === item.id}
                onClick={() => {
                  setPreset(item.id);
                  if (item.id !== 'anti-moire') {
                    resetSpectralState(true);
                  } else {
                    clientRef.current?.resetTracker();
                  }
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="camera-preset-desc">
            <strong>{activePresetMeta.label}:</strong> {activePresetMeta.desc}
          </p>

          {/* Primary thumb-zone dock */}
          {captured ? (
            <div className="camera-action-dock is-still">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  captureSeqRef.current++;
                  uploadSeqRef.current++;
                  setCaptured(null);
                  setCapturing(false);
                  resetSpectralState(true);
                }}
              >
                {streamActive ? 'Live' : 'Clear'}
              </button>

              <button
                type="button"
                className="btn btn-primary"
                disabled={saving || capturing}
                onClick={() => void handleSavePng(false)}
              >
                {saving ? 'Saving...' : 'Save PNG'}
              </button>

              {canShareFiles ? (
                <button
                  type="button"
                  className="btn"
                  disabled={saving || capturing}
                  onClick={() => void handleSavePng(true)}
                >
                  Share
                </button>
              ) : null}

              <button
                type="button"
                className="btn btn-toggle"
                aria-expanded={analyzerOpen}
                aria-pressed={analyzerOpen}
                onClick={() => setAnalyzerOpen((o) => !o)}
              >
                Analyzer
              </button>
            </div>
          ) : (
            <div className="camera-action-dock">
              <button
                type="button"
                className="btn btn-toggle"
                disabled={!streamActive || preset !== 'anti-moire'}
                aria-pressed={isLocked}
                onClick={handleToggleLock}
              >
                {isLocked ? 'Unlock' : 'Lock Pattern'}
              </button>

              <button
                type="button"
                className="btn btn-primary camera-capture-btn"
                disabled={!streamActive || capturing}
                onClick={() => void handleCapture()}
              >
                {capturing ? 'Capturing...' : 'Capture'}
              </button>

              <button
                type="button"
                className="btn btn-toggle"
                aria-expanded={analyzerOpen}
                aria-pressed={analyzerOpen}
                onClick={() => setAnalyzerOpen((o) => !o)}
              >
                Analyzer
              </button>
            </div>
          )}

          {/* Secondary utility row when reviewing a still or live stream */}
          {(captured || streamActive) && onSendToLab ? (
            <div className="camera-still-footer">
              <span className="mono-value camera-still-meta">
                {captured ? (
                  <>
                    {captured.width}x{captured.height} px
                    {captured.wasResized
                      ? ` (resized from ${captured.originalWidth}x${captured.originalHeight})`
                      : ''}
                    {' · '}
                    {captured.workerMs.toFixed(1)} ms
                  </>
                ) : (
                  `Live ${perfProfile.resolution}px · ready to capture or analyze`
                )}
              </span>
              <div className="camera-still-links">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {captured ? 'Another Photo' : 'Upload Photo'}
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={handleFreezeToLab}
                >
                  Analyze in Restoration Lab
                </button>
              </div>
            </div>
          ) : null}

          {onOpenGuide || onOpenExperiment ? (
            <div className="camera-still-footer">
              <span className="camera-still-meta">
                Local browser processing · Results depend on scene and noise characteristics
              </span>
              <div className="camera-still-links">
                {onOpenExperiment ? (
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={onOpenExperiment}
                  >
                    Synthetic Experiment
                  </button>
                ) : null}
                {onOpenGuide ? (
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={onOpenGuide}
                  >
                    Theory &amp; Guide
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* On-demand Signal Analyzer (hidden by default; bottom sheet on mobile, docked side panel on desktop) */}
        <SignalAnalyzerDrawer
          open={analyzerOpen}
          onClose={() => setAnalyzerOpen(false)}
          isDesktop={isDesktop}
          diagnostics={diagnostics}
          activeW={displayWidth}
          activeH={displayHeight}
          workerMs={liveWorkerMs}
          fps={captured ? null : liveFps}
          config={{
            preset,
            notchType,
            butterworthOrder,
            notchSigma,
            zThresh,
            wienerGain,
            toneBoost,
            lockedPeaks,
          }}
          perfProfile={perfProfile}
          includeSpatialSpectrum={includeSpatialSpectrum}
          canFreeze={Boolean(onSendToLab) && showingVisual}
          onChangeNotchType={setNotchType}
          onChangeButterworthOrder={setButterworthOrder}
          onChangeNotchSigma={setNotchSigma}
          onChangeZThresh={setZThresh}
          onChangeWienerGain={setWienerGain}
          onChangeToneBoost={setToneBoost}
          onToggleLock={handleToggleLock}
          onChangeResolution={(resolution) =>
            setPerfProfile((prev) => ({ ...prev, resolution }))
          }
          onChangeMaxFps={(maxFps) => setPerfProfile((prev) => ({ ...prev, maxFps }))}
          onToggleSpatialSpectrum={setIncludeSpatialSpectrum}
          onFreezeToLab={handleFreezeToLab}
        />
      </div>
    </section>
  );
}
