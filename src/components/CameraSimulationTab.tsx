import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { arrayToPngBytes, csvToBytes, downloadZip, type ZipEntry } from '../dsp/zip';
import type { Point2D, QualityMetrics } from '../dsp/types';
import {
  DEFAULT_MAX_DIMENSION,
  loadImageFromFile,
  rasterizeCanvasSource,
  type LoadedImageResult,
} from '../utils/imageLoader';
import { dspClient, SupersededRequestError } from '../workers/dspClient';
import { CanvasFigure } from './CanvasFigure';
import { ComparisonViewer } from './ComparisonViewer';
import { MetricsTable } from './MetricsTable';
import { SpectrumCanvas } from './SpectrumCanvas';

interface CameraResult {
  status: 'simulated' | 'filtered' | 'no_peak';
  message: string;
  working: Float64Array;
  restored: Float64Array;
  blurred: Float64Array | null;
  spectrum: Float64Array;
  filteredSpectrum: Float64Array;
  mask: Float64Array;
  centers: Point2D[];
  metrics: {
    noCorrection: QualityMetrics;
    gaussianBlur: QualityMetrics;
    notchFilter: QualityMetrics;
  } | null;
}

type CameraLifecycleState = 'idle' | 'requesting' | 'ready' | 'denied' | 'unavailable';

interface CameraSimulationTabProps {
  isActive?: boolean;
  onOpenCleaner?: () => void;
}

