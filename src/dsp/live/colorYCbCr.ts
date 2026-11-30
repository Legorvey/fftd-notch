// Full-range BT.601 RGB <-> YCbCr conversion for zero-overhead color preservation.
// Only the luminance (Y) channel is filtered; original Cb/Cr chroma is recombined in-place.

const INV_255 = 1 / 255;
const KB_SCALE = 0.5643340858; // 1 / (2 * (1 - 0.114))
const KR_SCALE = 0.7132667618; // 1 / (2 * (1 - 0.299))

export function extractYCbCrFromRGBA(
  rgba: Uint8ClampedArray,
  pixelCount: number,
  yOut: Float32Array,
  cbOut: Float32Array,
  crOut: Float32Array,
): void {
  for (let i = 0; i < pixelCount; i++) {
    const o = i << 2;
    const r = rgba[o]! * INV_255;
    const g = rgba[o + 1]! * INV_255;
    const b = rgba[o + 2]! * INV_255;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    yOut[i] = y;
    cbOut[i] = (b - y) * KB_SCALE;
    crOut[i] = (r - y) * KR_SCALE;
  }
}

export function recombineYCbCrToRGBA(
  yIn: Float32Array,
  cbIn: Float32Array,
  crIn: Float32Array,
  pixelCount: number,
  rgbaOut: Uint8ClampedArray,
): void {
  for (let i = 0; i < pixelCount; i++) {
    const y = yIn[i]!;
    const cb = cbIn[i]!;
    const cr = crIn[i]!;

    let r = y + 1.402 * cr;
    let g = y - 0.3441362862 * cb - 0.7141362862 * cr;
    let b = y + 1.772 * cb;

    r = r < 0 ? 0 : r > 1 ? 1 : r;
    g = g < 0 ? 0 : g > 1 ? 1 : g;
    b = b < 0 ? 0 : b > 1 ? 1 : b;

    const o = i << 2;
    rgbaOut[o] = Math.round(r * 255);
    rgbaOut[o + 1] = Math.round(g * 255);
    rgbaOut[o + 2] = Math.round(b * 255);
    rgbaOut[o + 3] = 255;
  }
}
