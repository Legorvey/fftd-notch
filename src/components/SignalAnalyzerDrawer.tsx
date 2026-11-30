import { useEffect, useId, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { drawUint8InfernoToCanvas } from '../dsp/colormap';
import { normalizedPeakToFftCoord } from '../dsp/live/notch32';
import type {
  ButterworthOrder,
  LiveDiagnostics,
  LiveFilterConfig,
  LiveMaxFps,
  LivePerfProfile,
  LiveResolution,
  NotchFilterType,
} from '../dsp/live/types';

export interface SignalAnalyzerProps {
  open: boolean;
  onClose: () => void;
  isDesktop: boolean;
  diagnostics: LiveDiagnostics | null;
  activeW: number;
  activeH: number;
  workerMs: number | null;
  fps: number | null;
  config: LiveFilterConfig;
  perfProfile: LivePerfProfile;
  includeSpatialSpectrum: boolean;
  canFreeze: boolean;
  onChangeNotchType: (type: NotchFilterType) => void;
  onChangeButterworthOrder: (order: ButterworthOrder) => void;
  onChangeNotchSigma: (sigma: number) => void;
  onChangeZThresh: (z: number) => void;
  onChangeWienerGain: (gain: number) => void;
  onChangeToneBoost: (boost: number) => void;
  onToggleLock: () => void;
  onChangeResolution: (res: LiveResolution) => void;
  onChangeMaxFps: (fps: LiveMaxFps) => void;
  onToggleSpatialSpectrum: (enabled: boolean) => void;
  onFreezeToLab: () => void;
}

function drawRadialProfile(
  canvas: HTMLCanvasElement,
  before: Float32Array | null,
  after: Float32Array | null,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = '#06080a';
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal reference lines
  ctx.strokeStyle = 'rgba(158, 170, 184, 0.16)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round((h * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  if (!before || before.length < 2) {
    ctx.fillStyle = '#9eaab8';
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('No spectrum data', w / 2, h / 2 + 4);
    return;
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < before.length; i++) {
    const b = before[i]!;
    if (b < lo) lo = b;
    if (b > hi) hi = b;
    if (after) {
      const a = after[i]!;
      if (a < lo) lo = a;
      if (a > hi) hi = a;
    }
  }
  if (!(hi > lo)) {
    lo = 0;
    hi = 1;
  }

  const padX = 8;
  const padY = 10;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const invSpan = 1 / (hi - lo);

  const trace = (arr: Float32Array, stroke: string, dashed: boolean) => {
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = dashed ? 1.4 : 2;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < arr.length; i++) {
      const x = padX + (i / (arr.length - 1)) * plotW;
      const y = padY + plotH - (arr[i]! - lo) * invSpan * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  };

  trace(before, '#9eaab8', true);
  if (after) {
    trace(after, '#f5a623', false);
  }
}

