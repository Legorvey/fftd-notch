import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { normalizeGrayscaleFromRGBA } from '../dsp/notch';
import type { Point2D } from '../dsp/types';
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
import type { LoadedImageResult } from '../utils/imageLoader';
import { LiveCameraClient } from '../workers/liveCameraClient';
import { LiveSplitCanvas } from './LiveSplitCanvas';
import { SignalAnalyzerDrawer } from './SignalAnalyzerDrawer';

export interface LabHandoffData {
  image: LoadedImageResult;
  centers: Point2D[];
  notchSigma: number;
}

interface CameraTabProps {
  isActive?: boolean;
  onSendToLab?: (payload: LabHandoffData) => void;
}

type CameraLifecycleState = 'idle' | 'requesting' | 'ready' | 'denied' | 'unavailable';

interface CapturedFrameState {
  width: number;
  height: number;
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

const PRESET_OPTIONS: ReadonlyArray<{ id: LivePreset; label: string }> = [
  { id: 'low-light', label: 'Low Light' },
  { id: 'anti-moire', label: 'Remove Lines' },
  { id: 'impulse', label: 'Remove Dots' },
  { id: 'original', label: 'Original' },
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

function fitEvenDimensions(
  srcW: number,
  srcH: number,
  maxSide: number,
): { width: number; height: number } {
  const safeW = Math.max(16, srcW);
  const safeH = Math.max(16, srcH);
  const scale = Math.min(1, maxSide / Math.max(safeW, safeH));
  const w = Math.max(16, Math.round((safeW * scale) / 2) * 2);
  const h = Math.max(16, Math.round((safeH * scale) / 2) * 2);
  return { width: w, height: h };
}

function peaksToLabCenters(
  peaks: readonly NormalizedPeak[],
  width: number,
  height: number,
): Point2D[] {
  const dcX = Math.floor(width / 2);
  const dcY = Math.floor(height / 2);
  return peaks.map((p) => ({
    x: (((dcX + Math.round(p.cyclesX)) % width) + width) % width,
    y: (((dcY + Math.round(p.cyclesY)) % height) + height) % height,
  }));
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

async function decodeUploadToRgba(
  file: File,
  maxDim: number,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray; name: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = url;
    });
    const { width, height } = fitEvenDimensions(img.naturalWidth, img.naturalHeight, maxDim);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D unavailable.');
    ctx.drawImage(img, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    canvas.width = 0;
    canvas.height = 0;
    return {
      width,
      height,
      rgba: new Uint8ClampedArray(data),
      name: file.name || 'photo.png',
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PhotoCleanerWorkspace({ isActive = true, onSendToLab }: CameraTabProps) {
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
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const restoredCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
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
          setCameraError(message);
        },
      );
      clientRef.current = client;
    }
    return clientRef.current;
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stopStream = useCallback(() => {
    permissionSeqRef.current++;
    stopLoop();
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    clientRef.current?.dispose();
    clientRef.current = null;
    emaFpsRef.current = null;
    lastFrameDoneMsRef.current = 0;
    setLiveFps(null);
    setCameraState((prev) => (prev === 'ready' || prev === 'requesting' ? 'idle' : prev));
  }, [stopLoop]);

  useEffect(() => {
    if (!isActive) {
      stopStream();
    }
  }, [isActive, stopStream]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stopStream();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopStream();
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
    if (cameraState !== 'ready' || captured !== null || !isActive) {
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
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('unavailable');
        setCameraError('Camera access is not supported in this browser. Upload a photo instead.');
        return;
      }

      // Stop any active tracks before switching cameras.
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }

      const reqSeq = ++permissionSeqRef.current;
      setCameraState('requesting');
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: targetFacing, width: { ideal: 1024 }, height: { ideal: 768 } },
            audio: false,
          });
        } catch (err) {
          const errName = err instanceof Error ? err.name : '';
          if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw err;
          }
        }

        if (!isActiveRef.current || reqSeq !== permissionSeqRef.current || document.hidden) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCaptured(null);
        setCameraState('ready');
      } catch (err) {
        if (reqSeq !== permissionSeqRef.current) return;
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraState('unavailable');
          setCameraError('No camera device found. Upload a photo to process it locally.');
        } else {
          setCameraState('denied');
          setCameraError('Camera permission was denied or the device is busy. Upload a photo instead.');
        }
      }
    },
    [],
  );

  const handleStartCamera = () => {
    void startCameraWithFacing(facingMode);
  };

  const handleFlipCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraState === 'ready') {
      void startCameraWithFacing(next);
    }
  };

  const runStillProcess = useCallback(
    async (
      rawRgba: Uint8ClampedArray,
      width: number,
      height: number,
      sourceName: string,
      cfg: LiveFilterConfig,
    ) => {
      if (reprocessTimerRef.current !== null) {
        window.clearTimeout(reprocessTimerRef.current);
        reprocessTimerRef.current = null;
      }
      const seq = ++captureSeqRef.current;
      setCapturing(true);
      setCameraError(null);
      try {
        const client = ensureClient();
        const copy = new Uint8ClampedArray(rawRgba.length);
        copy.set(rawRgba);
        const res = await client.processCapture({
          width,
          height,
          rgbaBuffer: copy.buffer,
          config: cfg,
        });
        if (seq !== captureSeqRef.current) return;
        const restoredRgba = new Uint8ClampedArray(res.rgbaBuffer);
        latestPeaksRef.current = res.activePeaks;
        setDiagnostics(res.diagnostics);
        setLiveWorkerMs(res.workerMs);
        setLivePeakCount(res.activePeaks.length);
        setCaptured({
          width: res.width,
          height: res.height,
          rawRgba,
          restoredRgba,
          workerMs: res.workerMs,
          peaks: res.activePeaks,
          diagnostics: res.diagnostics,
          sourceName,
          processedPreset: cfg.preset,
        });
      } catch (err) {
        if (seq !== captureSeqRef.current) return;
        setCameraError(err instanceof Error ? err.message : 'Failed to process captured frame.');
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
      sourceName: captured.sourceName,
    };
  }, [captured]);

  useEffect(() => {
    const still = capturedRawRef.current;
    if (!still) return;
    if (reprocessTimerRef.current !== null) {
      window.clearTimeout(reprocessTimerRef.current);
    }
    reprocessTimerRef.current = window.setTimeout(() => {
      reprocessTimerRef.current = null;
      const latestStill = capturedRawRef.current;
      if (!latestStill) return;
      void runStillProcess(
        latestStill.rawRgba,
        latestStill.width,
        latestStill.height,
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
      );
    }, 90);
    return () => {
      if (reprocessTimerRef.current !== null) {
        window.clearTimeout(reprocessTimerRef.current);
        reprocessTimerRef.current = null;
      }
    };
  }, [preset, notchType, butterworthOrder, notchSigma, zThresh, wienerGain, toneBoost, lockedPeaks, runStillProcess]);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth < 16 || video.videoHeight < 16) {
      setCameraError('Video stream is not ready to capture.');
      return;
    }
    const { width, height } = fitEvenDimensions(video.videoWidth, video.videoHeight, MAX_CAPTURE_DIM);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      setCameraError('Canvas 2D unavailable.');
      return;
    }
    ctx.drawImage(video, 0, 0, width, height);
    const rawRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
    canvas.width = 0;
    canvas.height = 0;
    await runStillProcess(rawRgba, width, height, 'camera_capture.png', configRef.current);
  };

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCameraError(null);
    try {
      const decoded = await decodeUploadToRgba(file, MAX_CAPTURE_DIM);
      await runStillProcess(
        decoded.rgba,
        decoded.width,
        decoded.height,
        decoded.name,
        configRef.current,
      );
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Failed to load photo.');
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
        setCameraError(err.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleFreezeToLab = () => {
    if (!onSendToLab) return;
    if (captured) {
      const gray = normalizeGrayscaleFromRGBA(captured.rawRgba, captured.width, captured.height);
      const peaks = lockedPeaks ?? captured.peaks;
      const centers = peaksToLabCenters(peaks, captured.width, captured.height);
      stopStream();
      setAnalyzerOpen(false);
      onSendToLab({
        image: {
          ...gray,
          name: captured.sourceName,
          originalWidth: captured.width,
          originalHeight: captured.height,
          wasResized: false,
        },
        centers,
        notchSigma,
      });
      return;
    }

    const video = videoRef.current;
    if (!video || video.videoWidth < 16 || video.videoHeight < 16) return;
    const { width, height } = fitEvenDimensions(video.videoWidth, video.videoHeight, MAX_CAPTURE_DIM);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    canvas.width = 0;
    canvas.height = 0;

    const gray = normalizeGrayscaleFromRGBA(rgba, width, height);
    const peaks = lockedPeaks ?? latestPeaksRef.current;
    const centers = peaksToLabCenters(peaks, width, height);
    stopStream();
    setAnalyzerOpen(false);
    onSendToLab({
      image: {
        ...gray,
        name: 'frozen_camera.png',
        originalWidth: width,
        originalHeight: height,
        wasResized: false,
      },
      centers,
      notchSigma,
    });
  };

  const streamActive = cameraState === 'ready';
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
        ? `LIVE ${perfProfile.resolution}px${liveFps !== null ? ` · ${liveFps.toFixed(0)} fps` : ''}${moireSuffix}`
        : 'READY';

  const showNoMoireNotice =
    captured !== null &&
    captured.processedPreset === 'anti-moire' &&
    !capturing &&
    preset === 'anti-moire' &&
    !isLocked &&
    captured.peaks.length === 0;

  return (
    <section
      id="panel-camera"
      role="tabpanel"
      aria-labelledby="tab-camera"
      className="camera-workspace"
    >
      <h2 className="sr-only">Camera Photo Cleaner</h2>

      {/* Hidden native video decoder element (playsInline + muted required for iOS Safari) */}
      <video ref={videoRef} playsInline muted className="sr-only" aria-hidden="true" />

      <input
        ref={uploadInputRef}
        id={uploadInputId}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        onChange={handleUploadFile}
      />

      <div className={`camera-layout${analyzerOpen && isDesktop ? ' has-analyzer' : ''}`}>
        <div className="camera-primary-col">
          {/* Camera-first viewport */}
          <div className="camera-viewport-shell">
            {/* Minimal top HUD bar over viewfinder */}
            <div className="camera-top-overlay">
              <span className="camera-status-pill" role="status" aria-live="polite">
                {streamActive && !captured ? (
                  <span className="camera-live-dot" aria-hidden="true" />
                ) : null}
                <span>{statusText}</span>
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
                    onClick={stopStream}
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
                <p className="camera-empty-title">
                  {cameraState === 'requesting'
                    ? 'Waiting for camera...'
                    : cameraState === 'denied'
                      ? 'Camera access denied'
                      : cameraState === 'unavailable'
                        ? 'Camera not available'
                        : 'Camera'}
                </p>
                <p className="camera-empty-hint">
                  {cameraState === 'requesting'
                    ? 'Allow camera access in your browser.'
                    : 'Start the camera or upload a photo to clean it on this device.'}
                </p>
                <div className="camera-empty-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    Upload Photo
                  </button>
                </div>
              </div>
            )}
          </div>

          {cameraError ? (
            <div className="status-banner status-banner-error" role="alert">
              <span className="status-prefix">ERROR</span>
              <span>{cameraError}</span>
            </div>
          ) : null}

          {showNoMoireNotice ? (
            <div className="status-banner status-banner-info" role="status">
              <span className="status-prefix">NOTE</span>
              <span>
                No repeating lines found in this photo. Try Low Light for grain or dark photos, or open Analyzer to adjust sensitivity.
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
                  if (item.id !== 'anti-moire') setLockedPeaks(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Primary thumb-zone dock */}
          {captured ? (
            <div className="camera-action-dock is-still">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCaptured(null);
                  setDiagnostics(null);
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

              {streamActive ? (
                <button
                  type="button"
                  className="btn btn-primary camera-capture-btn"
                  disabled={capturing}
                  onClick={() => void handleCapture()}
                >
                  {capturing ? 'Capturing...' : 'Capture'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary camera-capture-btn"
                  disabled={cameraState === 'requesting'}
                  onClick={handleStartCamera}
                >
                  {cameraState === 'requesting' ? 'Starting...' : 'Start Camera'}
                </button>
              )}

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

          {/* Secondary utility row when reviewing a still */}
          {captured && onSendToLab ? (
            <div className="camera-still-footer">
              <span className="mono-value camera-still-meta">
                {captured.width}x{captured.height} px · {captured.workerMs.toFixed(1)} ms
              </span>
              <div className="camera-still-links">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => uploadInputRef.current?.click()}
                >
                  Another Photo
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={handleFreezeToLab}
                >
                  Open in Photo Lab
                </button>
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
