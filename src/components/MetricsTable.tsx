import { memo } from 'react';
import { formatDelta, formatPsnr, formatSsim } from '../dsp/format';
import type { QualityMetrics } from '../dsp/types';

interface MetricsTableProps {
  metrics: {
    noCorrection: QualityMetrics;
    gaussianBlur: QualityMetrics;
    notchFilter: QualityMetrics;
  };
}

export const MetricsTable = memo(function MetricsTable({ metrics }: MetricsTableProps) {
  const base = metrics.noCorrection;
  const blur = metrics.gaussianBlur;
  const notch = metrics.notchFilter;

  const psnrVsBase = formatDelta(notch.psnrDb, base.psnrDb, ' dB', 2);
  const ssimVsBase = formatDelta(notch.ssim, base.ssim, '', 4);
  const psnrVsBlur = formatDelta(notch.psnrDb, blur.psnrDb, ' dB', 2);

  const describeComparison = (
    target: number,
    baseline: number,
    unit: string,
    decimals: number,
    baselineLabel: string,
  ): string => {
    if (Number.isNaN(target) || Number.isNaN(baseline)) {
      return `Comparison against ${baselineLabel} is not available`;
    }
    if (!Number.isFinite(target) && Number.isFinite(baseline)) {
      return `Higher (infinity) than ${baselineLabel}`;
    }
    if (Number.isFinite(target) && !Number.isFinite(baseline)) {
      return `Lower than ${baselineLabel}`;
    }
    if (!Number.isFinite(target) && !Number.isFinite(baseline)) {
      return `Equal to ${baselineLabel}`;
    }
    const diff = target - baseline;
    const threshold = Math.pow(10, -decimals) / 2;
    if (Math.abs(diff) < threshold) {
      return `Equal to ${baselineLabel}`;
    }
    const formatted = Math.abs(diff).toFixed(decimals);
    return diff > 0
      ? `${formatted}${unit} higher than ${baselineLabel}`
      : `${formatted}${unit} lower than ${baselineLabel}`;
  };

  const psnrBaseNote = describeComparison(notch.psnrDb, base.psnrDb, ' dB', 2, 'original photo');
  const ssimBaseNote = describeComparison(notch.ssim, base.ssim, '', 4, 'original photo');
  const psnrBlurNote = describeComparison(notch.psnrDb, blur.psnrDb, ' dB', 2, 'simple blur');

  const rows: ReadonlyArray<{
    label: string;
    data: QualityMetrics;
    highlight?: boolean;
    isBaseline?: boolean;
  }> = [
    { label: 'Original photo', data: base, isBaseline: true },
    { label: 'Simple blur', data: blur },
    { label: 'Line remover', data: notch, highlight: true },
  ];

  return (
    <div className="section-stack stack-md">
      <div className="kpi-grid" aria-label="Photo quality score summary">
        <div className="kpi-card kpi-card-primary">
          <span className="kpi-label">Clarity Score (PSNR)</span>
          <span className="kpi-value">{formatPsnr(notch.psnrDb)}</span>
          <span className={`kpi-delta ${psnrVsBase.className}`}>{psnrBaseNote}</span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Detail Match (SSIM)</span>
          <span className="kpi-value">{formatSsim(notch.ssim)}</span>
          <span className={`kpi-delta ${ssimVsBase.className}`}>{ssimBaseNote}</span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">Gain vs Simple Blur</span>
          <span className={`kpi-value ${psnrVsBlur.className}`}>{psnrVsBlur.text}</span>
          <span className="kpi-delta">
            {psnrBlurNote} (Simple blur: {formatPsnr(blur.psnrDb)})
          </span>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Method</th>
              <th scope="col">Clarity (PSNR)</th>
              <th scope="col">Change</th>
              <th scope="col">Detail (SSIM)</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const dPsnr = row.isBaseline
                ? { text: 'Baseline', className: '' }
                : formatDelta(row.data.psnrDb, base.psnrDb, ' dB', 2);
              const dSsim = row.isBaseline
                ? { text: 'Baseline', className: '' }
                : formatDelta(row.data.ssim, base.ssim, '', 4);

              return (
                <tr key={row.label} className={row.highlight ? 'row-highlight' : undefined}>
                  <td>
                    <strong>{row.label}</strong>
                  </td>
                  <td className="num">{formatPsnr(row.data.psnrDb)}</td>
                  <td className={`num ${dPsnr.className}`}>{dPsnr.text}</td>
                  <td className="num">{formatSsim(row.data.ssim)}</td>
                  <td className={`num ${dSsim.className}`}>{dSsim.text}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
});
