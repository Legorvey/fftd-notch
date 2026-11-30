import { describe, expect, it } from 'vitest';
import { computePaddedFftSize, mapLiveSigmaToLab, peaksToLabCenters } from '../src/utils/handoff';

describe('Freeze-to-Lab handoff coordinate and sigma mapping', () => {
  it('maps normalized cycles to unpadded Lab bin coordinates for even and odd dimensions', () => {
    const centersEven = peaksToLabCenters(
      [
        { cyclesX: 24, cyclesY: 0, zScore: 10 },
        { cyclesX: 0, cyclesY: -30, zScore: 9 },
      ],
      512,
      512,
    );
    expect(centersEven).toEqual([
      { y: 256, x: 280 },
      { y: 226, x: 256 },
    ]);

    // Odd dimension 255x191 -> dcX=127, dcY=95
    const centersOdd = peaksToLabCenters(
      [{ cyclesX: 12.4, cyclesY: -8.6, zScore: 8 }],
      255,
      191,
    );
    expect(centersOdd).toEqual([{ y: 86, x: 139 }]);
  });

  it('deduplicates conjugate-symmetric pairs and ignores DC or non-finite peaks', () => {
    const centers = peaksToLabCenters(
      [
        { cyclesX: 0, cyclesY: 0, zScore: 20 },
        { cyclesX: Number.NaN, cyclesY: 10, zScore: 12 },
        { cyclesX: 18, cyclesY: -12, zScore: 11 },
        { cyclesX: -18, cyclesY: 12, zScore: 10 },
      ],
      256,
      192,
    );
    expect(centers).toEqual([{ y: 84, x: 146 }]);
  });

  it('returns empty centers for empty input or invalid dimensions', () => {
    expect(peaksToLabCenters([], 256, 256)).toEqual([]);
    expect(peaksToLabCenters([{ cyclesX: 10, cyclesY: 10, zScore: 8 }], 2, 2)).toEqual([]);
  });

  it('scales live padded-FFT sigma to unpadded Lab sigma and clamps to [0.3, 5.0]', () => {
    // 256x192 active padded to 256x256 -> ratio = sqrt((256/256) * (192/256)) = sqrt(0.75) ~= 0.866
    expect(mapLiveSigmaToLab(1.5, 256, 192, 256, 256)).toBe(1.3);
    expect(mapLiveSigmaToLab(0.1, 256, 256, 256, 256)).toBe(0.3);
    expect(mapLiveSigmaToLab(12.0, 256, 256, 256, 256)).toBe(5.0);
    expect(mapLiveSigmaToLab(Number.NaN, 256, 256, 256, 256)).toBe(1.0);
  });

  it('computes padded FFT fallback dimensions using actual active dimensions and nextPowerOfTwo', () => {
    expect(computePaddedFftSize(256, 192, 256)).toEqual({ width: 256, height: 256 });
    expect(computePaddedFftSize(256, 128, 256)).toEqual({ width: 256, height: 128 });
    expect(computePaddedFftSize(640, 480, 1024)).toEqual({ width: 1024, height: 512 });
    expect(computePaddedFftSize(1200, 900, 1024)).toEqual({ width: 1024, height: 1024 });
  });
});
