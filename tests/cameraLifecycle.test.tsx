import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { CameraSimulationTab } from '../src/components/CameraSimulationTab';
import { PhotoCleanerWorkspace } from '../src/components/PhotoCleanerWorkspace';
import { RestorationLabTab } from '../src/components/RestorationLabTab';
import { classifyCameraError, requestCameraStream } from '../src/utils/camera';
import * as imageLoader from '../src/utils/imageLoader';
import { LiveCameraClient } from '../src/workers/liveCameraClient';

function mockReadyVideoProps(readyState = 4, width = 640, height = 480) {
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => readyState,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
    configurable: true,
    get: () => height,
  });
}

function makeTrack(label = 'Test Camera') {
  const listeners = new Map<string, Set<() => void>>();
  return {
    label,
    readyState: 'live' as MediaStreamTrackState,
    stop: vi.fn(),
    addEventListener: (ev: string, fn: () => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: () => void) => {
      listeners.get(ev)?.delete(fn);
    },
    emit: (ev: string) => {
      for (const fn of listeners.get(ev) ?? []) fn();
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  mockReadyVideoProps();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Camera error classification and constraint fallback', () => {
  it('classifies all DOMException camera failure types with actionable messages and technical details', () => {
    const cases = [
      { err: new DOMException('Denied', 'NotAllowedError'), code: 'NotAllowedError', match: /permission denied/i },
      { err: new DOMException('In use', 'NotReadableError'), code: 'NotReadableError', match: /busy or unreadable/i },
      { err: new DOMException('None', 'NotFoundError'), code: 'NotFoundError', match: /No camera found/i },
      {
        err: Object.assign(new DOMException('Bad constraint', 'OverconstrainedError'), { constraint: 'facingMode' }),
        code: 'OverconstrainedError',
        match: /Unsupported camera settings/i,
      },
      { err: new DOMException('Aborted', 'AbortError'), code: 'AbortError', match: /interrupted/i },
      { err: new DOMException('Blocked', 'SecurityError'), code: 'SecurityError', match: /security policy/i },
      { err: new Error('Weird driver fault'), code: 'UnexpectedError', match: /failed to start/i },
    ];

    for (const c of cases) {
      const info = classifyCameraError(c.err, 'en');
      expect(info.code).toBe(c.code);
      expect(info.title).toMatch(c.match);
      expect(info.technical.name).toBeTruthy();
      expect(info.technical.message).toBeTruthy();
    }
    const over = classifyCameraError(cases[3]!.err, 'en');
    expect(over.technical.constraint).toBe('facingMode');
  });

  it('falls back from OverconstrainedError to basic { video: true } constraints', async () => {
    const fakeStream = { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
    const getUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new DOMException('No match', 'OverconstrainedError'), { constraint: 'facingMode' }),
      )
      .mockResolvedValueOnce(fakeStream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });

    const res = await requestCameraStream({ facingMode: 'environment', idealWidth: 1024, idealHeight: 768 });
    expect(res.usedFallback).toBe(true);
    expect(res.stream).toBe(fakeStream);
    expect(getUserMediaMock).toHaveBeenNthCalledWith(2, { video: true, audio: false });
  });
});

