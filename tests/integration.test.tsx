import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';
import { PhotoCleanerWorkspace } from '../src/components/PhotoCleanerWorkspace';
import { RestorationLabTab } from '../src/components/RestorationLabTab';
import { loadRgbaImageFromFile } from '../src/utils/imageLoader';
import { LAST_WORKSPACE_STORAGE_KEY } from '../src/utils/navigation';
import { LiveCameraClient } from '../src/workers/liveCameraClient';

function setPathname(path: string) {
  window.history.replaceState(null, '', path);
}

beforeEach(() => {
  window.localStorage.clear();
  setPathname('/');
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  setPathname('/');
  delete document.documentElement.dataset.theme;
});

describe('Unified workspace navigation and routing', () => {
  it('opens Restoration Lab by default on / when storage is empty', () => {
    render(<App />);
    const labBtn = screen.getByRole('button', { name: 'Restoration Lab' });
    const cleanerBtn = screen.getByRole('button', { name: 'Photo Cleaner' });
    expect(labBtn).toHaveAttribute('aria-current', 'page');
    expect(cleanerBtn).not.toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByRole('heading', { name: 'Pisahkan gangguan. Temukan kembali detail.' }),
    ).toBeInTheDocument();
  });

  it('respects explicit /cleaner URL over stored lab preference and vice versa', async () => {
    window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, 'lab');
    setPathname('/cleaner');
    render(<App />);
    expect(screen.getByRole('button', { name: 'Photo Cleaner' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await screen.findByRole('button', { name: 'Start Camera' })).toBeInTheDocument();
    cleanup();

    window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, 'cleaner');
    setPathname('/lab');
    render(<App />);
    expect(screen.getByRole('button', { name: 'Restoration Lab' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('persists workspace switches, updates URL, supports popstate, and never auto-requests camera', async () => {
    const getUserMediaSpy = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaSpy },
    });

    render(<App />);
    const cleanerBtn = screen.getByRole('button', { name: 'Photo Cleaner' });
    fireEvent.click(cleanerBtn);

    expect(window.location.pathname).toBe('/cleaner');
    expect(window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY)).toBe('cleaner');
    expect(await screen.findByRole('button', { name: 'Start Camera' })).toBeInTheDocument();
    expect(getUserMediaSpy).not.toHaveBeenCalled();

    // Simulate browser Back to /lab via popstate
    act(() => {
      window.history.replaceState({ workspace: 'lab' }, '', '/lab');
      window.dispatchEvent(new PopStateEvent('popstate', { state: { workspace: 'lab' } }));
    });

    expect(screen.getByRole('button', { name: 'Restoration Lab' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('falls back gracefully when localStorage throws SecurityError', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    render(<App />);
    expect(screen.getByRole('button', { name: 'Restoration Lab' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Photo Cleaner' }));
    expect(screen.getByRole('button', { name: 'Photo Cleaner' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('Photo Cleaner presets, image safety, and camera lifecycle', () => {
  it('defaults to Low Light preset and switches modes cleanly', () => {
    render(<PhotoCleanerWorkspace isActive />);

    const lowLight = screen.getByRole('button', { name: 'Low Light' });
    const antiMoire = screen.getByRole('button', { name: 'Anti-Moiré' });
    const despeckle = screen.getByRole('button', { name: 'Despeckle' });
    const original = screen.getByRole('button', { name: 'Original' });

    expect(lowLight).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(antiMoire);
    expect(antiMoire).toHaveAttribute('aria-pressed', 'true');
    expect(lowLight).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(despeckle);
    expect(despeckle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(original);
    expect(original).toHaveAttribute('aria-pressed', 'true');
  });

  it('rejects empty, unsupported, and oversized-dimension uploads in shared RGBA loader', async () => {
    const withArrayBuffer = (bytes: Uint8Array, name: string, type: string) => {
      const file = new File([bytes.buffer as ArrayBuffer], name, { type });
      if (typeof Blob !== 'undefined' && typeof Blob.prototype.arrayBuffer !== 'function') {
        Object.defineProperty(file, 'slice', {
          value: (start = 0, end = bytes.length) => ({
            arrayBuffer: async () => bytes.slice(start, end).buffer,
          }),
        });
      }
      return file;
    };

    const emptyFile = new File([], 'empty.png', { type: 'image/png' });
    await expect(loadRgbaImageFromFile(emptyFile)).rejects.toThrow(/kosong/i);

    const badFile = withArrayBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 'fake.png', 'image/png');
    await expect(loadRgbaImageFromFile(badFile)).rejects.toThrow(/tidak didukung/i);

    // Valid PNG header claiming 9000x9000 dimensions (> MAX_DECODE_DIMENSION 8192)
    const bigPng = new Uint8Array(24);
    bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(bigPng.buffer);
    view.setUint32(16, 9000, false);
    view.setUint32(20, 9000, false);
    const bigFile = withArrayBuffer(bigPng, 'huge.png', 'image/png');
    await expect(loadRgbaImageFromFile(bigFile)).rejects.toThrow(/melebihi batas aman/i);
  });

  it('handles denied camera permission and stops active tracks when workspace becomes inactive', async () => {
    const stopMock = vi.fn();
    const mockTrack = { stop: stopMock, readyState: 'live', label: 'Mock Cam' };
    const getUserMediaMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'))
      .mockResolvedValueOnce({
        getTracks: () => [mockTrack],
        getVideoTracks: () => [mockTrack],
      });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get: () => 4,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
      configurable: true,
      get: () => 640,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
      configurable: true,
      get: () => 480,
    });

    const { rerender } = render(<PhotoCleanerWorkspace isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));
    expect(await screen.findByText(/Camera permission denied/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry Camera' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Stop Camera' })).toBeInTheDocument();
    });

    rerender(<PhotoCleanerWorkspace isActive={false} />);
    await waitFor(() => {
      expect(stopMock).toHaveBeenCalledTimes(1);
    });
  });

  it('drops late fallback frames after LiveCameraClient.dispose()', async () => {
    vi.stubGlobal('Worker', undefined);
    const client = new LiveCameraClient();
    const onFrame = vi.fn();
    client.setHandlers(onFrame, vi.fn());

    const buf = new Uint8ClampedArray(16 * 16 * 4).buffer;
    const submitted = client.submitFrame({
      activeW: 16,
      activeH: 16,
      rgbaBuffer: buf,
      config: {
        preset: 'original',
        notchType: 'gaussian',
        butterworthOrder: 2,
        notchSigma: 1.5,
        zThresh: 6.0,
        wienerGain: 1.4,
        toneBoost: 0.45,
        lockedPeaks: null,
      },
      wantDiagnostics: false,
      includeSpatialSpectrum: false,
    });
    expect(submitted).toBe(true);
    client.dispose();

    await new Promise((r) => setTimeout(r, 40));
    expect(onFrame).not.toHaveBeenCalled();
  });
});

describe('Freeze-to-Lab handoff in RestorationLabTab', () => {
  function makeSampleImage(name = 'cleaner_still.png') {
    const width = 16;
    const height = 16;
    const data = new Float64Array(width * height).fill(0.5);
    return {
      width,
      height,
      data,
      name,
      originalWidth: width,
      originalHeight: height,
      wasResized: false,
    };
  }

  it('loads handoff directly into empty Lab with Butterworth provenance notice', async () => {
    const req = {
      id: 1,
      image: makeSampleImage('moire_still.png'),
      centers: [{ y: 8, x: 12 }],
      suggestedNotchSigma: 1.4,
      provenance: {
        sourceWorkspace: 'cleaner' as const,
        sourceKind: 'captured-still' as const,
        sourcePreset: 'anti-moire' as const,
        notchType: 'butterworth' as const,
        butterworthOrder: 4 as const,
        liveNotchSigma: 1.4,
        liveFftSize: { width: 16, height: 16 },
        peaksLocked: true,
      },
    };

    render(<RestorationLabTab isActive labHandoffRequest={req} />);
    expect(await screen.findByText(/Butterworth \(orde 4, Float32 padded FFT\)/i)).toBeInTheDocument();
    expect(screen.getByText('moire_still.png')).toBeInTheDocument();
  });

  it('prompts confirmation before overwriting an existing Lab image on handoff', async () => {
    const firstReq = {
      id: 1,
      image: makeSampleImage('first_lab.png'),
      centers: [],
      suggestedNotchSigma: null,
      provenance: {
        sourceWorkspace: 'cleaner' as const,
        sourceKind: 'uploaded-photo' as const,
        sourcePreset: 'low-light' as const,
      },
    };

    const { rerender } = render(<RestorationLabTab isActive labHandoffRequest={firstReq} />);
    expect(await screen.findByText('first_lab.png')).toBeInTheDocument();
    expect(screen.getByText(/mode low-light Photo Cleaner/i)).toBeInTheDocument();

    const secondReq = {
      id: 2,
      image: makeSampleImage('second_handoff.png'),
      centers: [{ y: 8, x: 12 }],
      suggestedNotchSigma: 1.8,
      provenance: {
        sourceWorkspace: 'cleaner' as const,
        sourceKind: 'live-frame' as const,
        sourcePreset: 'anti-moire' as const,
        notchType: 'gaussian' as const,
      },
    };

    rerender(<RestorationLabTab isActive labHandoffRequest={secondReq} />);
    expect(
      await screen.findByText(/Citra baru dari Photo Cleaner \(second_handoff\.png/i),
    ).toBeInTheDocument();
    // Existing Lab image must remain intact until user confirms
    expect(screen.getByText('first_lab.png')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ganti citra di Lab' }));
    expect(await screen.findByText('second_handoff.png')).toBeInTheDocument();
  });
});
