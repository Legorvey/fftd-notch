import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { downloadArrayAsPng, downloadCsv } from '../dsp/colormap';
import { formatPsnr, formatSsim } from '../dsp/format';
import type { Point2D, QualityMetrics, SigmaSweepPoint, SinusoidComponent } from '../dsp/types';
import {
  DEFAULT_MAX_DIMENSION,
  loadImageFromFile,
  loadImageFromUrl,
  type LoadedImageResult,
} from '../utils/imageLoader';
import { dspClient, SupersededRequestError } from '../workers/dspClient';
import { CanvasFigure } from './CanvasFigure';
import { ComparisonViewer } from './ComparisonViewer';
import { MetricsTable } from './MetricsTable';
import { SigmaChart } from './SigmaChart';
import { SpectrumCanvas } from './SpectrumCanvas';

interface ExperimentState {
  noisy: Float64Array;
  blurred: Float64Array;
  restored: Float64Array;
  spectrum: Float64Array;
  filteredSpectrum: Float64Array;
  mask: Float64Array;
  centers: Point2D[];
  metrics: {
    noCorrection: QualityMetrics;
    gaussianBlur: QualityMetrics;
    notchFilter: QualityMetrics;
  };
  sweep: SigmaSweepPoint[];
}

interface FrequencyPreset {
  id: string;
  label: string;
  u1: number;
  v1: number;
  u2: number;
  v2: number;
  amp1: number;
  amp2: number;
}

const PRESETS: readonly FrequencyPreset[] = [
  { id: 'default', label: 'Default grid', u1: 24, v1: 0, u2: 0, v2: 32, amp1: 0.08, amp2: 0.08 },
  { id: 'diagonal', label: 'Diagonal stripes', u1: 18, v1: 18, u2: -14, v2: 22, amp1: 0.08, amp2: 0.08 },
  { id: 'highfreq', label: 'Fine stripes', u1: 64, v1: 0, u2: 0, v2: 72, amp1: 0.1, amp2: 0.1 },
];

function clampInt(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(val)));
}

interface SyntheticExperimentTabProps {
  isActive?: boolean;
}