function AnalyzerBody({
  onClose,
  diagnostics,
  activeW,
  activeH,
  workerMs,
  fps,
  config,
  perfProfile,
  includeSpatialSpectrum,
  canFreeze,
  onChangeNotchType,
  onChangeButterworthOrder,
  onChangeNotchSigma,
  onChangeZThresh,
  onChangeWienerGain,
  onChangeToneBoost,
  onToggleLock,
  onChangeResolution,
  onChangeMaxFps,
  onToggleSpatialSpectrum,
  onFreezeToLab,
  isModal,
}: Omit<SignalAnalyzerProps, 'open' | 'isDesktop'> & { isModal: boolean }) {
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const radialCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sigmaId = useId();
  const zId = useId();
  const wienerId = useId();
  const toneId = useId();
  const spatialSpecId = useId();

  useEffect(() => {
    const specCanvas = spectrumCanvasRef.current;
    if (specCanvas && diagnostics?.spectrumBytes) {
      drawUint8InfernoToCanvas(
        specCanvas,
        diagnostics.spectrumBytes,
        diagnostics.fftW,
        diagnostics.fftH,
      );
      const ctx = specCanvas.getContext('2d');
      if (ctx) {
        const fftW = diagnostics.fftW;
        const fftH = diagnostics.fftH;
        const dcX = fftW >> 1;
        const dcY = fftH >> 1;
        const arm = Math.max(4, Math.round(Math.min(fftW, fftH) * 0.03));

        // Cyan DC reticle
        ctx.save();
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(dcX - arm, dcY);
        ctx.lineTo(dcX + arm, dcY);
        ctx.moveTo(dcX, dcY - arm);
        ctx.lineTo(dcX, dcY + arm);
        ctx.stroke();

        // Active / locked notch rings + conjugate pairs
        const radius = Math.max(4, config.notchSigma * 2.1);
        for (const peak of diagnostics.peaks) {
          const { x, y } = normalizedPeakToFftCoord(peak, activeW, activeH, fftW, fftH);
          const symX = (((2 * dcX - x) % fftW) + fftW) % fftW;
          const symY = (((2 * dcY - y) % fftH) + fftH) % fftH;

          ctx.strokeStyle = '#f5a623';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.stroke();

          if (symX !== x || symY !== y) {
            ctx.strokeStyle = '#fde68a';
            ctx.setLineDash([3, 2]);
            ctx.beginPath();
            ctx.arc(symX, symY, radius, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    const radialCanvas = radialCanvasRef.current;
    if (radialCanvas) {
      drawRadialProfile(
        radialCanvas,
        diagnostics?.radialBefore ?? null,
        diagnostics?.radialAfter ?? null,
      );
    }
  }, [diagnostics, activeW, activeH, config.notchSigma]);

  const isLocked = config.lockedPeaks !== null;
  const isFrequencyMode = config.preset === 'anti-moire';
  const showPlots = isFrequencyMode || includeSpatialSpectrum;

  const coordText =
    diagnostics?.dominantU !== null &&
    diagnostics?.dominantU !== undefined &&
    diagnostics?.dominantV !== null &&
    diagnostics?.dominantV !== undefined
      ? `(${diagnostics.dominantU >= 0 ? '+' : ''}${diagnostics.dominantU}, ${diagnostics.dominantV >= 0 ? '+' : ''}${diagnostics.dominantV})`
      : '--';

  const modeMetricLabel =
    config.preset === 'anti-moire'
      ? 'Strength'
      : config.preset === 'low-light'
        ? 'Noise Level'
        : config.preset === 'impulse'
          ? 'Fixed Dots'
          : 'Filter';

  const modeMetricValue =
    config.preset === 'anti-moire'
      ? diagnostics?.peakZScore !== null && diagnostics?.peakZScore !== undefined
        ? diagnostics.peakZScore.toFixed(1)
        : '--'
      : config.preset === 'low-light'
        ? diagnostics?.noiseVariance !== null && diagnostics?.noiseVariance !== undefined
          ? diagnostics.noiseVariance.toFixed(4)
          : '--'
        : config.preset === 'impulse'
          ? diagnostics?.impulsePercent !== null && diagnostics?.impulsePercent !== undefined
            ? `${diagnostics.impulsePercent.toFixed(1)}%`
            : '--'
          : 'Off';

  return (
    <div className="analyzer-body">
      <div className="analyzer-header">
        <div>
          {isModal ? (
            <Dialog.Title className="analyzer-title">Signal Analyzer</Dialog.Title>
          ) : (
            <h3 className="analyzer-title">Signal Analyzer</h3>
          )}
          {isModal ? (
            <Dialog.Description className="sr-only">
              Pattern map, energy graph, speed details, and filter settings.
            </Dialog.Description>
          ) : null}
        </div>
        <button
          type="button"
          className="btn btn-compact"
          onClick={onClose}
          aria-label="Close Signal Analyzer"
        >
          Close
        </button>
      </div>

      {/* Live tabular-nums readout strip */}
      <div className="analyzer-metrics" role="status" aria-live="off">
        <div className="analyzer-metric">
          <span className="analyzer-metric-label">Measured FPS</span>
          <span className="analyzer-metric-val">
            {fps !== null ? `${fps.toFixed(0)} fps` : '--'}
          </span>
        </div>
        <div className="analyzer-metric">
          <span className="analyzer-metric-label">FPS Cap</span>
          <span className="analyzer-metric-val">{perfProfile.maxFps} fps</span>
        </div>
        <div className="analyzer-metric">
          <span className="analyzer-metric-label">Worker Time</span>
          <span className="analyzer-metric-val">
            {workerMs !== null ? `${workerMs.toFixed(1)} ms` : '--'}
          </span>
        </div>
        {isFrequencyMode ? (
          <div className="analyzer-metric">
            <span className="analyzer-metric-label">Peak Offset</span>
            <span className="analyzer-metric-val">{coordText}</span>
          </div>
        ) : null}
        <div className="analyzer-metric">
          <span className="analyzer-metric-label">{modeMetricLabel}</span>
          <span className="analyzer-metric-val">{modeMetricValue}</span>
        </div>
      </div>

      {/* On-demand FFT toggle for spatial modes to save mobile battery */}
      {!isFrequencyMode ? (
        <label htmlFor={spatialSpecId} className="checkbox-row analyzer-check">
          <input
            id={spatialSpecId}
            type="checkbox"
            checked={includeSpatialSpectrum}
            onChange={(e) => onToggleSpatialSpectrum(e.target.checked)}
          />
          <span>Show 2D FFT spectrum &amp; radial energy (uses extra compute)</span>
        </label>
      ) : null}

      {/* 2D Spectrum + 1D Radial Profile */}
      {showPlots ? (
        <div className="analyzer-plots">
          <div className="analyzer-plot-card">
            <div className="analyzer-plot-head">
              <span>2D FFT Spectrum</span>
              <span className="mono-value">
                {diagnostics ? `${diagnostics.fftW}x${diagnostics.fftH}` : '--'}
              </span>
            </div>
            <div className="analyzer-spectrum-box">
              {diagnostics?.spectrumBytes ? (
                <canvas
                  ref={spectrumCanvasRef}
                  width={diagnostics.fftW}
                  height={diagnostics.fftH}
                  className="display-canvas"
                  role="img"
                  aria-label="Live 2D FFT spectrum"
                />
              ) : (
                <div className="analyzer-plot-empty">Waiting for photo</div>
              )}
            </div>
          </div>

          <div className="analyzer-plot-card">
            <div className="analyzer-plot-head">
              <span>Radial Energy</span>
              <span className="analyzer-plot-legend">
                <span className="legend-before">Before</span>
                <span className="legend-after">After</span>
              </span>
            </div>
            <canvas
              ref={radialCanvasRef}
              width={240}
              height={128}
              className="analyzer-radial-canvas"
              role="img"
              aria-label="Radial spectral energy before and after filtering"
            />
          </div>
        </div>
      ) : null}

      {/* Mode-specific DSP tuning controls */}
      {isFrequencyMode ? (
        <div className="analyzer-section">
          <div className="analyzer-row">
            <span className="analyzer-label">Notch Filter</span>
            <div className="btn-segmented" role="group" aria-label="Notch filter type">
              <button
                type="button"
                className="btn btn-compact btn-toggle"
                aria-pressed={config.notchType === 'gaussian'}
                onClick={() => onChangeNotchType('gaussian')}
              >
                Gaussian
              </button>
              <button
                type="button"
                className="btn btn-compact btn-toggle"
                aria-pressed={config.notchType === 'butterworth'}
                onClick={() => onChangeNotchType('butterworth')}
              >
                Butterworth
              </button>
            </div>
          </div>

          {config.notchType === 'butterworth' ? (
            <div className="analyzer-row">
              <span className="analyzer-label">Butterworth Order (n)</span>
              <div className="btn-segmented" role="group" aria-label="Butterworth sharpness order">
                {([1, 2, 4] as const).map((ord) => (
                  <button
                    key={ord}
                    type="button"
                    className="btn btn-compact btn-toggle"
                    aria-pressed={config.butterworthOrder === ord}
                    onClick={() => onChangeButterworthOrder(ord)}
                  >
                    n={ord}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={sigmaId} className="field-label">
              <span>Notch Width (σ)</span>
              <span className="mono-value">{config.notchSigma.toFixed(1)}</span>
            </label>
            <input
              id={sigmaId}
              type="range"
              min={0.5}
              max={5.0}
              step={0.1}
              value={config.notchSigma}
              onChange={(e) => onChangeNotchSigma(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="field">
            <label htmlFor={zId} className="field-label">
              <span>Peak Threshold (Z-score)</span>
              <span className="mono-value">{config.zThresh.toFixed(1)}</span>
            </label>
            <input
              id={zId}
              type="range"
              min={4.0}
              max={10.0}
              step={0.5}
              value={config.zThresh}
              onChange={(e) => onChangeZThresh(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <button
            type="button"
            className="btn btn-toggle"
            aria-pressed={isLocked}
            onClick={onToggleLock}
          >
            {isLocked ? 'Unlock Pattern' : 'Lock Current Pattern'}
          </button>

          {diagnostics && diagnostics.peaks.length === 0 && !isLocked ? (
            <p className="analyzer-note">
              No repeating line patterns found at limit {config.zThresh.toFixed(1)}.
            </p>
          ) : null}
        </div>
      ) : null}

      {config.preset === 'low-light' ? (
        <div className="analyzer-section">
          <div className="field">
            <label htmlFor={wienerId} className="field-label">
              <span>Adaptive Wiener Gain</span>
              <span className="mono-value">{config.wienerGain.toFixed(1)}x</span>
            </label>
            <input
              id={wienerId}
              type="range"
              min={0.4}
              max={3.5}
              step={0.1}
              value={config.wienerGain}
              onChange={(e) => onChangeWienerGain(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <div className="field">
            <label htmlFor={toneId} className="field-label">
              <span>Tone Lift</span>
              <span className="mono-value">{Math.round(config.toneBoost * 100)}%</span>
            </label>
            <input
              id={toneId}
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={config.toneBoost}
              onChange={(e) => onChangeToneBoost(Number(e.target.value))}
              className="range-input"
            />
          </div>

          <p className="analyzer-note">
            Reduces luminance/chroma grain with local Wiener filtering. Set Tone Lift to 0% for denoising only.
          </p>
        </div>
      ) : null}

      {config.preset === 'impulse' ? (
        <p className="analyzer-note">
          Applies a 3x3 Median filter across Y, Cb, and Cr to suppress isolated bright and dark speckles.
        </p>
      ) : null}

      {/* Device performance tuning persisted to localStorage */}
      <div className="analyzer-section">
        <div className="analyzer-row">
          <span className="analyzer-label">Live Quality</span>
          <div className="btn-segmented" role="group" aria-label="Live preview quality">
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={perfProfile.resolution === 128}
              onClick={() => onChangeResolution(128)}
            >
              Fast 128px
            </button>
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={perfProfile.resolution === 256}
              onClick={() => onChangeResolution(256)}
            >
              Balanced 256px
            </button>
          </div>
        </div>

        <div className="analyzer-row">
          <span className="analyzer-label">Speed Cap</span>
          <div className="btn-segmented" role="group" aria-label="Live frame rate limit">
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={perfProfile.maxFps === 15}
              onClick={() => onChangeMaxFps(15)}
            >
              15 FPS
            </button>
            <button
              type="button"
              className="btn btn-compact btn-toggle"
              aria-pressed={perfProfile.maxFps === 30}
              onClick={() => onChangeMaxFps(30)}
            >
              30 FPS
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        className="btn btn-primary analyzer-freeze-btn"
        disabled={!canFreeze}
        onClick={onFreezeToLab}
      >
        Analyze in Restoration Lab
      </button>
    </div>
  );
}

export function SignalAnalyzerDrawer(props: SignalAnalyzerProps) {
  const { open, onClose, isDesktop, ...rest } = props;
  if (!open) return null;

  if (isDesktop) {
    return (
      <aside className="analyzer-desktop-panel panel" aria-label="Signal Analyzer">
        <AnalyzerBody {...rest} onClose={onClose} isModal={false} />
      </aside>
    );
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="analyzer-backdrop" />
        <Dialog.Content className="analyzer-sheet" data-lenis-prevent>
          <AnalyzerBody {...rest} onClose={onClose} isModal />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
