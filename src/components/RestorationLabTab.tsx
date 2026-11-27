import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { downloadArrayAsPng, downloadCsv } from '../dsp/colormap';
import { arrayToPngBytes, csvToBytes, downloadZip, type ZipEntry } from '../dsp/zip';
import { periodicDistance, symmetricCenter } from '../dsp/notch';
import type { PeakCandidate, Point2D, RestorationOutput } from '../dsp/types';
import { MOTION_SPRING } from '../motion/tokens';
import {
  DEFAULT_MAX_DIMENSION,
  loadImageFromFile,
  loadImageFromUrl,
  type LoadedImageResult,
} from '../utils/imageLoader';
import { dspClient, SupersededRequestError } from '../workers/dspClient';
import { CanvasFigure } from './CanvasFigure';
import { ComparisonViewer } from './ComparisonViewer';
import { LabIntroShowcase } from './LabIntroShowcase';
import { MetricsTable } from './MetricsTable';
import { SpectrumCanvas } from './SpectrumCanvas';

function sameOrSymmetric(
  a: Point2D,
  b: Point2D,
  width: number,
  height: number,
  tolerance = 0,
): boolean {
  const sym = symmetricCenter(width, height, b);
  const d1 = Math.hypot(
    periodicDistance(a.y, b.y, height),
    periodicDistance(a.x, b.x, width),
  );
  const d2 = Math.hypot(
    periodicDistance(a.y, sym.y, height),
    periodicDistance(a.x, sym.x, width),
  );
  return d1 <= tolerance || d2 <= tolerance;
}

export interface LabHandoffRequest {
  id: number;
  image: LoadedImageResult;
  centers: Point2D[];
  notchSigma: number;
}

interface RestorationLabTabProps {
  isActive?: boolean;
  quickSampleRequest?: { id: number; kind: 'camera_periodic' | 'boy_noisy' } | null;
  labHandoffRequest?: LabHandoffRequest | null;
  onOpenGuide?: () => void;
  onHasImageChange?: (hasImage: boolean) => void;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  reducedMotion?: boolean;
}

