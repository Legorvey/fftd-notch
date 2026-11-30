import type { LiveFilterConfig, LiveWorkerResponse } from '../dsp/live/types';

type FrameCallback = (res: Extract<LiveWorkerResponse, { type: 'frameResult' }>) => void;
type ErrorCallback = (message: string) => void;

export class LiveCameraClient {
  private worker: Worker | null = null;
  private workerUnavailable = false;
  private frameInFlight = false;
  private generation = 0;
  private nextFrameId = 1;
  private nextCaptureId = 1;
  private onFrame: FrameCallback | null = null;
  private onError: ErrorCallback | null = null;
  private pendingCaptures = new Map<
    number,
    {
      resolve: (res: Extract<LiveWorkerResponse, { type: 'captureResult' }>) => void;
      reject: (err: Error) => void;
    }
  >();

  setHandlers(onFrame: FrameCallback, onError: ErrorCallback): void {
    this.onFrame = onFrame;
    this.onError = onError;
  }

  isBusy(): boolean {
    return this.frameInFlight || this.pendingCaptures.size > 0;
  }

  private rejectAllCaptures(err: Error): void {
    for (const pending of this.pendingCaptures.values()) {
      pending.reject(err);
    }
    this.pendingCaptures.clear();
  }

  private getWorker(): Worker | null {
    if (this.workerUnavailable || typeof Worker === 'undefined') return null;
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./liveCamera.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch {
        this.workerUnavailable = true;
        return null;
      }

      const workerGen = this.generation;
      const worker = this.worker;

      worker.onmessage = (event: MessageEvent<LiveWorkerResponse>) => {
        if (workerGen !== this.generation || worker !== this.worker) return;
        const res = event.data;
        if (res.type === 'frameResult') {
          this.frameInFlight = false;
          this.onFrame?.(res);
        } else if (res.type === 'captureResult') {
          const pending = this.pendingCaptures.get(res.captureId);
          if (pending) {
            this.pendingCaptures.delete(res.captureId);
            pending.resolve(res);
          }
        } else if (res.type === 'error') {
          this.frameInFlight = false;
          if (this.pendingCaptures.size > 0) {
            this.rejectAllCaptures(new Error(res.message));
          } else {
            this.onError?.(res.message);
          }
        }
      };

      worker.onerror = (event) => {
        if (workerGen !== this.generation || worker !== this.worker) return;
        this.frameInFlight = false;
        const msg = event.message || 'Live camera worker crashed.';
        this.rejectAllCaptures(new Error(msg));
        this.onError?.(msg);
        this.dispose();
      };
    }
    return this.worker;
  }

  // Drop-frame guard: returns false immediately if the worker is busy.
  submitFrame(params: {
    activeW: number;
    activeH: number;
    rgbaBuffer: ArrayBuffer;
    config: LiveFilterConfig;
    wantDiagnostics: boolean;
    includeSpatialSpectrum: boolean;
  }): boolean {
    if (this.frameInFlight || this.pendingCaptures.size > 0) return false;
    const worker = this.getWorker();
    const frameId = this.nextFrameId++;
    this.frameInFlight = true;

    if (!worker) {
      const gen = this.generation;
      void import('./liveCameraProcessor').then(({ LiveCameraEngine }) => {
        if (gen !== this.generation) return;
        const fallback = new LiveCameraEngine();
        const res = fallback.handleRequest({ type: 'processFrame', frameId, ...params });
        this.frameInFlight = false;
        if (gen !== this.generation) return;
        if (res?.type === 'frameResult') this.onFrame?.(res);
        else if (res?.type === 'error') this.onError?.(res.message);
      });
      return true;
    }

    try {
      worker.postMessage(
        {
          type: 'processFrame',
          frameId,
          ...params,
        },
        [params.rgbaBuffer],
      );
      return true;
    } catch {
      this.frameInFlight = false;
      return false;
    }
  }

  async processCapture(params: {
    width: number;
    height: number;
    rgbaBuffer: ArrayBuffer;
    config: LiveFilterConfig;
    includeSpatialSpectrum?: boolean;
  }): Promise<Extract<LiveWorkerResponse, { type: 'captureResult' }>> {
    const captureId = this.nextCaptureId++;
    const gen = this.generation;
    const worker = this.getWorker();
    if (!worker) {
      const { LiveCameraEngine } = await import('./liveCameraProcessor');
      if (gen !== this.generation) {
        throw new Error('Live worker stopped.');
      }
      const fallback = new LiveCameraEngine();
      const res = fallback.handleRequest({ type: 'processCapture', captureId, ...params });
      if (gen !== this.generation) {
        throw new Error('Live worker stopped.');
      }
      if (res?.type === 'captureResult') return res;
      throw new Error(res?.type === 'error' ? res.message : 'Capture processing failed.');
    }

    return new Promise((resolve, reject) => {
      this.pendingCaptures.set(captureId, { resolve, reject });
      try {
        worker.postMessage(
          {
            type: 'processCapture',
            captureId,
            ...params,
          },
          [params.rgbaBuffer],
        );
      } catch {
        this.pendingCaptures.delete(captureId);
        reject(new Error('Failed to send capture buffer to live worker.'));
      }
    });
  }

  resetTracker(): void {
    this.worker?.postMessage({ type: 'resetTracker' });
  }

  dispose(): void {
    this.generation++;
    this.frameInFlight = false;
    this.rejectAllCaptures(new Error('Live worker stopped.'));
    if (this.worker) {
      this.worker.postMessage({ type: 'release' });
      this.worker.terminate();
      this.worker = null;
    }
  }
}
