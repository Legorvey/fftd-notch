import '@testing-library/jest-dom/vitest';

// ponytail: Node 25+ exposes an experimental global localStorage without --localstorage-file
// that shadows jsdom's Storage. Provide an in-memory shim only when clear() is unavailable.
if (typeof window !== 'undefined' && typeof window.localStorage?.clear !== 'function') {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
}

if (typeof HTMLCanvasElement !== 'undefined') {
  const noop = () => {};
  const mockCtx = {
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
    }),
    putImageData: noop,
    drawImage: noop,
    clearRect: noop,
    fillRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    stroke: noop,
    closePath: noop,
    save: noop,
    restore: noop,
    setLineDash: noop,
    fillText: noop,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
  };
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => mockCtx,
  });
}

if (typeof globalThis.ImageData === 'undefined') {
  class ImageDataShim {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
    constructor(data: Uint8ClampedArray | number, widthOrHeight: number, maybeHeight?: number) {
      if (typeof data === 'number') {
        this.width = data;
        this.height = widthOrHeight;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
      } else {
        this.data = data;
        this.width = widthOrHeight;
        this.height = maybeHeight ?? Math.floor(data.length / (4 * Math.max(1, widthOrHeight)));
      }
    }
  }
  Object.defineProperty(globalThis, 'ImageData', {
    configurable: true,
    value: ImageDataShim,
  });
}