export function RestorationLabTab({
  isActive = true,
  quickSampleRequest = null,
  labHandoffRequest = null,
  onOpenGuide,
  onHasImageChange,
  scrollContainerRef,
  reducedMotion = false,
}: RestorationLabTabProps) {
  const [corrupted, setCorrupted] = useState<LoadedImageResult | null>(null);
  const [reference, setReference] = useState<LoadedImageResult | null>(null);
  const [limitResolution, setLimitResolution] = useState(true);

  const [spectrum, setSpectrum] = useState<Float64Array | null>(null);
  const [candidates, setCandidates] = useState<PeakCandidate[]>([]);
  const [centers, setCenters] = useState<Point2D[]>([]);

  const [manualYText, setManualYText] = useState('0');
  const [manualXText, setManualXText] = useState('0');
  const [autoMode, setAutoMode] = useState(false);
  const [zThresh, setZThresh] = useState(6.0);
  const [maxAutoPeaks, setMaxAutoPeaks] = useState(8);
  const [notchSigma, setNotchSigma] = useState(1.0);
  const [blurSigma, setBlurSigma] = useState(1.2);

  const [output, setOutput] = useState<RestorationOutput | null>(null);
  const [displayMode, setDisplayMode] = useState<'split' | 'grid'>('split');
  const [compareBaseline, setCompareBaseline] = useState<'noisy' | 'blurred'>('noisy');

  const [analyzing, setAnalyzing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<'corrupted' | 'reference' | null>(null);

  const sourceSeqRef = useRef(0);
  const analyzeSeqRef = useRef(0);
  const restoreSeqRef = useRef(0);
  const lastConsumedRequestIdRef = useRef<number | null>(null);
  const lastConsumedHandoffIdRef = useRef<number | null>(null);
  const corruptedInputRef = useRef<HTMLInputElement | null>(null);
  const referenceInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onHasImageChange?.(Boolean(corrupted));
  }, [corrupted, onHasImageChange]);

  const corruptedInputId = useId();
  const referenceInputId = useId();
  const limitCheckboxId = useId();
  const manualYId = useId();
  const manualXId = useId();
  const autoCheckboxId = useId();
  const zThreshId = useId();
  const maxAutoId = useId();
  const sigmaId = useId();
  const blurSigmaId = useId();

  const analyzeImage = useCallback(async (img: LoadedImageResult, initialCenters: Point2D[] = []) => {
    const seq = ++analyzeSeqRef.current;
    // Invalidate any pending restore immediately when switching images.
    restoreSeqRef.current++;
    setAnalyzing(true);
    setRestoring(false);
    setErrorMessage(null);
    setOutput(null);
    setSpectrum(null);
    setCandidates([]);
    setCenters(initialCenters);
    setManualYText(String(Math.min(img.height - 1, Math.floor(img.height / 2) + 20)));
    setManualXText(String(Math.min(img.width - 1, Math.floor(img.width / 2) + 20)));

    try {
      const res = await dspClient.analyzeLabImage(img.width, img.height, img.data, 12);
      if (seq !== analyzeSeqRef.current) return;
      setSpectrum(res.spectrum);
      setCandidates(res.candidates);
    } catch (err) {
      if (seq !== analyzeSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Could not build the pattern map.');
    } finally {
      if (seq === analyzeSeqRef.current) setAnalyzing(false);
    }
  }, []);

  const handleLoadBoyNoisySample = useCallback(async () => {
    const loadSeq = ++sourceSeqRef.current;
    setErrorMessage(null);
    setReferenceError(null);
    setManualError(null);
    setReference(null);
    if (referenceInputRef.current) referenceInputRef.current.value = '';
    setAutoMode(true);
    setAnalyzing(true);
    try {
      const boySample = await loadImageFromUrl('/samples/boy_noisy.pgm', 'boy_noisy.pgm', null);
      if (loadSeq !== sourceSeqRef.current) return;
      setCorrupted(boySample);
      await analyzeImage(boySample, []);
    } catch (err) {
      if (loadSeq !== sourceSeqRef.current) return;
      setAnalyzing(false);
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load boy_noisy.pgm.');
    }
  }, [analyzeImage]);

  const handleLoadSample = useCallback(async () => {
    const loadSeq = ++sourceSeqRef.current;
    setErrorMessage(null);
    setReferenceError(null);
    setManualError(null);
    setAutoMode(false);
    setAnalyzing(true);
    try {
      const [noisySample, cleanSample] = await Promise.all([
        loadImageFromUrl('/samples/camera_periodic.png', 'camera_periodic.png', null),
        loadImageFromUrl('/samples/camera.png', 'camera.png', null),
      ]);
      if (loadSeq !== sourceSeqRef.current) return;
      setCorrupted(noisySample);
      setReference(cleanSample);
      if (referenceInputRef.current) referenceInputRef.current.value = '';
      await analyzeImage(noisySample, [
        { y: 256, x: 280 },
        { y: 288, x: 256 },
      ]);
    } catch (err) {
      if (loadSeq !== sourceSeqRef.current) return;
      setAnalyzing(false);
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load sample image.');
    }
  }, [analyzeImage]);

  useEffect(() => {
    if (!quickSampleRequest) return;
    if (lastConsumedRequestIdRef.current === quickSampleRequest.id) return;
    lastConsumedRequestIdRef.current = quickSampleRequest.id;
    if (quickSampleRequest.kind === 'camera_periodic') {
      void handleLoadSample();
    } else {
      void handleLoadBoyNoisySample();
    }
  }, [quickSampleRequest, handleLoadSample, handleLoadBoyNoisySample]);

  useEffect(() => {
    if (!labHandoffRequest) return;
    if (lastConsumedHandoffIdRef.current === labHandoffRequest.id) return;
    lastConsumedHandoffIdRef.current = labHandoffRequest.id;
    sourceSeqRef.current++;
    setErrorMessage(null);
    setReferenceError(null);
    setManualError(null);
    setReference(null);
    setAutoMode(false);
    setNotchSigma(labHandoffRequest.notchSigma);
    if (referenceInputRef.current) referenceInputRef.current.value = '';
    setCorrupted(labHandoffRequest.image);
    void analyzeImage(labHandoffRequest.image, labHandoffRequest.centers);
  }, [labHandoffRequest, analyzeImage]);

  const loadCorruptedFile = async (file: File) => {
    const loadSeq = ++sourceSeqRef.current;
    setErrorMessage(null);
    try {
      const loaded = await loadImageFromFile(file, limitResolution ? DEFAULT_MAX_DIMENSION : null);
      if (loadSeq !== sourceSeqRef.current) return;
      setCorrupted(loaded);
      if (reference && (reference.width !== loaded.width || reference.height !== loaded.height)) {
        setReferenceError(
          `Clean original size (${reference.width} x ${reference.height}) does not match this photo (${loaded.width} x ${loaded.height}). Upload a clean original of the same size to see quality scores.`,
        );
      } else {
        setReferenceError(null);
      }
      await analyzeImage(loaded, []);
    } catch (err) {
      if (loadSeq !== sourceSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Could not open this photo.');
    }
  };

  const handleCorruptedUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await loadCorruptedFile(file);
  };

  const loadReferenceFile = async (file: File) => {
    setReferenceError(null);
    try {
      const maxDim = limitResolution ? DEFAULT_MAX_DIMENSION : null;
      const loaded = await loadImageFromFile(file, maxDim);
      setReference(loaded);
      if (corrupted && (loaded.width !== corrupted.width || loaded.height !== corrupted.height)) {
        setReferenceError(
          `Clean original size (${loaded.width} x ${loaded.height}) does not match this photo (${corrupted.width} x ${corrupted.height}). Match both sizes to see quality scores.`,
        );
      }
    } catch (err) {
      setReferenceError(err instanceof Error ? err.message : 'Could not open the clean original photo.');
    }
  };

  const handleReferenceUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await loadReferenceFile(file);
  };

  const handleDropFile = async (
    event: DragEvent<HTMLDivElement>,
    kind: 'corrupted' | 'reference',
  ) => {
    event.preventDefault();
    setDragTarget(null);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (kind === 'corrupted') {
      await loadCorruptedFile(file);
    } else {
      await loadReferenceFile(file);
    }
  };

  // Run Hann-windowed MAD z-score auto-detection when autoMode is enabled.
  useEffect(() => {
    if (!corrupted || !autoMode) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const detected = await dspClient.autoDetectLab(
          corrupted.width,
          corrupted.height,
          corrupted.data,
          zThresh,
          maxAutoPeaks,
        );
        if (cancelled) return;
        setCenters(detected.map((c) => ({ y: c.y, x: c.x })));
      } catch (err) {
        if (!cancelled && !(err instanceof SupersededRequestError)) {
          setErrorMessage(err instanceof Error ? err.message : 'Auto detection failed.');
        }
      }
    }, 85);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [corrupted, autoMode, zThresh, maxAutoPeaks]);

  // Run notch filter restoration in Web Worker with unconditional sequence invalidation.
  useEffect(() => {
    const seq = ++restoreSeqRef.current;

    if (!corrupted || !spectrum || centers.length === 0) {
      setOutput(null);
      setRestoring(false);
      return () => {
        restoreSeqRef.current++;
      };
    }

    const matchingReference =
      reference &&
      reference.width === corrupted.width &&
      reference.height === corrupted.height
        ? reference.data
        : null;

    setRestoring(true);
    setErrorMessage(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await dspClient.restoreLab({
          width: corrupted.width,
          height: corrupted.height,
          corrupted: corrupted.data,
          reference: matchingReference,
          centers,
          notchSigma,
          blurSigma,
        });
        if (seq !== restoreSeqRef.current) return;
        setOutput(res);
      } catch (err) {
        if (seq !== restoreSeqRef.current || err instanceof SupersededRequestError) return;
        setErrorMessage(err instanceof Error ? err.message : 'Could not clean this photo.');
      } finally {
        if (seq === restoreSeqRef.current) setRestoring(false);
      }
    }, 85);

    return () => {
      restoreSeqRef.current++;
      window.clearTimeout(timer);
    };
  }, [corrupted, reference, spectrum, centers, notchSigma, blurSigma]);

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (isTyping) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (centers.length > 0) {
          event.preventDefault();
          setCenters((prev) => prev.slice(0, -1));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, centers.length]);

  const togglePointOnSpectrum = useCallback(
    (pt: Point2D) => {
      if (!corrupted) return;
      const hitTolerance = Math.max(5, Math.round(Math.min(corrupted.width, corrupted.height) * 0.015));
      setCenters((prev) => {
        const idx = prev.findIndex((existing) =>
          sameOrSymmetric(existing, pt, corrupted.width, corrupted.height, hitTolerance),
        );
        if (idx >= 0) {
          return prev.filter((_, i) => i !== idx);
        }
        return [...prev, pt];
      });
    },
    [corrupted],
  );

  const toggleCandidatePoint = (cand: PeakCandidate) => {
    if (!corrupted) return;
    setCenters((prev) => {
      const idx = prev.findIndex((existing) =>
        sameOrSymmetric(existing, cand, corrupted.width, corrupted.height, 0),
      );
      if (idx >= 0) {
        return prev.filter((_, i) => i !== idx);
      }
      return [...prev, { y: cand.y, x: cand.x }];
    });
  };

  const handleAddManualPoint = (event: FormEvent) => {
    event.preventDefault();
    if (!corrupted) return;
    const parsedY = Number.parseInt(manualYText, 10);
    const parsedX = Number.parseInt(manualXText, 10);
    if (!Number.isFinite(parsedY) || !Number.isFinite(parsedX)) {
      setManualError('Row (y) and column (x) must be whole numbers.');
      return;
    }
    setManualError(null);
    const clampedY = Math.min(corrupted.height - 1, Math.max(0, parsedY));
    const clampedX = Math.min(corrupted.width - 1, Math.max(0, parsedX));
    setManualYText(String(clampedY));
    setManualXText(String(clampedX));
    const pt = { y: clampedY, x: clampedX };
    setCenters((prev) => {
      if (prev.some((existing) => sameOrSymmetric(existing, pt, corrupted.width, corrupted.height, 0))) {
        return prev;
      }
      return [...prev, pt];
    });
  };

  const hasNearDcCenter =
    corrupted !== null &&
    centers.some((pt) => {
      const dcY = Math.floor(corrupted.height / 2);
      const dcX = Math.floor(corrupted.width / 2);
      return Math.hypot(pt.y - dcY, pt.x - dcX) <= 3;
    });

  const handleDownloadMetricsCsv = () => {
    if (!output?.metrics) return;
    downloadCsv(
      ['Method', 'PSNR_dB', 'SSIM'],
      [
        ['No correction', output.metrics.noCorrection.psnrDb, output.metrics.noCorrection.ssim],
        ['Gaussian blur', output.metrics.gaussianBlur.psnrDb, output.metrics.gaussianBlur.ssim],
        ['Notch filter', output.metrics.notchFilter.psnrDb, output.metrics.notchFilter.ssim],
      ],
      'restoration_metrics.csv',
    );
  };

  const handleDownloadAllZip = async () => {
    if (!corrupted || !spectrum || !output) return;
    const entries: ZipEntry[] = [
      {
        name: 'notch_restored.png',
        data: await arrayToPngBytes(output.restored, corrupted.width, corrupted.height, 'gray'),
      },
      {
        name: 'notch_mask.png',
        data: await arrayToPngBytes(output.mask, corrupted.width, corrupted.height, 'gray'),
      },
      {
        name: 'fft_spectrum.png',
        data: await arrayToPngBytes(spectrum, corrupted.width, corrupted.height, 'inferno', true),
      },
      {
        name: 'gaussian_blur.png',
        data: await arrayToPngBytes(output.blurred, corrupted.width, corrupted.height, 'gray'),
      },
    ];
    if (output.metrics) {
      entries.push({
        name: 'restoration_metrics.csv',
        data: csvToBytes(
          ['Method', 'PSNR_dB', 'SSIM'],
          [
            ['No correction', output.metrics.noCorrection.psnrDb, output.metrics.noCorrection.ssim],
            ['Gaussian blur', output.metrics.gaussianBlur.psnrDb, output.metrics.gaussianBlur.ssim],
            ['Notch filter', output.metrics.notchFilter.psnrDb, output.metrics.notchFilter.ssim],
          ],
        ),
      });
    }
    downloadZip(entries, 'fft2d_restoration_results.zip');
  };

  return (
    <section
      id="panel-lab"
      role="tabpanel"
      aria-labelledby="tab-lab"
      className="section-stack"
    >
      {/* Hidden native file inputs triggered by CTA buttons or compact source summary bar */}
      <input
        ref={corruptedInputRef}
        id={corruptedInputId}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.pgm,image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-label="Select noisy image (PNG, JPG, WebP, PGM)"
        onChange={handleCorruptedUpload}
      />
      <input
        ref={referenceInputRef}
        id={referenceInputId}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.pgm,image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-label="Select optional clean reference image (PNG, JPG, WebP, PGM)"
        onChange={handleReferenceUpload}
      />

      {!corrupted ? (
        <LabIntroShowcase
          analyzing={analyzing}
          onLoadCameraSample={handleLoadSample}
          onLoadBoySample={handleLoadBoyNoisySample}
          onTriggerUpload={() => corruptedInputRef.current?.click()}
          onOpenGuide={() => onOpenGuide?.()}
          onDropCorrupted={(e) => void handleDropFile(e, 'corrupted')}
          isDragOver={dragTarget === 'corrupted'}
          onDragOverChange={(over) => setDragTarget(over ? 'corrupted' : null)}
          scrollContainerRef={scrollContainerRef}
          reducedMotion={reducedMotion}
        />
      ) : (
        <div
          className={`source-summary-bar${dragTarget === 'corrupted' ? ' is-drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragTarget('corrupted');
          }}
          onDragLeave={() => setDragTarget((prev) => (prev === 'corrupted' ? null : prev))}
          onDrop={(e) => void handleDropFile(e, 'corrupted')}
        >
          <div className="source-summary-main">
            <div className="workflow-steps" aria-label="Steps">
              <span className="workflow-step is-done">1 Photo</span>
              <span aria-hidden="true">·</span>
              <span className={`workflow-step${centers.length > 0 ? ' is-done' : ' is-current'}`}>
                2 Pattern Map
              </span>
              <span aria-hidden="true">·</span>
              <span className={`workflow-step${output ? ' is-done' : ''}`}>3 Result</span>
            </div>
            <div className="source-summary-meta">
              <strong className="source-filename">{corrupted.name}</strong>
              <span className="mono-value">
                {corrupted.width} x {corrupted.height} px
                {corrupted.wasResized
                  ? ` (from ${corrupted.originalWidth} x ${corrupted.originalHeight})`
                  : ''}
              </span>
              <span className="source-ref-tag">
                {reference
                  ? `Original: ${reference.name}`
                  : 'No clean original added'}
              </span>
            </div>
          </div>

          <div className="source-summary-actions">
            {analyzing ? (
              <span className="busy-pill" role="status" aria-live="polite">
                Building pattern map...
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-compact"
              disabled={analyzing}
              onClick={() => corruptedInputRef.current?.click()}
            >
              Change photo
            </button>
            <button
              type="button"
              className="btn btn-compact"
              disabled={analyzing}
              onClick={() => referenceInputRef.current?.click()}
            >
              {reference ? 'Change original' : 'Add clean original'}
            </button>
            {reference ? (
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => {
                  setReference(null);
                  setReferenceError(null);
                  if (referenceInputRef.current) referenceInputRef.current.value = '';
                }}
              >
                Remove original
              </button>
            ) : null}
          </div>
        </div>
      )}

      {errorMessage ? (
        <div className="status-banner status-banner-error" role="alert">
          <span className="status-prefix">ERROR</span>
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {referenceError ? (
        <div className="status-banner status-banner-warning" role="alert">
          <span className="status-prefix">WARNING</span>
          <span>{referenceError}</span>
        </div>
      ) : null}

      {analyzing && !spectrum ? (
        <div className="panel loading-panel" role="status" aria-live="polite">
          <span className="busy-pill">Building pattern map and finding bright dots...</span>
        </div>
      ) : null}

      {corrupted && spectrum ? (
        <>
          <div className="workbench-split">
            <div className="panel">
              <SpectrumCanvas
                spectrum={spectrum}
                filteredSpectrum={output?.filteredSpectrum ?? null}
                width={corrupted.width}
                height={corrupted.height}
                centers={centers}
                candidates={candidates}
                sigma={notchSigma}
                interactive
                onTogglePoint={togglePointOnSpectrum}
              />
            </div>

            <div className="panel section-stack" style={{ gap: '1.15rem' }}>
              <div>
                <h3 className="panel-title">Pick patterns to remove</h3>
                <p className="panel-subtitle">
                  Each dot you click also picks its mirror dot on the opposite side of the center.
                </p>
              </div>

              <div className="checkbox-row" style={{ marginTop: 0 }}>
                <input
                  id={autoCheckboxId}
                  type="checkbox"
                  checked={autoMode}
                  onChange={(e) => setAutoMode(e.target.checked)}
                />
                <label htmlFor={autoCheckboxId}>
                  Find repeating lines automatically
                </label>
              </div>

              {autoMode ? (
                <div className="control-grid">
                  <div className="field">
                    <label htmlFor={zThreshId} className="field-label">
                      <span>Detection limit</span>
                      <span className="mono-value">{zThresh.toFixed(1)}</span>
                    </label>
                    <input
                      id={zThreshId}
                      type="range"
                      min={3.0}
                      max={15.0}
                      step={0.5}
                      value={zThresh}
                      onChange={(e) => setZThresh(Number(e.target.value))}
                      className="range-input"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={maxAutoId} className="field-label">
                      <span>Max patterns</span>
                      <span className="mono-value">{maxAutoPeaks}</span>
                    </label>
                    <input
                      id={maxAutoId}
                      type="range"
                      min={1}
                      max={20}
                      step={1}
                      value={maxAutoPeaks}
                      onChange={(e) => setMaxAutoPeaks(Number(e.target.value))}
                      className="range-input"
                    />
                  </div>
                </div>
              ) : null}

              <form onSubmit={handleAddManualPoint} className="control-grid">
                <div className="field">
                  <label htmlFor={manualYId} className="field-label">
                    <span>Row (y)</span>
                    <span className="mono-value">0..{corrupted.height - 1}</span>
                  </label>
                  <input
                    id={manualYId}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={manualYText}
                    aria-invalid={manualError ? 'true' : undefined}
                    onChange={(e) => {
                      setManualYText(e.target.value);
                      if (manualError) setManualError(null);
                    }}
                    className="number-input"
                  />
                </div>
                <div className="field">
                  <label htmlFor={manualXId} className="field-label">
                    <span>Column (x)</span>
                    <span className="mono-value">0..{corrupted.width - 1}</span>
                  </label>
                  <input
                    id={manualXId}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={manualXText}
                    aria-invalid={manualError ? 'true' : undefined}
                    onChange={(e) => {
                      setManualXText(e.target.value);
                      if (manualError) setManualError(null);
                    }}
                    className="number-input"
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Add dot
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={centers.length === 0}
                  onClick={() => setCenters((prev) => prev.slice(0, -1))}
                  title="Remove the last added dot (Ctrl+Z)"
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={centers.length === 0}
                  onClick={() => setCenters([])}
                >
                  Clear all ({centers.length})
                </button>
              </form>
              {manualError ? (
                <p className="field-error" role="alert">
                  {manualError}
                </p>
              ) : null}

              {hasNearDcCenter ? (
                <div className="status-banner status-banner-warning" role="status">
                  <span className="status-prefix">WARNING</span>
                  <span>
                    One selected dot is too close to the center. Removing the center makes the whole photo dark.
                  </span>
                </div>
              ) : null}

              <div>
                <div className="field-label" style={{ marginBottom: '0.45rem' }}>
                  <span>Selected pattern dots</span>
                  <span className="mono-value">{centers.length} pairs</span>
                </div>
                {centers.length === 0 ? (
                  <p className="panel-subtitle" style={{ marginTop: 0 }}>
                    No dots selected. Click a bright dot on the pattern map, or pick a suggested dot below.
                  </p>
                ) : (
                  <div className="chip-list">
                    <AnimatePresence mode="popLayout" initial={false}>
                      {centers.map((pt) => (
                        <motion.button
                          key={`${pt.y}-${pt.x}`}
                          layout
                          initial={{ opacity: 0, scale: 0.84 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.8 }}
                          whileTap={{ scale: 0.94 }}
                          transition={MOTION_SPRING.chip}
                          type="button"
                          className="notch-chip notch-chip-active"
                          aria-label={`Remove pattern dot y=${pt.y}, x=${pt.x}`}
                          onClick={() =>
                            setCenters((prev) =>
                              prev.filter((item) => item.y !== pt.y || item.x !== pt.x),
                            )
                          }
                        >
                          <span>
                            (y={pt.y}, x={pt.x})
                          </span>
                          <span aria-hidden="true">×</span>
                        </motion.button>
                      ))}
                    </AnimatePresence>
                  </div>
                )}
              </div>

              <div>
                <div className="field-label" style={{ marginBottom: '0.35rem' }}>
                  <span>Suggested pattern dots</span>
                  <span className="mono-value">{candidates.length} found</span>
                </div>
                <p className="panel-subtitle" style={{ marginTop: 0, marginBottom: '0.5rem' }}>
                  Check each dot on the map first. Some bright dots are real photo details.
                </p>
                {candidates.length === 0 ? (
                  <p className="panel-subtitle" style={{ marginTop: 0 }}>
                    No strong pattern dots found away from the center.
                  </p>
                ) : (
                  <div className="chip-list">
                    {candidates.map((cand) => {
                      const active = centers.some((pt) =>
                        sameOrSymmetric(pt, cand, corrupted.width, corrupted.height, 0),
                      );
                      return (
                        <button
                          key={`${cand.y}-${cand.x}`}
                          type="button"
                          className={`notch-chip${active ? ' notch-chip-active' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleCandidatePoint(cand)}
                        >
                          <span>
                            y={cand.y}, x={cand.x}
                          </span>
                          <span style={{ color: 'var(--text-secondary)' }}>
                            {cand.value.toFixed(1)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="field">
                <label htmlFor={sigmaId} className="field-label">
                  <span>Cleanup width</span>
                  <span className="mono-value">{notchSigma.toFixed(1)}</span>
                </label>
                <input
                  id={sigmaId}
                  type="range"
                  min={0.3}
                  max={10.0}
                  step={0.1}
                  value={notchSigma}
                  onChange={(e) => setNotchSigma(Number(e.target.value))}
                  className="range-input"
                />
              </div>

              <details className="advanced-disclosure">
                <summary className="advanced-summary">
                  More options (blur compare, max size)
                </summary>
                <div className="advanced-body section-stack stack-md">
                  <div className="field">
                    <label htmlFor={blurSigmaId} className="field-label">
                      <span>Simple blur strength</span>
                      <span className="mono-value">{blurSigma.toFixed(1)}</span>
                    </label>
                    <input
                      id={blurSigmaId}
                      type="range"
                      min={0.1}
                      max={5.0}
                      step={0.1}
                      value={blurSigma}
                      onChange={(e) => setBlurSigma(Number(e.target.value))}
                      className="range-input"
                    />
                  </div>
                  <div className="checkbox-row" style={{ marginTop: 0 }}>
                    <input
                      id={limitCheckboxId}
                      type="checkbox"
                      checked={limitResolution}
                      onChange={(e) => setLimitResolution(e.target.checked)}
                    />
                    <label htmlFor={limitCheckboxId}>
                      Resize new photos to {DEFAULT_MAX_DIMENSION} px max (faster, hard limit 2048 px)
                    </label>
                  </div>
                </div>
              </details>
            </div>
          </div>

          {centers.length === 0 ? (
            <div className="status-banner status-banner-warning" role="status">
              <span className="status-prefix">TIP</span>
              <span>
                Click at least one bright dot on the pattern map, or turn on automatic detection to clean the photo.
              </span>
            </div>
          ) : null}

          {output ? (
            <div className="panel section-stack" style={{ gap: '1.25rem' }}>
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="panel-title">Cleaned photo</h3>
                  <p className="panel-subtitle">
                    Compare the cleaned photo with the original and a simple blur filter.
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {restoring ? (
                    <span className="busy-pill" role="status" aria-live="polite">
                      Updating photo...
                    </span>
                  ) : null}
                  <div className="btn-segmented" role="group" aria-label="Result view">
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={displayMode === 'split'}
                      onClick={() => setDisplayMode('split')}
                    >
                      Split view
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={displayMode === 'grid'}
                      onClick={() => setDisplayMode('grid')}
                    >
                      4-image grid
                    </button>
                  </div>
                </div>
              </div>

              {displayMode === 'split' ? (
                <div className="section-stack" style={{ gap: '0.75rem' }}>
                  <div className="btn-segmented" role="group" aria-label="Left comparison image">
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={compareBaseline === 'noisy'}
                      onClick={() => setCompareBaseline('noisy')}
                    >
                      Left: Original photo
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={compareBaseline === 'blurred'}
                      onClick={() => setCompareBaseline('blurred')}
                    >
                      Left: Simple blur
                    </button>
                  </div>
                  <div style={{ maxWidth: '680px', width: '100%' }}>
                    <ComparisonViewer
                      leftLabel={compareBaseline === 'noisy' ? 'Original photo' : 'Simple blur'}
                      leftData={compareBaseline === 'noisy' ? corrupted.data : output.blurred}
                      rightLabel="Cleaned photo"
                      rightData={output.restored}
                      width={corrupted.width}
                      height={corrupted.height}
                    />
                  </div>
                </div>
              ) : (
                <div className="image-grid-2">
                  <CanvasFigure
                    title="Original photo"
                    data={corrupted.data}
                    width={corrupted.width}
                    height={corrupted.height}
                  />
                  <CanvasFigure
                    title="Simple blur"
                    note={`width=${blurSigma.toFixed(1)}`}
                    data={output.blurred}
                    width={corrupted.width}
                    height={corrupted.height}
                  />
                  <CanvasFigure
                    title="Filter mask"
                    note={`${centers.length} pairs, width=${notchSigma.toFixed(1)}`}
                    data={output.mask}
                    width={corrupted.width}
                    height={corrupted.height}
                  />
                  <CanvasFigure
                    title="Cleaned photo"
                    data={output.restored}
                    width={corrupted.width}
                    height={corrupted.height}
                  />
                </div>
              )}

              <div>
                <h3 className="panel-title" style={{ marginBottom: '0.6rem' }}>
                  Quality scores
                </h3>
                {output.metrics ? (
                  <MetricsTable metrics={output.metrics} />
                ) : (
                  <div className="status-banner status-banner-info">
                    <span className="status-prefix">NOTE</span>
                    <span>
                      Add a clean original photo of the same size above to measure quality scores.
                    </span>
                  </div>
                )}
              </div>

              <div className="export-bar" aria-label="Save results">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    downloadArrayAsPng(
                      output.restored,
                      corrupted.width,
                      corrupted.height,
                      'cleaned_photo.png',
                      'gray',
                    )
                  }
                >
                  Save Cleaned (PNG)
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    downloadArrayAsPng(
                      output.mask,
                      corrupted.width,
                      corrupted.height,
                      'filter_mask.png',
                      'gray',
                    )
                  }
                >
                  Save Mask (PNG)
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    downloadArrayAsPng(
                      spectrum,
                      corrupted.width,
                      corrupted.height,
                      'pattern_map.png',
                      'inferno',
                      true,
                    )
                  }
                >
                  Save Pattern Map (PNG)
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    downloadArrayAsPng(
                      output.blurred,
                      corrupted.width,
                      corrupted.height,
                      'simple_blur.png',
                      'gray',
                    )
                  }
                >
                  Save Blur (PNG)
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!output.metrics || restoring}
                  onClick={handleDownloadMetricsCsv}
                >
                  Save Scores (CSV)
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={zipping || restoring}
                  onClick={async () => {
                    setZipping(true);
                    try {
                      await handleDownloadAllZip();
                    } finally {
                      setZipping(false);
                    }
                  }}
                >
                  {zipping ? 'Creating ZIP...' : 'Save All (ZIP)'}
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
