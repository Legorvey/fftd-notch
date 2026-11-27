// Fast precomputed-plan Float32 Radix-2 1D/2D FFT for real-time camera restoration.
// Kept strictly separate from src/dsp/fft.ts so Float64 Python golden parity is untouched.

export interface Fft32Plan {
  n: number;
  bitRev: Uint32Array;
  cosFwd: Float32Array;
  sinFwd: Float32Array;
  invN: number;
}

export interface Fft32Scratch {
  rowRe: Float32Array;
  rowIm: Float32Array;
  colRe: Float32Array;
  colIm: Float32Array;
}

const planCache = new Map<number, Fft32Plan>();

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export function getFft32Plan(n: number): Fft32Plan {
  if (!isPowerOfTwo(n)) {
    throw new Error(`Float32 FFT requires power-of-two length, got ${n}.`);
  }
  const cached = planCache.get(n);
  if (cached) return cached;

  const bits = Math.round(Math.log2(n));
  const bitRev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = n >> 1;
  const cosFwd = new Float32Array(half);
  const sinFwd = new Float32Array(half);
  const step = (-2 * Math.PI) / n;
  for (let k = 0; k < half; k++) {
    const angle = step * k;
    cosFwd[k] = Math.cos(angle);
    sinFwd[k] = Math.sin(angle);
  }

  const plan: Fft32Plan = { n, bitRev, cosFwd, sinFwd, invN: 1 / n };
  planCache.set(n, plan);
  return plan;
}

export function createFft32Scratch(width: number, height: number): Fft32Scratch {
  return {
    rowRe: new Float32Array(width),
    rowIm: new Float32Array(width),
    colRe: new Float32Array(height),
    colIm: new Float32Array(height),
  };
}

export function fft1d32(
  re: Float32Array,
  im: Float32Array,
  plan: Fft32Plan,
  inverse = false,
): void {
  const { n, bitRev, cosFwd, sinFwd, invN } = plan;
  if (n <= 1) return;

  for (let i = 0; i < n; i++) {
    const j = bitRev[i]!;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  const sinSign = inverse ? -1 : 1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const stride = n / len;
    for (let i = 0; i < n; i += len) {
      for (let j = 0; j < half; j++) {
        const twIdx = j * stride;
        const wRe = cosFwd[twIdx]!;
        const wIm = sinSign * sinFwd[twIdx]!;

        const idxA = i + j;
        const idxB = idxA + half;
        const uRe = re[idxA]!;
        const uIm = im[idxA]!;
        const bRe = re[idxB]!;
        const bIm = im[idxB]!;
        const vRe = bRe * wRe - bIm * wIm;
        const vIm = bRe * wIm + bIm * wRe;

        re[idxA] = uRe + vRe;
        im[idxA] = uIm + vIm;
        re[idxB] = uRe - vRe;
        im[idxB] = uIm - vIm;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! * invN;
      im[i] = im[i]! * invN;
    }
  }
}

export function fft2d32(
  re: Float32Array,
  im: Float32Array,
  width: number,
  height: number,
  scratch: Fft32Scratch,
  inverse = false,
): void {
  const planW = getFft32Plan(width);
  const planH = getFft32Plan(height);
  const { rowRe, rowIm, colRe, colIm } = scratch;

  for (let y = 0; y < height; y++) {
    const offset = y * width;
    for (let x = 0; x < width; x++) {
      rowRe[x] = re[offset + x]!;
      rowIm[x] = im[offset + x]!;
    }
    fft1d32(rowRe, rowIm, planW, inverse);
    for (let x = 0; x < width; x++) {
      re[offset + x] = rowRe[x]!;
      im[offset + x] = rowIm[x]!;
    }
  }

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      colRe[y] = re[idx]!;
      colIm[y] = im[idx]!;
    }
    fft1d32(colRe, colIm, planH, inverse);
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      re[idx] = colRe[y]!;
      im[idx] = colIm[y]!;
    }
  }
}

// For power-of-2 (even) dimensions, fftshift and ifftshift are identical quadrant swaps in-place.
export function fftShift2d32InPlace(data: Float32Array, width: number, height: number): void {
  const halfW = width >> 1;
  const halfH = height >> 1;
  for (let y = 0; y < halfH; y++) {
    const rowTop = y * width;
    const rowBot = (y + halfH) * width;
    for (let x = 0; x < halfW; x++) {
      const i00 = rowTop + x;
      const i11 = rowBot + x + halfW;
      const t0 = data[i00]!;
      data[i00] = data[i11]!;
      data[i11] = t0;

      const i01 = rowTop + x + halfW;
      const i10 = rowBot + x;
      const t1 = data[i01]!;
      data[i01] = data[i10]!;
      data[i10] = t1;
    }
  }
}

function reflectCoord(idx: number, size: number): number {
  if (size <= 1) return 0;
  let i = idx;
  while (i < 0 || i >= size) {
    if (i < 0) i = -i - 1;
    if (i >= size) i = 2 * size - 1 - i;
  }
  return i;
}

// Reflect-pad activeW x activeH luminance into power-of-2 fftW x fftH without Bluestein overhead.
export function padReflectToPow2(
  src: Float32Array,
  activeW: number,
  activeH: number,
  dst: Float32Array,
  fftW: number,
  fftH: number,
): void {
  if (activeW === fftW && activeH === fftH) {
    dst.set(src.subarray(0, activeW * activeH));
    return;
  }
  for (let y = 0; y < fftH; y++) {
    const sy = y < activeH ? y : reflectCoord(y, activeH);
    const srcRow = sy * activeW;
    const dstRow = y * fftW;
    for (let x = 0; x < activeW; x++) {
      dst[dstRow + x] = src[srcRow + x]!;
    }
    for (let x = activeW; x < fftW; x++) {
      dst[dstRow + x] = src[srcRow + reflectCoord(x, activeW)]!;
    }
  }
}

export function cropFromPow2(
  src: Float32Array,
  fftW: number,
  dst: Float32Array,
  activeW: number,
  activeH: number,
): void {
  if (activeW === fftW) {
    dst.set(src.subarray(0, activeW * activeH));
    return;
  }
  for (let y = 0; y < activeH; y++) {
    const srcRow = y * fftW;
    const dstRow = y * activeW;
    for (let x = 0; x < activeW; x++) {
      dst[dstRow + x] = src[srcRow + x]!;
    }
  }
}