describe('Camera lifecycle races & track ended handling', () => {
  it('stops stream if video.play() resolves after PhotoCleanerWorkspace becomes inactive', async () => {
    const track = makeTrack();
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    let resolvePlay: (() => void) | undefined;
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePlay = resolve;
          }),
      ),
    });

    const { rerender } = render(<PhotoCleanerWorkspace isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));

    await waitFor(() => expect(resolvePlay).toBeDefined());
    rerender(<PhotoCleanerWorkspace isActive={false} />);
    await act(async () => {
      resolvePlay?.();
    });

    await waitFor(() => expect(track.stop).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Stop Camera' })).not.toBeInTheDocument();
  });

  it('stops stream if video.play() resolves after CameraSimulationTab becomes inactive', async () => {
    const track = makeTrack();
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    let resolvePlay: (() => void) | undefined;
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePlay = resolve;
          }),
      ),
    });

    const { rerender } = render(<CameraSimulationTab isActive />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Aktifkan kamera' })[0]!);

    await waitFor(() => expect(resolvePlay).toBeDefined());
    rerender(<CameraSimulationTab isActive={false} />);
    await act(async () => {
      resolvePlay?.();
    });

    await waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it('stops stale delayed permission stream without stopping a newer valid stream', async () => {
    const staleTrack = makeTrack('Stale');
    const freshTrack = makeTrack('Fresh');
    let resolveFirst: ((s: MediaStream) => void) | undefined;

    const getUserMediaMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        getTracks: () => [freshTrack],
        getVideoTracks: () => [freshTrack],
      } as unknown as MediaStream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });

    const { rerender } = render(<PhotoCleanerWorkspace isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));

    // Cancel first request by switching away, then return and start a fresh camera request.
    rerender(<PhotoCleanerWorkspace isActive={false} />);
    rerender(<PhotoCleanerWorkspace isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Stop Camera' })).toBeInTheDocument();
    });

    await act(async () => {
      resolveFirst?.({
        getTracks: () => [staleTrack],
        getVideoTracks: () => [staleTrack],
      } as unknown as MediaStream);
    });

    await waitFor(() => expect(staleTrack.stop).toHaveBeenCalledTimes(1));
    expect(freshTrack.stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop Camera' })).toBeInTheDocument();
  });

  it('transitions to failed without auto-restart when an active camera track ends', async () => {
    const track = makeTrack('USB Cam');
    const getUserMediaMock = vi.fn().mockResolvedValue({
      getTracks: () => [track],
      getVideoTracks: () => [track],
    } as unknown as MediaStream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });

    render(<PhotoCleanerWorkspace isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop Camera' })).toBeInTheDocument());

    act(() => {
      track.emit('ended');
    });

    expect(await screen.findByText(/Camera disconnected/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry Camera' })).toBeInTheDocument();
    // Must not auto-restart without user click.
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
  });
});

