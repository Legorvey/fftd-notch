import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { arrayToPngBytes, csvToBytes, downloadZip, type ZipEntry } from '../dsp/zip';
import type { Point2D, QualityMetrics } from '../dsp/types';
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
  const [cameraError, setCameraError] = useState<CameraErrorInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const fallbackUploadRef = useRef<HTMLInputElement | null>(null);
  const isActiveRef = useRef(isActive);
  const permissionSeqRef = useRef(0);
  const uploadSeqRef = useRef(0);
  const seqRef = useRef(0);
  const simUId = useId();
  const simVId = useId();
  const simAmpId = useId();
  const sigmaId = useId();
  const blurSigmaId = useId();
  const fallbackUploadId = useId();

  isActiveRef.current = isActive;

  const stopStream = useCallback((options?: { cancelWork?: boolean; preserveFailed?: boolean }) => {
    permissionSeqRef.current++;
    if (options?.cancelWork) {
      uploadSeqRef.current++;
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
    setCameraState((prev) => {
      if (options?.preserveFailed && prev === 'failed') return 'failed';
      if (prev === 'active' || prev === 'starting' || prev === 'requesting' || prev === 'stopping') {
        return 'idle';
      }
      return prev;
    });
  }, []);

  // Stop media tracks when tab becomes hidden or document visibility changes.
  // Preserves captured frame and restoration results in session state.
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

  const startCamera = async () => {
    setCameraError(null);
    setActionError(null);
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
        facingMode: 'environment',
        idealWidth: 1024,
        idealHeight: 768,
      });
      acquiredStream = stream;

      // Handle late-resolving permission promise after tab switched away or cancelled.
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
        throw new Error('Elemen video tidak tersedia.');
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
        if (streamRef.current === stream) {
          stopMediaStream(stream);
          streamRef.current = null;
        }
        if (videoRef.current?.srcObject === stream) {
          videoRef.current.srcObject = null;
        }
        setCameraState('failed');
        setCameraError(
          classifyCameraError(
            {
              name: 'TrackEndedError',
              message: `Track kamera (${label}) berhenti tiba-tiba.`,
            },
            'id',
          ),
        );
      });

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
      setCameraError(classifyCameraError(err, 'id'));
    }
  };

  const captureFrame = () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth < 16 || video.videoHeight < 16) {
      setActionError('Aliran video kamera belum siap untuk diambil.');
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
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gagal menangkap frame dari kamera.');
    }
  };

  const handleFallbackUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !isActiveRef.current) return;
    const seq = ++uploadSeqRef.current;
    setCameraError(null);
    setActionError(null);
    try {
      const loaded = await loadImageFromFile(file, DEFAULT_MAX_DIMENSION);
      if (!isActiveRef.current || seq !== uploadSeqRef.current) return;
      setCaptured(loaded);
    } catch (err) {
      if (!isActiveRef.current || seq !== uploadSeqRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Gagal membaca foto.');
    }
  };

  useEffect(() => {
    const seq = ++seqRef.current;
    if (!captured || !isActive) {
      if (!captured) {
        setResult(null);
        setProcessing(false);
      }
      return () => {
        seqRef.current++;
      };
    }

    setProcessing(true);
    setActionError(null);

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
        if (!isActiveRef.current || seq !== seqRef.current) return;
        setResult(res);
      } catch (err) {
        if (!isActiveRef.current || seq !== seqRef.current || err instanceof SupersededRequestError) return;
        setActionError(err instanceof Error ? err.message : 'Gagal memproses foto kamera.');
      } finally {
        if (seq === seqRef.current) setProcessing(false);
      }
    }, 90);

    return () => {
      seqRef.current++;
      window.clearTimeout(timer);
    };
  }, [isActive, captured, mode, notchSigma, simU, simV, simAmplitude, blurSigma]);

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

  const streamActive = cameraState === 'active';
  const cameraBusy = cameraState === 'requesting' || cameraState === 'starting' || cameraState === 'stopping';
  const zeroSimulationFreq = mode === 'simulation' && simU === 0 && simV === 0;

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
            Simulasi ini dimulai dari <strong>foto bersih sebagai referensi</strong>, lalu menyuntikkan gangguan sinusoid terkontrol agar performa Notch Filter vs Gaussian Blur dapat diukur dengan PSNR &amp; SSIM secara valid.
          </p>
        </div>
        <div className="telemetry-pill" aria-live="polite">
          {captured
            ? `${captured.width} × ${captured.height} px · ${mode === 'simulation' ? 'Simulasi' : 'Foto asli'}`
            : cameraState === 'requesting'
              ? 'Meminta izin kamera...'
              : cameraState === 'starting'
                ? 'Menyiapkan video...'
                : cameraState === 'stopping'
                  ? 'Menghentikan kamera...'
                  : cameraState === 'failed'
                    ? 'Kamera gagal'
                    : streamActive
                      ? 'Kamera aktif'
                      : 'Kamera siaga'}
        </div>
      </div>

      {onOpenCleaner ? (
        <div className="status-banner status-banner-info handoff-banner" role="note">
          <span>
            Ingin membersihkan foto yang sudah berderau atau kamera real-time berwarna secara langsung? Gunakan <strong>Photo Cleaner</strong> (tab ini khusus untuk eksperimen simulasi referensi bersih).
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
                {mode === 'simulation'
                  ? 'Mode Simulasi: menyuntikkan pola periodik terkontrol ke foto bersih untuk evaluasi PSNR/SSIM.'
                  : 'Mode Foto Asli: memindai foto yang sudah terganggu tanpa metrik referensi bersih (Float64).'}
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
            <div className="control-grid">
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
                <span className="field-hint">Jumlah siklus garis vertikal/miring per lebar gambar (0 = nonaktif).</span>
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
                <span className="field-hint">Jumlah siklus garis horizontal per tinggi gambar (0 = nonaktif).</span>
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
                <span className="field-hint">Kekuatan intensitas gangguan periodik yang disuntikkan.</span>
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
                <span className="field-hint">Kekuatan blur spasial sebagai pembanding baseline.</span>
              </div>
            </div>
          ) : null}

          {zeroSimulationFreq ? (
            <div className="status-banner status-banner-warning" role="status">
              <span className="status-prefix">INFO</span>
              <span>
                Nilai u=0 dan v=0 berarti tidak ada komponen sinusoid yang ditambahkan. Naikkan u atau v di atas 0 untuk menjalankan simulasi.
              </span>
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
            <span className="field-hint">Radius redaman di sekitar puncak frekuensi gangguan.</span>
          </div>

          <div className="file-dropzone">
            <label htmlFor={fallbackUploadId} className="file-dropzone-label">
              Unggah foto referensi (PNG, JPG, WebP, PGM)
            </label>
            <input
              ref={fallbackUploadRef}
              id={fallbackUploadId}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.pgm,image/png,image/jpeg,image/webp"
              className="file-input"
              onChange={handleFallbackUpload}
            />
            <span className="file-dropzone-hint">
              {captured
                ? `Frame aktif: ${captured.name} (${captured.width} × ${captured.height} px)`
                : 'Belum ada foto dipilih — unggah file atau ambil dari kamera di sebelah kanan.'}
            </span>
          </div>
        </div>

        <div className="panel section-stack stack-md">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <h3 className="panel-title">Pratinjau kamera web</h3>
            <div className="btn-segmented">
              {!streamActive ? (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={cameraBusy}
                    onClick={startCamera}
                  >
                    {cameraState === 'requesting'
                      ? 'Meminta izin...'
                      : cameraState === 'starting'
                        ? 'Menyiapkan...'
                        : cameraState === 'failed'
                          ? 'Coba lagi'
                          : 'Aktifkan kamera'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => fallbackUploadRef.current?.click()}
                  >
                    Unggah foto
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn btn-primary" onClick={captureFrame}>
                    {captured ? 'Ambil ulang' : 'Ambil foto'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => stopStream({ cancelWork: true })}
                  >
                    Matikan kamera
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="canvas-frame" style={{ aspectRatio: '4 / 3' }}>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="display-canvas"
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              aria-label="Pratinjau kamera web"
            />
            {!streamActive ? (
              <div className="camera-idle-overlay">
                {cameraState === 'failed' && cameraError ? (
                  <div className="camera-error-card" role="alert">
                    <p className="camera-idle-title">{cameraError.title}</p>
                    <p className="camera-idle-desc">{cameraError.message}</p>
                    <p className="camera-error-hint">{cameraError.hint}</p>
                    <div className="camera-empty-actions">
                      <button type="button" className="btn btn-primary" onClick={startCamera}>
                        Coba lagi
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => fallbackUploadRef.current?.click()}
                      >
                        Unggah foto referensi
                      </button>
                    </div>
                    <details className="camera-error-details">
                      <summary>Detail teknis</summary>
                      <div className="camera-error-tech">
                        <div>
                          <span>Nama galat:</span> <code>{cameraError.technical.name}</code>
                        </div>
                        <div>
                          <span>Pesan:</span> <code>{cameraError.technical.message}</code>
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
                    <p className="camera-idle-title">
                      {cameraState === 'requesting'
                        ? 'Menunggu izin akses kamera...'
                        : cameraState === 'starting'
                          ? 'Membuka aliran video kamera...'
                          : cameraState === 'stopping'
                            ? 'Menghentikan kamera...'
                            : 'Kamera belum diaktifkan'}
                    </p>
                    <p className="camera-idle-desc">
                      {cameraState === 'requesting'
                        ? 'Setujui permintaan izin kamera pada browser Anda.'
                        : cameraState === 'starting'
                          ? 'Menunggu frame video pertama dari perangkat kamera.'
                          : 'Aktifkan kamera untuk mengambil foto referensi, atau unggah foto perangkat untuk langsung memulai simulasi.'}
                    </p>
                    <div className="camera-empty-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={cameraBusy}
                        onClick={startCamera}
                      >
                        {cameraState === 'requesting'
                          ? 'Meminta izin...'
                          : cameraState === 'starting'
                            ? 'Menyiapkan...'
                            : 'Aktifkan kamera'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => fallbackUploadRef.current?.click()}
                      >
                        Unggah foto referensi
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {actionError ? (
        <div className="status-banner status-banner-error" role="alert">
          <span className="status-prefix">GALAT</span>
          <span>{actionError}</span>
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