export function CameraSimulationTab({ isActive = true, onOpenCleaner }: CameraSimulationTabProps) {
  const [mode, setMode] = useState<'real' | 'simulation'>('simulation');
  const [simU, setSimU] = useState(24);
  const [simV, setSimV] = useState(30);
  const [simAmplitude, setSimAmplitude] = useState(0.06);
  const [notchSigma, setNotchSigma] = useState(1.2);
  const [blurSigma, setBlurSigma] = useState(1.2);
  const [captured, setCaptured] = useState<LoadedImageResult | null>(null);
  const [result, setResult] = useState<CameraResult | null>(null);

  const [cameraState, setCameraState] = useState<CameraLifecycleState>('idle');
  const [processing, setProcessing] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isActiveRef = useRef(isActive);
  const permissionSeqRef = useRef(0);
  const seqRef = useRef(0);
  const simUId = useId();
  const simVId = useId();
  const simAmpId = useId();
  const sigmaId = useId();
  const blurSigmaId = useId();
  const fallbackUploadId = useId();

  isActiveRef.current = isActive;

  const stopStream = useCallback(() => {
    permissionSeqRef.current++;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraState((prev) => (prev === 'ready' || prev === 'requesting' ? 'idle' : prev));
  }, []);

  // Stop media tracks when tab becomes hidden or document visibility changes.
  // Preserves captured frame and restoration results in session state.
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

  const startCamera = async () => {
    setCameraError(null);
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setCameraState('unavailable');
      setCameraError(
        'Akses kamera web memerlukan koneksi aman (HTTPS atau localhost). Gunakan unggah foto referensi di sebelah kiri.',
      );
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('unavailable');
      setCameraError(
        'Browser ini tidak mendukung akses kamera web. Gunakan unggah foto perangkat di sebelah kiri.',
      );
      return;
    }

    const reqSeq = ++permissionSeqRef.current;
    setCameraState('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1024 }, height: { ideal: 768 } },
        audio: false,
      });

      // Handle late-resolving permission promise after tab switched away or cancelled.
      if (!isActiveRef.current || reqSeq !== permissionSeqRef.current || document.hidden) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraState('ready');
    } catch (err) {
      if (reqSeq !== permissionSeqRef.current) return;
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraState('unavailable');
        setCameraError(
          'Perangkat kamera tidak ditemukan. Anda tetap dapat mengunggah foto dari perangkat di sebelah kiri.',
        );
      } else {
        setCameraState('denied');
        setCameraError(
          'Izin kamera ditolak atau sedang digunakan aplikasi lain. Anda tetap dapat mengunggah foto dari perangkat.',
        );
      }
    }
  };

  const captureFrame = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth < 16 || video.videoHeight < 16) {
      setCameraError('Aliran video kamera belum siap untuk diambil.');
      return;
    }
    try {
      const frame = rasterizeCanvasSource(
        video,
        video.videoWidth,
        video.videoHeight,
        'kamera_web.png',
        DEFAULT_MAX_DIMENSION,
      );
      setCaptured(frame);
      setCameraError(null);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Gagal menangkap frame dari kamera.');
    }
  };

  const handleFallbackUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setCameraError(null);
    try {
      const loaded = await loadImageFromFile(file, DEFAULT_MAX_DIMENSION);
      setCaptured(loaded);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Gagal membaca foto.');
    }
  };

  useEffect(() => {
    const seq = ++seqRef.current;
    if (!captured) {
      setResult(null);
      setProcessing(false);
      return () => {
        seqRef.current++;
      };
    }

    setProcessing(true);
    setCameraError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await dspClient.processCameraFrame({
          width: captured.width,
          height: captured.height,
          clean: captured.data,
          mode,
          notchSigma,
          u: mode === 'simulation' ? simU : undefined,
          v: mode === 'simulation' ? simV : undefined,
          amplitude: mode === 'simulation' ? simAmplitude : undefined,
          blurSigma: mode === 'simulation' ? blurSigma : undefined,
        });
        if (seq !== seqRef.current) return;
        setResult(res);
      } catch (err) {
        if (seq !== seqRef.current || err instanceof SupersededRequestError) return;
        setCameraError(err instanceof Error ? err.message : 'Gagal memproses foto kamera.');
      } finally {
        if (seq === seqRef.current) setProcessing(false);
      }
    }, 90);

    return () => {
      seqRef.current++;
      window.clearTimeout(timer);
    };
  }, [captured, mode, notchSigma, simU, simV, simAmplitude, blurSigma]);

  const handleDownloadCameraZip = async () => {
    if (!captured || !result) return;
    const entries: ZipEntry[] = [
      {
        name: '01_foto_asli.png',
        data: await arrayToPngBytes(captured.data, captured.width, captured.height, 'gray'),
      },
      {
        name: '02_citra_uji.png',
        data: await arrayToPngBytes(result.working, captured.width, captured.height, 'gray'),
      },
      {
        name: '03_spektrum_fft.png',
        data: await arrayToPngBytes(result.spectrum, captured.width, captured.height, 'inferno', true),
      },
      {
        name: '04_notch_mask.png',
        data: await arrayToPngBytes(result.mask, captured.width, captured.height, 'gray'),
      },
      {
        name: '05_hasil_notch.png',
        data: await arrayToPngBytes(result.restored, captured.width, captured.height, 'gray'),
      },
    ];
    if (result.blurred) {
      entries.push({
        name: '06_gaussian_blur.png',
        data: await arrayToPngBytes(result.blurred, captured.width, captured.height, 'gray'),
      });
    }
    if (result.metrics) {
      entries.push({
        name: 'metrik_kamera.csv',
        data: csvToBytes(
          ['Metode', 'PSNR_dB', 'SSIM'],
          [
            ['Tanpa perbaikan', result.metrics.noCorrection.psnrDb, result.metrics.noCorrection.ssim],
            ['Gaussian blur', result.metrics.gaussianBlur.psnrDb, result.metrics.gaussianBlur.ssim],
            ['Notch filter', result.metrics.notchFilter.psnrDb, result.metrics.notchFilter.ssim],
          ],
        ),
      });
    }
    downloadZip(entries, 'hasil_kamera_fft2d.zip');
  };

  const streamActive = cameraState === 'ready';

  return (
    <section
      id="panel-simulation"
      role="tabpanel"
      aria-labelledby="tab-simulation"
      className="section-stack"
    >
      <div className="workspace-hero">
        <div>
          <h2 className="page-heading">Simulasi kamera terkontrol: injeksi sinusoid &amp; evaluasi referensi</h2>
          <p className="page-lead">
            Ambil atau unggah foto bersih sebagai referensi, injeksikan gangguan sinusoid terkontrol, lalu ukur efektivitas Notch Filter dibanding Gaussian Blur menggunakan PSNR dan SSIM.
          </p>
        </div>
        <div className="telemetry-pill" aria-live="polite">
          {captured
            ? `${captured.width} × ${captured.height} px · ${mode === 'simulation' ? 'Simulasi' : 'Foto asli'}`
            : cameraState === 'requesting'
              ? 'Meminta izin kamera...'
              : streamActive
                ? 'Kamera aktif'
                : 'Kamera siaga'}
        </div>
      </div>

      {onOpenCleaner ? (
        <div className="status-banner status-banner-info handoff-banner" role="note">
          <span>
            Ingin membersihkan foto atau kamera real-time berwarna secara langsung tanpa simulasi?
          </span>
          <button type="button" className="btn btn-compact" onClick={onOpenCleaner}>
            Buka Photo Cleaner
          </button>
        </div>
      ) : null}

      <div className="workbench-split">
        <div className="panel section-stack stack-md">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div>
              <h3 className="panel-title">Parameter simulasi &amp; kamera</h3>
              <p className="panel-subtitle">
                Pilih mode simulasi terkontrol atau analisis foto asli (Float64) sebelum atau sesudah mengambil foto.
              </p>
            </div>
            {processing ? (
              <span className="busy-pill" role="status" aria-live="polite">
                Memproses frame...
              </span>
            ) : null}
          </div>

          <div className="btn-segmented" role="group" aria-label="Mode pemrosesan kamera">
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={mode === 'simulation'}
              onClick={() => setMode('simulation')}
            >
              Simulasi gangguan periodik
            </button>
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={mode === 'real'}
              onClick={() => setMode('real')}
            >
              Analisis foto asli (Float64)
            </button>
          </div>

          {mode === 'simulation' ? (
            <div className="control-grid-2">
              <div className="field">
                <label htmlFor={simUId} className="field-label">
                  <span>Frekuensi horizontal (u)</span>
                  <span className="mono-value">{simU}</span>
                </label>
                <input
                  id={simUId}
                  type="range"
                  min={0}
                  max={64}
                  step={1}
                  value={simU}
                  onChange={(e) => setSimU(Number(e.target.value))}
                  className="range-input"
                />
              </div>

              <div className="field">
                <label htmlFor={simVId} className="field-label">
                  <span>Frekuensi vertikal (v)</span>
                  <span className="mono-value">{simV}</span>
                </label>
                <input
                  id={simVId}
                  type="range"
                  min={0}
                  max={64}
                  step={1}
                  value={simV}
                  onChange={(e) => setSimV(Number(e.target.value))}
                  className="range-input"
                />
              </div>

              <div className="field">
                <label htmlFor={simAmpId} className="field-label">
                  <span>Amplitudo sinusoid</span>
                  <span className="mono-value">{simAmplitude.toFixed(2)}</span>
                </label>
                <input
                  id={simAmpId}
                  type="range"
                  min={0.02}
                  max={0.25}
                  step={0.01}
                  value={simAmplitude}
                  onChange={(e) => setSimAmplitude(Number(e.target.value))}
                  className="range-input"
                />
              </div>

              <div className="field">
                <label htmlFor={blurSigmaId} className="field-label">
                  <span>Sigma Gaussian Blur</span>
                  <span className="mono-value">{blurSigma.toFixed(1)}</span>
                </label>
                <input
                  id={blurSigmaId}
                  type="range"
                  min={0.2}
                  max={4.0}
                  step={0.1}
                  value={blurSigma}
                  onChange={(e) => setBlurSigma(Number(e.target.value))}
                  className="range-input"
                />
              </div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={sigmaId} className="field-label">
              <span>Lebar notch kamera (sigma)</span>
              <span className="mono-value">{notchSigma.toFixed(1)}</span>
            </label>
            <input
              id={sigmaId}
              type="range"
              min={0.3}
              max={5.0}
              step={0.1}
              value={notchSigma}
              onChange={(e) => setNotchSigma(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="file-dropzone">
            <label htmlFor={fallbackUploadId} className="file-dropzone-label">
              Atau unggah foto perangkat (PNG, JPG, WebP, PGM)
            </label>
            <input
              id={fallbackUploadId}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.pgm,image/png,image/jpeg,image/webp"
              className="file-input"
              onChange={handleFallbackUpload}
            />
            <span className="file-dropzone-hint">
              {captured
                ? `Frame aktif: ${captured.name} (${captured.width} × ${captured.height} px)`
                : 'Belum ada foto ditangkap.'}
            </span>
          </div>
        </div>

        <div className="panel section-stack stack-md">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <h3 className="panel-title">Pratinjau kamera web</h3>
            <div className="btn-segmented">
              {!streamActive ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={cameraState === 'requesting'}
                  onClick={startCamera}
                >
                  {cameraState === 'requesting' ? 'Meminta izin...' : 'Aktifkan kamera'}
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-primary" onClick={captureFrame}>
                    {captured ? 'Ambil ulang' : 'Ambil foto'}
                  </button>
                  <button type="button" className="btn" onClick={stopStream}>
                    Matikan kamera
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="canvas-frame" style={{ aspectRatio: '4 / 3' }}>
            <video
              ref={videoRef}
              playsInline
              muted
              className="display-canvas"
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              aria-label="Pratinjau kamera web"
            />
            {!streamActive ? (
              <div className="camera-idle-overlay">
                <p className="camera-idle-title">
                  {cameraState === 'requesting'
                    ? 'Menunggu izin akses kamera...'
                    : cameraState === 'denied'
                      ? 'Izin kamera tidak diberikan'
                      : cameraState === 'unavailable'
                        ? 'Kamera tidak tersedia'
                        : 'Kamera belum diaktifkan'}
                </p>
                <p className="camera-idle-desc">
                  {cameraState === 'requesting'
                    ? 'Setujui permintaan izin kamera pada browser Anda.'
                    : 'Tekan Aktifkan kamera untuk mengambil still frame, atau unggah foto perangkat di sebelah kiri.'}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {cameraError ? (
        <div className="status-banner status-banner-error" role="alert">
          <span className="status-prefix">GALAT</span>
          <span>{cameraError}</span>
        </div>
      ) : null}

      {processing && !result ? (
        <div className="panel loading-panel" role="status" aria-live="polite">
          <span className="busy-pill">Menghitung spektrum FFT 2D dan notch filter pada frame...</span>
        </div>
      ) : null}

      {captured && result ? (
        <div className="panel section-stack stack-lg">
          <div className="status-banner status-banner-info" role="status">
            <span className="status-prefix">{result.status === 'no_peak' ? 'INFO' : 'OK'}</span>
            <span>{result.message}</span>
          </div>

          <div className="workbench-split">
            <ComparisonViewer
              leftLabel={mode === 'simulation' ? 'Foto + sinusoid' : 'Foto asli'}
              leftData={result.working}
              rightLabel="Hasil notch filter"
              rightData={result.restored}
              width={captured.width}
              height={captured.height}
            />
            <SpectrumCanvas
              spectrum={result.spectrum}
              filteredSpectrum={result.filteredSpectrum}
              width={captured.width}
              height={captured.height}
              centers={result.centers}
              sigma={notchSigma}
              interactive={false}
            />
          </div>

          <div className="image-grid-3">
            <CanvasFigure title="Citra uji" data={result.working} width={captured.width} height={captured.height} />
            <CanvasFigure title="Notch mask" data={result.mask} width={captured.width} height={captured.height} />
            <CanvasFigure title="Hasil notch filter" data={result.restored} width={captured.width} height={captured.height} />
          </div>

          {result.metrics ? <MetricsTable metrics={result.metrics} /> : null}

          <div className="export-bar">
            <button
              type="button"
              className="btn btn-primary"
              disabled={zipping || processing}
              onClick={async () => {
                setZipping(true);
                try {
                  await handleDownloadCameraZip();
                } finally {
                  setZipping(false);
                }
              }}
            >
              {zipping ? 'Membuat ZIP...' : 'Unduh semua hasil kamera (ZIP)'}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