export function SyntheticExperimentTab({ isActive: _isActive = true }: SyntheticExperimentTabProps) {
  const [sourceMode, setSourceMode] = useState<'camera' | 'upload'>('camera');
  const [clean, setClean] = useState<LoadedImageResult | null>(null);
  const [loadingSource, setLoadingSource] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [u1, setU1] = useState(24);
  const [v1, setV1] = useState(0);
  const [u2, setU2] = useState(0);
  const [v2, setV2] = useState(32);

  const [u1Text, setU1Text] = useState('24');
  const [v1Text, setV1Text] = useState('0');
  const [u2Text, setU2Text] = useState('0');
  const [v2Text, setV2Text] = useState('32');

  const [amp1, setAmp1] = useState(0.08);
  const [amp2, setAmp2] = useState(0.08);
  const [notchSigma, setNotchSigma] = useState(1.0);
  const [blurSigma, setBlurSigma] = useState(1.2);

  const [result, setResult] = useState<ExperimentState | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'split'>('grid');
  const [splitLeft, setSplitLeft] = useState<'noisy' | 'blurred'>('noisy');

  const sourceSeqRef = useRef(0);
  const runSeqRef = useRef(0);
  const uploadId = useId();
  const u1Id = useId();
  const v1Id = useId();
  const u2Id = useId();
  const v2Id = useId();
  const amp1Id = useId();
  const amp2Id = useId();
  const notchSigmaId = useId();
  const blurSigmaId = useId();

  const loadCameraSample = useCallback(() => {
    const seq = ++sourceSeqRef.current;
    setLoadingSource(true);
    setErrorMessage(null);
    loadImageFromUrl('/samples/camera.png', 'skimage.data.camera', null)
      .then((img) => {
        if (seq === sourceSeqRef.current) setClean(img);
      })
      .catch((err) => {
        if (seq === sourceSeqRef.current) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load camera sample.');
        }
      })
      .finally(() => {
        if (seq === sourceSeqRef.current) setLoadingSource(false);
      });
  }, []);

  useEffect(() => {
    if (sourceMode !== 'camera') return;
    loadCameraSample();
    return () => {
      sourceSeqRef.current++;
    };
  }, [sourceMode, loadCameraSample]);

  const maxU = clean ? Math.max(1, Math.min(100, Math.floor(clean.width / 2) - 1)) : 100;
  const maxV = clean ? Math.max(1, Math.min(100, Math.floor(clean.height / 2) - 1)) : 100;

  const safeU1 = clampInt(u1, 1, maxU);
  const safeV1 = clampInt(v1, -maxV, maxV);
  const safeU2 = clampInt(u2, -maxU, maxU);
  const safeV2 = clampInt(v2, 1, maxV);

  // Run synthetic experiment in worker with unconditional sequence invalidation.
  useEffect(() => {
    const seq = ++runSeqRef.current;

    if (!clean) {
      setResult(null);
      setRunning(false);
      return () => {
        runSeqRef.current++;
      };
    }
    if (clean.width < 8 || clean.height < 8) {
      setErrorMessage('Image is too small for the sinusoid test (minimum 8 x 8 pixels).');
      setResult(null);
      setRunning(false);
      return () => {
        runSeqRef.current++;
      };
    }

    const components: SinusoidComponent[] = [
      { u: safeU1, v: safeV1, amplitude: amp1, phase: 0.0 },
      { u: safeU2, v: safeV2, amplitude: amp2, phase: 0.0 },
    ];

    setRunning(true);
    setErrorMessage(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await dspClient.runExperiment({
          width: clean.width,
          height: clean.height,
          clean: clean.data,
          components,
          notchSigma,
          blurSigma,
        });
        if (seq !== runSeqRef.current) return;
        setResult(res);
      } catch (err) {
        if (seq !== runSeqRef.current || err instanceof SupersededRequestError) return;
        setErrorMessage(err instanceof Error ? err.message : 'Could not run the stripe test.');
      } finally {
        if (seq === runSeqRef.current) setRunning(false);
      }
    }, 90);

    return () => {
      runSeqRef.current++;
      window.clearTimeout(timer);
    };
  }, [clean, safeU1, safeV1, safeU2, safeV2, amp1, amp2, notchSigma, blurSigma]);

  const handleUploadClean = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const seq = ++sourceSeqRef.current;
    setErrorMessage(null);
    setLoadingSource(true);
    try {
      const loaded = await loadImageFromFile(file, DEFAULT_MAX_DIMENSION);
      if (seq !== sourceSeqRef.current) return;
      if (loaded.width < 8 || loaded.height < 8) {
        setErrorMessage('Image is too small for the sinusoid test (minimum 8 x 8 pixels).');
        setClean(null);
        return;
      }
      setClean(loaded);
    } catch (err) {
      if (seq !== sourceSeqRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Failed to read clean reference image.');
    } finally {
      if (seq === sourceSeqRef.current) setLoadingSource(false);
    }
  };

  const applyPreset = (preset: FrequencyPreset) => {
    const nextU1 = clampInt(preset.u1, 1, maxU);
    const nextV1 = clampInt(preset.v1, -maxV, maxV);
    const nextU2 = clampInt(preset.u2, -maxU, maxU);
    const nextV2 = clampInt(preset.v2, 1, maxV);
    setU1(nextU1);
    setV1(nextV1);
    setU2(nextU2);
    setV2(nextV2);
    setU1Text(String(nextU1));
    setV1Text(String(nextV1));
    setU2Text(String(nextU2));
    setV2Text(String(nextV2));
    setAmp1(preset.amp1);
    setAmp2(preset.amp2);
  };

  const handleIntDraftChange = (
    raw: string,
    min: number,
    max: number,
    setText: (s: string) => void,
    setNum: (n: number) => void,
  ) => {
    setText(raw);
    if (raw.trim() === '' || raw.trim() === '-') return;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      setNum(clampInt(parsed, min, max));
    }
  };

  const handleDownloadExperimentCsv = () => {
    if (!result) return;
    downloadCsv(
      ['Method', 'PSNR_dB', 'SSIM'],
      [
        ['No correction', result.metrics.noCorrection.psnrDb, result.metrics.noCorrection.ssim],
        ['Gaussian blur', result.metrics.gaussianBlur.psnrDb, result.metrics.gaussianBlur.ssim],
        ['Notch filter', result.metrics.notchFilter.psnrDb, result.metrics.notchFilter.ssim],
      ],
      'fft_notch_experiment.csv',
    );
  };

  const handleDownloadSweepCsv = () => {
    if (!result) return;
    downloadCsv(
      ['sigma', 'PSNR_dB', 'SSIM'],
      result.sweep.map((row) => [row.sigma, row.psnrDb, row.ssim]),
      'sigma_sensitivity.csv',
    );
  };

  return (
    <section
      id="panel-experiment"
      role="tabpanel"
      aria-labelledby="tab-experiment"
      className="section-stack"
    >
      <div className="workspace-hero">
        <div>
          <h2 className="page-heading">See how repeating lines are cleaned.</h2>
          <p className="page-lead">
            Add test stripes to a clean photo. Compare how well the line remover cleans them against simple blur.
          </p>
        </div>
        <div className="telemetry-pill" aria-live="polite">
          {clean
            ? `${clean.width} x ${clean.height} px · stripes (${safeU1}, ${safeV1}) and (${safeU2}, ${safeV2})`
            : 'Waiting for a clean photo'}
        </div>
      </div>

      <div className="panel section-stack" style={{ gap: '1rem' }}>
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 className="panel-title">Clean photo and stripe settings</h3>
            <p className="panel-subtitle">
              Horizontal stripes repeat left to right. Vertical stripes repeat top to bottom.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            {loadingSource || running ? (
              <span className="busy-pill" role="status" aria-live="polite">
                {loadingSource ? 'Loading photo...' : 'Running test...'}
              </span>
            ) : null}
            <div className="btn-segmented" role="group" aria-label="Select clean photo source">
              <button
                type="button"
                className="btn btn-compact btn-toggle"
                aria-pressed={sourceMode === 'camera'}
                onClick={() => {
                  if (sourceMode === 'camera') return;
                  setErrorMessage(null);
                  setSourceMode('camera');
                }}
              >
                Sample photo
              </button>
              <button
                type="button"
                className="btn btn-compact btn-toggle"
                aria-pressed={sourceMode === 'upload'}
                onClick={() => {
                  if (sourceMode === 'upload') return;
                  sourceSeqRef.current++;
                  setLoadingSource(false);
                  setErrorMessage(null);
                  setSourceMode('upload');
                  setClean(null);
                  setResult(null);
                }}
              >
                Upload own photo
              </button>
            </div>
          </div>
        </div>

        {sourceMode === 'upload' ? (
          <div className="file-dropzone">
            <label htmlFor={uploadId} className="file-dropzone-label">
              Upload a clean photo (PNG, JPG, WebP)
            </label>
            <input
              id={uploadId}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="file-input"
              onChange={handleUploadClean}
            />
            <span className="file-dropzone-hint">
              {clean
                ? `Active: ${clean.name} (${clean.width} x ${clean.height} px${clean.wasResized ? `, resized from ${clean.originalWidth} x ${clean.originalHeight}` : ''})`
                : 'No photo uploaded yet.'}
            </span>
          </div>
        ) : null}

        <div className="chip-list" aria-label="Stripe pattern presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="btn btn-compact"
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="control-grid control-grid-4">
          <div className="field">
            <label htmlFor={u1Id} className="field-label">
              <span>Horizontal stripes 1</span>
              <span className="mono-value">1..{maxU}</span>
            </label>
            <input
              id={u1Id}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={u1Text}
              onChange={(e) => handleIntDraftChange(e.target.value, 1, maxU, setU1Text, setU1)}
              onBlur={() => setU1Text(String(safeU1))}
              className="number-input"
            />
          </div>

          <div className="field">
            <label htmlFor={v1Id} className="field-label">
              <span>Vertical stripes 1</span>
              <span className="mono-value">-{maxV}..{maxV}</span>
            </label>
            <input
              id={v1Id}
              type="text"
              inputMode="numeric"
              pattern="-?[0-9]*"
              value={v1Text}
              onChange={(e) => handleIntDraftChange(e.target.value, -maxV, maxV, setV1Text, setV1)}
              onBlur={() => setV1Text(String(safeV1))}
              className="number-input"
            />
          </div>

          <div className="field">
            <label htmlFor={u2Id} className="field-label">
              <span>Horizontal stripes 2</span>
              <span className="mono-value">-{maxU}..{maxU}</span>
            </label>
            <input
              id={u2Id}
              type="text"
              inputMode="numeric"
              pattern="-?[0-9]*"
              value={u2Text}
              onChange={(e) => handleIntDraftChange(e.target.value, -maxU, maxU, setU2Text, setU2)}
              onBlur={() => setU2Text(String(safeU2))}
              className="number-input"
            />
          </div>

          <div className="field">
            <label htmlFor={v2Id} className="field-label">
              <span>Vertical stripes 2</span>
              <span className="mono-value">1..{maxV}</span>
            </label>
            <input
              id={v2Id}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={v2Text}
              onChange={(e) => handleIntDraftChange(e.target.value, 1, maxV, setV2Text, setV2)}
              onBlur={() => setV2Text(String(safeV2))}
              className="number-input"
            />
          </div>

          <div className="field">
            <label htmlFor={amp1Id} className="field-label">
              <span>Stripe strength 1</span>
              <span className="mono-value">{amp1.toFixed(2)}</span>
            </label>
            <input
              id={amp1Id}
              type="range"
              min={0.01}
              max={0.25}
              step={0.01}
              value={amp1}
              onChange={(e) => setAmp1(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="field">
            <label htmlFor={amp2Id} className="field-label">
              <span>Stripe strength 2</span>
              <span className="mono-value">{amp2.toFixed(2)}</span>
            </label>
            <input
              id={amp2Id}
              type="range"
              min={0.01}
              max={0.25}
              step={0.01}
              value={amp2}
              onChange={(e) => setAmp2(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="field">
            <label htmlFor={notchSigmaId} className="field-label">
              <span>Cleanup width</span>
              <span className="mono-value">{notchSigma.toFixed(1)}</span>
            </label>
            <input
              id={notchSigmaId}
              type="range"
              min={0.3}
              max={5.0}
              step={0.1}
              value={notchSigma}
              onChange={(e) => setNotchSigma(Number(e.target.value))}
              className="range-input"
            />
          </div>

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
        </div>
      </div>

      {errorMessage ? (
        <div className="status-banner status-banner-error" role="alert">
          <span className="status-prefix">ERROR</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <span>{errorMessage}</span>
            {sourceMode === 'camera' && !clean ? (
              <button
                type="button"
                className="btn btn-compact"
                style={{ alignSelf: 'flex-start' }}
                onClick={loadCameraSample}
              >
                Retry sample photo
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {sourceMode === 'upload' && !clean && !loadingSource ? (
        <div className="empty-state">
          <h2>Waiting for a clean photo</h2>
          <p>
            Upload a clean photo above to run the stripe test, or switch back to the built-in sample photo.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setErrorMessage(null);
              setSourceMode('camera');
            }}
          >
            Use sample photo
          </button>
        </div>
      ) : null}

      {(loadingSource || running) && (!clean || !result) ? (
        <div className="panel loading-panel" role="status" aria-live="polite">
          <span className="busy-pill">
            {loadingSource ? 'Loading photo...' : 'Running stripe cleanup test...'}
          </span>
        </div>
      ) : null}

      {clean && result ? (
        <>
          <div className="panel section-stack stack-lg">
            <div className="panel-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="panel-title">Test results ({clean.width} x {clean.height} px)</h3>
                <p className="panel-subtitle">
                  Selected pattern dots: {result.centers.map((c) => `(y=${c.y}, x=${c.x})`).join(', ')} and mirror dots.
                </p>
              </div>
              <div className="btn-segmented" role="group" aria-label="Result view">
                <button
                  type="button"
                  className="btn btn-compact btn-toggle"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                >
                  6-image grid
                </button>
                <button
                  type="button"
                  className="btn btn-compact btn-toggle"
                  aria-pressed={viewMode === 'split'}
                  onClick={() => setViewMode('split')}
                >
                  Split + pattern map
                </button>
              </div>
            </div>

            {viewMode === 'grid' ? (
              <div className="image-grid-3">
                <CanvasFigure title="1. Clean photo" data={clean.data} width={clean.width} height={clean.height} />
                <CanvasFigure
                  title="2. With test stripes"
                  note={`(${safeU1}, ${safeV1}); (${safeU2}, ${safeV2})`}
                  data={result.noisy}
                  width={clean.width}
                  height={clean.height}
                />
                <CanvasFigure
                  title="3. Pattern map"
                  note="Bright dots = stripes"
                  data={result.spectrum}
                  width={clean.width}
                  height={clean.height}
                  mode="inferno"
                  autoScale
                />
                <CanvasFigure
                  title="4. Filter mask"
                  note={`width=${notchSigma.toFixed(1)}`}
                  data={result.mask}
                  width={clean.width}
                  height={clean.height}
                />
                <CanvasFigure
                  title="5. Simple blur"
                  note={`width=${blurSigma.toFixed(1)}`}
                  data={result.blurred}
                  width={clean.width}
                  height={clean.height}
                />
                <CanvasFigure
                  title="6. Cleaned photo"
                  note={`PSNR ${formatPsnr(result.metrics.notchFilter.psnrDb)}`}
                  data={result.restored}
                  width={clean.width}
                  height={clean.height}
                />
              </div>
            ) : (
              <div className="workbench-split">
                <div className="section-stack" style={{ gap: '0.75rem' }}>
                  <div className="btn-segmented" role="group" aria-label="Left comparison image">
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={splitLeft === 'noisy'}
                      onClick={() => setSplitLeft('noisy')}
                    >
                      Left: With stripes
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact btn-toggle"
                      aria-pressed={splitLeft === 'blurred'}
                      onClick={() => setSplitLeft('blurred')}
                    >
                      Left: Simple blur
                    </button>
                  </div>
                  <ComparisonViewer
                    leftLabel={splitLeft === 'noisy' ? 'With stripes' : 'Simple blur'}
                    leftData={splitLeft === 'noisy' ? result.noisy : result.blurred}
                    rightLabel="Cleaned photo"
                    rightData={result.restored}
                    width={clean.width}
                    height={clean.height}
                  />
                </div>
                <SpectrumCanvas
                  spectrum={result.spectrum}
                  filteredSpectrum={result.filteredSpectrum}
                  width={clean.width}
                  height={clean.height}
                  centers={result.centers}
                  sigma={notchSigma}
                  interactive={false}
                />
              </div>
            )}

            <div>
              <h3 className="panel-title" style={{ marginBottom: '0.6rem' }}>
                Quality scores
              </h3>
              <MetricsTable metrics={result.metrics} />
            </div>

            <div className="export-bar">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleDownloadExperimentCsv}
              >
                Save Scores (CSV)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  downloadArrayAsPng(result.noisy, clean.width, clean.height, '02_striped_photo.png', 'gray')
                }
              >
                Save Striped (PNG)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  downloadArrayAsPng(result.restored, clean.width, clean.height, '04_cleaned_photo.png', 'gray')
                }
              >
                Save Cleaned (PNG)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  downloadArrayAsPng(result.mask, clean.width, clean.height, '05_filter_mask.png', 'gray')
                }
              >
                Save Mask (PNG)
              </button>
            </div>
          </div>

          <div className="panel section-stack" style={{ gap: '1rem' }}>
            <SigmaChart
              sweep={result.sweep}
              activeSigma={notchSigma}
              onSelectSigma={(val) => setNotchSigma(val)}
            />

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Width</th>
                    <th scope="col">Clarity (PSNR)</th>
                    <th scope="col">Detail (SSIM)</th>
                  </tr>
                </thead>
                <tbody>
                  {result.sweep.map((row) => {
                    const isCurrent = Math.abs(row.sigma - notchSigma) < 0.05;
                    return (
                      <tr key={row.sigma} className={isCurrent ? 'row-highlight' : undefined}>
                        <td className="num">{row.sigma.toFixed(1)}</td>
                        <td className="num">{formatPsnr(row.psnrDb)}</td>
                        <td className="num">{formatSsim(row.ssim, 6)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="export-bar" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <button type="button" className="btn" onClick={handleDownloadSweepCsv}>
                Save Width Table (CSV)
              </button>
              <p className="panel-subtitle" style={{ margin: 0, maxWidth: '64ch' }}>
                Note: this test uses known stripe patterns. Real photos with unknown noise patterns can vary.
              </p>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
