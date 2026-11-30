import { nextPowerOfTwo } from '../dsp/live/fft32';
import { symmetricCenter } from '../dsp/notch';
import type { Point2D } from '../dsp/types';
import type { ButterworthOrder, LivePreset, NormalizedPeak, NotchFilterType } from '../dsp/live/types';
import type { LoadedImageResult } from './imageLoader';

export interface LabHandoffProvenance {
  sourceWorkspace: 'cleaner';
  sourceKind: 'live-frame' | 'captured-still' | 'uploaded-photo';
  sourcePreset: LivePreset;
  notchType?: NotchFilterType;
  butterworthOrder?: ButterworthOrder;
  liveNotchSigma?: number;
  liveFftSize?: { width: number; height: number };
  peaksLocked?: boolean;
  transferredPeakCount?: number;
}

export function computePaddedFftSize(
  activeW: number,
  activeH: number,
  maxPow2 = 1024,
): { width: number; height: number } {
  const safeW = Math.max(8, Math.round(Number.isFinite(activeW) ? activeW : 8));
  const safeH = Math.max(8, Math.round(Number.isFinite(activeH) ? activeH : 8));
  return {
    width: Math.min(maxPow2, nextPowerOfTwo(safeW)),
    height: Math.min(maxPow2, nextPowerOfTwo(safeH)),
  };
}

export interface LabHandoffData {
  image: LoadedImageResult;
  centers: Point2D[];
  suggestedNotchSigma: number | null;
  provenance: LabHandoffProvenance;
}

export interface LabHandoffRequest extends LabHandoffData {
  id: number;
}

/**
 * Convert resolution-invariant live spectral peaks (measured in cycles across active image)
 * into unpadded Restoration Lab frequency bin coordinates, excluding DC and deduplicating
 * conjugate-symmetric pairs.
 */
export function peaksToLabCenters(
  peaks: readonly NormalizedPeak[],
  width: number,
  height: number,
): Point2D[] {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 4 || height < 4) {
    return [];
  }

  const dcX = Math.floor(width / 2);
  const dcY = Math.floor(height / 2);
  const seen = new Set<string>();
  const centers: Point2D[] = [];

  for (const peak of peaks) {
    if (!Number.isFinite(peak.cyclesX) || !Number.isFinite(peak.cyclesY)) continue;

    const x = (((dcX + Math.round(peak.cyclesX)) % width) + width) % width;
    const y = (((dcY + Math.round(peak.cyclesY)) % height) + height) % height;

    if (x === dcX && y === dcY) continue;

    const pt: Point2D = { y, x };
    const sym = symmetricCenter(width, height, pt);
    const key = `${pt.y},${pt.x}`;
    const symKey = `${sym.y},${sym.x}`;
    if (seen.has(key) || seen.has(symKey)) continue;

    seen.add(key);
    seen.add(symKey);
    centers.push(pt);
  }

  return centers;
}

/**
 * Map a live padded-FFT notch sigma to an approximate starting sigma in the unpadded
 * Restoration Lab spectrum, clamped to the Lab slider bounds [0.3, 5.0].
 */
export function mapLiveSigmaToLab(
  liveSigma: number,
  activeW: number,
  activeH: number,
  fftW: number,
  fftH: number,
): number {
  if (!Number.isFinite(liveSigma) || liveSigma <= 0) return 1.0;

  let scaled = liveSigma;
  if (
    Number.isFinite(activeW) &&
    Number.isFinite(activeH) &&
    Number.isFinite(fftW) &&
    Number.isFinite(fftH) &&
    activeW > 0 &&
    activeH > 0 &&
    fftW > 0 &&
    fftH > 0
  ) {
    const ratio = Math.sqrt((activeW / fftW) * (activeH / fftH));
    scaled = liveSigma * ratio;
  }

  const clamped = Math.min(5.0, Math.max(0.3, scaled));
  return Math.round(clamped * 10) / 10;
}