describe('Upload/capture cancellation, spatial spectrum, peak reset, and handoff provenance', () => {
  it('invalidates pending upload when workspace becomes inactive and drops stale capture results', async () => {
    vi.stubGlobal('Worker', undefined);
    let resolveUpload: ((v: imageLoader.LoadedRgbaImageResult) => void) | undefined;
    vi.spyOn(imageLoader, 'loadRgbaImageFromFile').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const { rerender, container } = render(<PhotoCleanerWorkspace isActive />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(32)], 'sample.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(resolveUpload).toBeDefined());
    rerender(<PhotoCleanerWorkspace isActive={false} />);

    await act(async () => {
      resolveUpload?.({
        width: 16,
        height: 16,
        rgba: new Uint8ClampedArray(16 * 16 * 4),
        name: 'sample.png',
        originalWidth: 16,
        originalHeight: 16,
        wasResized: false,
      });
    });

    // Should not show Save PNG (still state) because upload was invalidated.
    expect(screen.queryByRole('button', { name: 'Save PNG' })).not.toBeInTheDocument();

    // Also verify LiveCameraClient.processCapture rejects when disposed mid-flight.
    const client = new LiveCameraClient();
    const capPromise = client.processCapture({
      width: 16,
      height: 16,
      rgbaBuffer: new Uint8ClampedArray(16 * 16 * 4).buffer,
      config: {
        preset: 'low-light',
        notchType: 'gaussian',
        butterworthOrder: 2,
        notchSigma: 1.5,
        zThresh: 5.5,
        wienerGain: 1.4,
        toneBoost: 0.5,
        lockedPeaks: null,
      },
    });
    client.dispose();
    await expect(capPromise).rejects.toThrow(/stopped/i);
  });

  it('reprocesses still photo when Spatial Spectrum toggle is enabled in Analyzer and resets peaks on preset switch', async () => {
    vi.stubGlobal('Worker', undefined);
    const w = 32;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = Math.round(128 + 40 * Math.sin((2 * Math.PI * 10 * x) / w));
        const o = (y * w + x) * 4;
        rgba[o] = v;
        rgba[o + 1] = v;
        rgba[o + 2] = v;
        rgba[o + 3] = 255;
      }
    }
    vi.spyOn(imageLoader, 'loadRgbaImageFromFile').mockResolvedValue({
      width: w,
      height: h,
      rgba,
      name: 'moire.png',
      originalWidth: w,
      originalHeight: h,
      wasResized: false,
    });

    const { container } = render(<PhotoCleanerWorkspace isActive />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array(8)], 'moire.png', { type: 'image/png' })] },
    });

    expect(await screen.findByRole('button', { name: 'Save PNG' })).toBeInTheDocument();

    // Open Analyzer while in Low Light mode, then enable Spatial Spectrum.
    fireEvent.click(screen.getByRole('button', { name: 'Analyzer' }));
    const checkbox = await screen.findByLabelText(/Show 2D FFT spectrum/i);
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'Live 2D FFT spectrum' })).toBeInTheDocument();
    });

    // Close modal Analyzer drawer (mobile viewport in jsdom) before clicking background preset buttons.
    fireEvent.click(screen.getByRole('button', { name: 'Close Signal Analyzer' }));

    // Switch to Anti-Moiré, then back to Low Light -> stale peaks must be reset.
    fireEvent.click(screen.getByRole('button', { name: 'Anti-Moiré' }));
    fireEvent.click(screen.getByRole('button', { name: 'Low Light' }));
    await waitFor(() => {
      expect(screen.queryByText(/pattern/i)).not.toBeInTheDocument();
    });
  });

  it('preserves immutable transferredPeakCount provenance and uses status-banner-warning on handoff confirmation', async () => {
    const firstReq = {
      id: 1,
      image: {
        width: 16,
        height: 16,
        data: new Float64Array(256).fill(0.5),
        name: 'first.png',
        originalWidth: 16,
        originalHeight: 16,
        wasResized: false,
      },
      centers: [{ y: 8, x: 12 }],
      suggestedNotchSigma: 1.2,
      provenance: {
        sourceWorkspace: 'cleaner' as const,
        sourceKind: 'captured-still' as const,
        sourcePreset: 'anti-moire' as const,
        notchType: 'gaussian' as const,
        transferredPeakCount: 1,
      },
    };

    const { rerender } = render(<RestorationLabTab isActive labHandoffRequest={firstReq} />);
    expect(await screen.findByText(/1 puncak frekuensi dari Photo Cleaner/i)).toBeInTheDocument();

    // Remove the active notch center in Lab -> provenance text must still report 1 puncak!
    fireEvent.click(await screen.findByRole('button', { name: /Hapus semua \(1\)/i }));
    expect(screen.getByText(/1 puncak frekuensi dari Photo Cleaner/i)).toBeInTheDocument();

    const secondReq = {
      ...firstReq,
      id: 2,
      image: { ...firstReq.image, name: 'second.png' },
    };
    rerender(<RestorationLabTab isActive labHandoffRequest={secondReq} />);
    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveClass('status-banner-warning');
  });

  it('preserves workspace state across Lab <-> Cleaner switches and stops active camera tracks', async () => {
    const track = makeTrack();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [track],
          getVideoTracks: () => [track],
        }),
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });

    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: 'Eksperimen Sinusoid' }));
    const u1 = (await screen.findByLabelText(/Frekuensi u1/i)) as HTMLInputElement;
    fireEvent.change(u1, { target: { value: '36' } });

    fireEvent.click(screen.getByRole('button', { name: 'Photo Cleaner' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start Camera' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop Camera' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Restoration Lab' }));
    await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText(/Frekuensi u1/i) as HTMLInputElement).value).toBe('36');
  });
});
