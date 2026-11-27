import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../src/App';
import { CameraTab } from '../src/components/CameraTab';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { MetricsTable } from '../src/components/MetricsTable';
import { RestorationLabTab } from '../src/components/RestorationLabTab';
import { SigmaChart } from '../src/components/SigmaChart';

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('App navigation and theme controls', () => {
  it('switches tabs via click between Photo Lab, Camera, Pattern Test, and Help', async () => {
    render(<App />);

    const labTab = screen.getByRole('tab', { name: 'Photo Lab' });
    const cameraTab = screen.getByRole('tab', { name: 'Camera' });
    const experimentTab = screen.getByRole('tab', { name: 'Pattern Test' });
    const guideTab = screen.getByRole('tab', { name: 'Help' });

    expect(labTab).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: 'Remove repeating lines. Keep sharp detail.' }),
    ).toBeInTheDocument();

    fireEvent.click(cameraTab);
    expect(cameraTab).toHaveAttribute('aria-selected', 'true');
    expect(
      await screen.findByRole('heading', { name: 'Camera Photo Cleaner' }),
    ).toBeInTheDocument();

    fireEvent.click(experimentTab);
    expect(experimentTab).toHaveAttribute('aria-selected', 'true');
    expect(labTab).toHaveAttribute('aria-selected', 'false');
    expect(
      await screen.findByRole('heading', { name: 'See how repeating lines are cleaned.' }),
    ).toBeInTheDocument();

    fireEvent.click(guideTab);
    expect(guideTab).toHaveAttribute('aria-selected', 'true');
    expect(
      await screen.findByRole('heading', {
        name: 'How to clean your photos',
      }),
    ).toBeInTheDocument();

    fireEvent.click(labTab);
    expect(labTab).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: 'Remove repeating lines. Keep sharp detail.' }),
    ).toBeInTheDocument();
  });

  it('switches tabs and moves focus with ArrowDown, ArrowUp, Home, and End keys', () => {
    render(<App />);

    const labTab = screen.getByRole('tab', { name: 'Photo Lab' });
    const cameraTab = screen.getByRole('tab', { name: 'Camera' });
    const experimentTab = screen.getByRole('tab', { name: 'Pattern Test' });
    const guideTab = screen.getByRole('tab', { name: 'Help' });

    labTab.focus();
    expect(labTab).toHaveFocus();

    fireEvent.keyDown(labTab, { key: 'ArrowDown' });
    expect(cameraTab).toHaveAttribute('aria-selected', 'true');
    expect(cameraTab).toHaveFocus();

    fireEvent.keyDown(cameraTab, { key: 'ArrowDown' });
    expect(experimentTab).toHaveAttribute('aria-selected', 'true');
    expect(experimentTab).toHaveFocus();

    fireEvent.keyDown(experimentTab, { key: 'ArrowDown' });
    expect(guideTab).toHaveAttribute('aria-selected', 'true');
    expect(guideTab).toHaveFocus();

    fireEvent.keyDown(guideTab, { key: 'ArrowDown' });
    expect(labTab).toHaveAttribute('aria-selected', 'true');
    expect(labTab).toHaveFocus();

    fireEvent.keyDown(labTab, { key: 'ArrowUp' });
    expect(guideTab).toHaveAttribute('aria-selected', 'true');
    expect(guideTab).toHaveFocus();

    fireEvent.keyDown(guideTab, { key: 'Home' });
    expect(labTab).toHaveAttribute('aria-selected', 'true');
    expect(labTab).toHaveFocus();

    fireEvent.keyDown(labTab, { key: 'End' });
    expect(guideTab).toHaveAttribute('aria-selected', 'true');
    expect(guideTab).toHaveFocus();

    fireEvent.keyDown(guideTab, { key: 'ArrowUp' });
    expect(experimentTab).toHaveAttribute('aria-selected', 'true');
    expect(experimentTab).toHaveFocus();
  });

  it('toggles theme between dark and light, updating documentElement.dataset.theme and aria-pressed', () => {
    render(<App />);

    const toggleButtons = screen.getAllByRole('button', { name: 'Switch to light mode' });
    const topToggle = toggleButtons[0]!;
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(topToggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(topToggle);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(topToggle).toHaveAttribute('aria-pressed', 'true');
    expect(topToggle).toHaveAttribute('aria-label', 'Switch to dark mode');
    expect(window.localStorage.getItem('mini-restoration-lab-theme')).toBe('light');

    fireEvent.click(topToggle);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(topToggle).toHaveAttribute('aria-pressed', 'false');
    expect(topToggle).toHaveAttribute('aria-label', 'Switch to light mode');
    expect(window.localStorage.getItem('mini-restoration-lab-theme')).toBe('dark');
  });

  it('filters sidebar menu items with valid roving tabindex and collapses/expands desktop sidebar rail', () => {
    render(<App />);

    const searchInput = screen.getByPlaceholderText('Search menu...');
    fireEvent.change(searchInput, { target: { value: 'pattern' } });
    const filteredTab = screen.getByRole('tab', { name: 'Pattern Test' });
    expect(filteredTab).toBeInTheDocument();
    // Even though active tab (Photo Lab) is filtered out, first visible tab remains keyboard-focusable.
    expect(filteredTab).toHaveAttribute('tabindex', '0');
    expect(screen.queryByRole('tab', { name: 'Photo Lab' })).not.toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(screen.getByRole('tab', { name: 'Photo Lab' })).toBeInTheDocument();

    const collapseBtn = screen.getByRole('button', { name: 'Collapse navigation' });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapseBtn);
    expect(screen.getByRole('button', { name: 'Expand navigation' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('preserves tab component state when switching away and returning (P0 tab persistence)', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: 'Pattern Test' }));

    const u1Input = (await screen.findByLabelText(/Horizontal stripes 1/i)) as HTMLInputElement;
    fireEvent.change(u1Input, { target: { value: '42' } });
    expect(u1Input.value).toBe('42');

    // Switch to Help and back to Pattern Test - value must persist without remounting.
    fireEvent.click(screen.getByRole('tab', { name: 'Help' }));
    await screen.findByRole('heading', { name: 'How to clean your photos' });

    fireEvent.click(screen.getByRole('tab', { name: 'Pattern Test' }));
    expect((screen.getByLabelText(/Horizontal stripes 1/i) as HTMLInputElement).value).toBe('42');
  });

  it('opens mobile drawer as an accessible modal dialog and closes on Escape', () => {
    render(<App />);
    const menuBtn = screen.getByRole('button', { name: /Menu/i });
    fireEvent.click(menuBtn);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('RestorationLabTab empty state', () => {
  it('displays plain-language intro with sample CTA and upload action when no image is loaded', () => {
    render(<RestorationLabTab />);

    expect(
      screen.getByRole('heading', { name: 'Remove repeating lines. Keep sharp detail.' }),
    ).toBeInTheDocument();
    expect(screen.getByText('PHOTO LINE REMOVER')).toBeInTheDocument();

    const primaryCta = screen.getByRole('button', { name: 'Try a sample photo' });
    expect(primaryCta).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Upload photo' })).toBeEnabled();
  });
});

describe('MetricsTable', () => {
  it('renders PSNR, SSIM, baseline markers, and positive/negative deltas with styling classes', () => {
    render(
      <MetricsTable
        metrics={{
          noCorrection: { psnrDb: 20.0, ssim: 0.5 },
          gaussianBlur: { psnrDb: 18.5, ssim: 0.45 },
          notchFilter: { psnrDb: 36.25, ssim: 0.9612 },
        }}
      />,
    );

    const baselineRow = screen.getByText('Original photo').closest('tr');
    const blurRow = screen.getByText('Simple blur').closest('tr');
    const notchRow = screen.getByText('Line remover').closest('tr');
    expect(baselineRow).not.toBeNull();
    expect(blurRow).not.toBeNull();
    expect(notchRow).not.toBeNull();

    const baselineCells = within(baselineRow!).getAllByRole('cell');
    expect(baselineCells[1]).toHaveTextContent('20.00 dB');
    expect(baselineCells[2]).toHaveTextContent('Baseline');
    expect(baselineCells[3]).toHaveTextContent('0.5000');
    expect(baselineCells[4]).toHaveTextContent('Baseline');

    const blurCells = within(blurRow!).getAllByRole('cell');
    expect(blurCells[1]).toHaveTextContent('18.50 dB');
    expect(blurCells[2]).toHaveTextContent('-1.50 dB');
    expect(blurCells[2]).toHaveClass('metric-delta-neg');
    expect(blurCells[3]).toHaveTextContent('0.4500');
    expect(blurCells[4]).toHaveTextContent('-0.0500');
    expect(blurCells[4]).toHaveClass('metric-delta-neg');

    expect(notchRow).toHaveClass('row-highlight');
    const notchCells = within(notchRow!).getAllByRole('cell');
    expect(notchCells[1]).toHaveTextContent('36.25 dB');
    expect(notchCells[2]).toHaveTextContent('+16.25 dB');
    expect(notchCells[2]).toHaveClass('metric-delta-pos');
    expect(notchCells[3]).toHaveTextContent('0.9612');
    expect(notchCells[4]).toHaveTextContent('+0.4612');
    expect(notchCells[4]).toHaveClass('metric-delta-pos');
  });

  it('formats Infinity PSNR and NaN SSIM values safely without invalid delta classes', () => {
    render(
      <MetricsTable
        metrics={{
          noCorrection: { psnrDb: 20.0, ssim: Number.NaN },
          gaussianBlur: { psnrDb: 20.0, ssim: Number.NaN },
          notchFilter: { psnrDb: Number.POSITIVE_INFINITY, ssim: Number.NaN },
        }}
      />,
    );

    const notchRow = screen.getByText('Line remover').closest('tr');
    expect(notchRow).not.toBeNull();

    const notchCells = within(notchRow!).getAllByRole('cell');
    expect(notchCells[1]).toHaveTextContent('Infinity');
    expect(notchCells[2]).toHaveTextContent('+Infinity');
    expect(notchCells[2]).toHaveClass('metric-delta-pos');
    expect(notchCells[3]).toHaveTextContent('Not available');
    expect(notchCells[4]).toHaveTextContent('Not available');
  });

  it('uses neutral comparison copy for negative and zero deltas against simple blur', () => {
    const { rerender } = render(
      <MetricsTable
        metrics={{
          noCorrection: { psnrDb: 20.0, ssim: 0.5 },
          gaussianBlur: { psnrDb: 25.0, ssim: 0.7 },
          notchFilter: { psnrDb: 22.5, ssim: 0.65 },
        }}
      />,
    );

    expect(screen.getByText('Gain vs Simple Blur')).toBeInTheDocument();
    expect(screen.getByText(/2\.50 dB lower than simple blur/)).toBeInTheDocument();

    rerender(
      <MetricsTable
        metrics={{
          noCorrection: { psnrDb: 20.0, ssim: 0.5 },
          gaussianBlur: { psnrDb: 25.0, ssim: 0.7 },
          notchFilter: { psnrDb: 25.0, ssim: 0.7 },
        }}
      />,
    );

    expect(screen.getByText(/Equal to simple blur/)).toBeInTheDocument();
  });
});

describe('SyntheticExperimentTab numeric input drafting', () => {
  it('allows typing a negative sign and clearing stripe inputs without snapping prematurely', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: 'Pattern Test' }));

    const v1Input = (await screen.findByLabelText(/Vertical stripes 1/i)) as HTMLInputElement;
    fireEvent.change(v1Input, { target: { value: '-' } });
    expect(v1Input.value).toBe('-');
    fireEvent.change(v1Input, { target: { value: '-14' } });
    expect(v1Input.value).toBe('-14');

    const u1Input = screen.getByLabelText(/Horizontal stripes 1/i) as HTMLInputElement;
    fireEvent.change(u1Input, { target: { value: '' } });
    expect(u1Input.value).toBe('');
    fireEvent.change(u1Input, { target: { value: '30' } });
    expect(u1Input.value).toBe('30');
  });
});

describe('SigmaChart', () => {
  const sweep = [
    { sigma: 0.5, psnrDb: 34.12, ssim: 0.9412 },
    { sigma: 1.0, psnrDb: 41.85, ssim: 0.9854 },
    { sigma: 2.0, psnrDb: 37.4, ssim: 0.9601 },
  ];

  it('displays the best width summary and calls onSelectSigma when clicking a width button', () => {
    const onSelectSigma = vi.fn();
    render(<SigmaChart sweep={sweep} activeSigma={0.5} onSelectSigma={onSelectSigma} />);

    expect(
      screen.getByText(/Best width on this graph:/i),
    ).toHaveTextContent(/Best width on this graph:\s*1\.0\s*\(PSNR 41\.85 dB, SSIM 0\.9854\)/);

    const activeBtn = screen.getByRole('button', { name: 'width 0.5' });
    const targetBtn = screen.getByRole('button', { name: 'width 2.0' });
    expect(activeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(targetBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(targetBtn);
    expect(onSelectSigma).toHaveBeenCalledTimes(1);
    expect(onSelectSigma).toHaveBeenCalledWith(2.0);
    expect(
      screen.getByText(/Selected: width=2\.0 \| PSNR 37\.40 dB \| SSIM 0\.9601/),
    ).toBeInTheDocument();
  });

  it('renders nothing when sweep data is empty', () => {
    const { container } = render(<SigmaChart sweep={[]} activeSigma={1.0} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('ErrorBoundary', () => {
  function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
    if (shouldThrow) {
      throw new Error('Simulated render error');
    }
    return <p>Recovered content</p>;
  }

  it('catches a child render error and recovers when clicking Reload view', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { rerender } = render(
        <ErrorBoundary>
          <ThrowingChild shouldThrow />
        </ErrorBoundary>,
      );

      const alert = screen.getByRole('alert');
      expect(within(alert).getByText('The app had a display error.')).toBeInTheDocument();
      expect(within(alert).getByText('Simulated render error')).toBeInTheDocument();

      rerender(
        <ErrorBoundary>
          <ThrowingChild shouldThrow={false} />
        </ErrorBoundary>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Reload view' }));

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('Recovered content')).toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('Motion preferences and CameraTab lifecycle', () => {
  it('toggles data-reduced-motion via header Motion button', () => {
    render(<App />);
    const motionBtn = screen.getByRole('button', { name: 'Reduce motion' });
    expect(motionBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false');

    fireEvent.click(motionBtn);
    expect(motionBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');
  });

  it('requests camera only on click, stops tracks when tab becomes inactive, and stops late-resolving streams', async () => {
    const stopTrack = vi.fn();
    const mockStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;

    let resolveLateStream: ((stream: MediaStream) => void) | undefined;
    const getUserMediaMock = vi
      .fn()
      .mockResolvedValueOnce(mockStream)
      .mockImplementationOnce(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveLateStream = resolve;
          }),
      );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    });

    const playMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: playMock,
    });

    const { rerender } = render(<CameraTab isActive />);
    expect(getUserMediaMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));
    await waitFor(() => expect(getUserMediaMock).toHaveBeenCalledTimes(1));
    expect(getUserMediaMock).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false }),
    );
    await screen.findByRole('button', { name: 'Stop Camera' });

    // Switching away stops active media tracks.
    rerender(<CameraTab isActive={false} />);
    expect(stopTrack).toHaveBeenCalledTimes(1);

    // Re-activate, click start, then switch away before permission promise resolves.
    rerender(<CameraTab isActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Camera' }));
    rerender(<CameraTab isActive={false} />);

    const lateStop = vi.fn();
    const triggerLate = resolveLateStream as ((stream: MediaStream) => void) | undefined;
    triggerLate?.({
      getTracks: () => [{ stop: lateStop }],
    } as unknown as MediaStream);

    await waitFor(() => expect(lateStop).toHaveBeenCalledTimes(1));
  });

  it('defaults to Low Light, keeps Signal Analyzer hidden by default, opens on demand, and persists profile', () => {
    render(<CameraTab isActive />);

    // Clean default view: Signal Analyzer is not rendered and Low Light is active.
    expect(screen.queryByText('Signal Analyzer')).not.toBeInTheDocument();
    const lowLightBtn = screen.getByRole('button', { name: 'Low Light' });
    expect(lowLightBtn).toHaveAttribute('aria-pressed', 'true');

    // Open Signal Analyzer on demand and verify plain-language Low Light sliders.
    fireEvent.click(screen.getByRole('button', { name: 'Analyzer' }));
    expect(screen.getByText('Signal Analyzer')).toBeInTheDocument();
    expect(screen.getByLabelText(/Noise cleanup/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Brightness & clarity/i)).toBeInTheDocument();

    // Persist Fast 128px + 15 FPS profile to localStorage.
    fireEvent.click(screen.getByRole('button', { name: 'Fast 128px' }));
    fireEvent.click(screen.getByRole('button', { name: '15 FPS' }));
    expect(window.localStorage.getItem('fftd-notch-live-profile')).toBe(
      JSON.stringify({ resolution: 128, maxFps: 15 }),
    );

    // Close Analyzer explicitly, switch to Remove Lines, then re-open Analyzer to verify controls.
    fireEvent.click(screen.getByRole('button', { name: 'Close Signal Analyzer' }));
    expect(screen.queryByText('Signal Analyzer')).not.toBeInTheDocument();

    const linesBtn = screen.getByRole('button', { name: 'Remove Lines' });
    fireEvent.click(linesBtn);
    expect(linesBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Analyzer' }));
    expect(screen.getByLabelText(/Cleanup width/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close Signal Analyzer' }));
    expect(screen.queryByText('Signal Analyzer')).not.toBeInTheDocument();
  });
});
