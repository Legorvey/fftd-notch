import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Header } from './components/Header';
import { RestorationLabTab } from './components/RestorationLabTab';
import { Sidebar, type QuickSampleKind, type ThemeMode } from './components/Sidebar';
import { useMotionPreferences } from './motion/useMotionPreferences';
import { useScopedSmoothScroll } from './motion/useScopedSmoothScroll';
import type { LabHandoffData, LabHandoffRequest } from './utils/handoff';
import {
  parseWorkspaceFromPath,
  readStoredWorkspace,
  resolveInitialWorkspace,
  workspaceToPath,
  writeStoredWorkspace,
  type LabTab,
  type WorkspaceId,
} from './utils/navigation';
import { registerPwaUpdate } from './utils/pwaUpdate';

const PhotoCleanerWorkspace = lazy(() =>
  import('./components/PhotoCleanerWorkspace').then((m) => ({ default: m.PhotoCleanerWorkspace })),
);
const CameraSimulationTab = lazy(() =>
  import('./components/CameraSimulationTab').then((m) => ({ default: m.CameraSimulationTab })),
);
const SyntheticExperimentTab = lazy(() =>
  import('./components/SyntheticExperimentTab').then((m) => ({
    default: m.SyntheticExperimentTab,
  })),
);
const GuideTab = lazy(() =>
  import('./components/GuideTab').then((m) => ({ default: m.GuideTab })),
);

const THEME_STORAGE_KEY = 'mini-restoration-lab-theme';

function readInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Fallback to dark-first instrument default when storage is unavailable.
  }
  return 'dark';
}

export function App() {
  const [workspace, setWorkspace] = useState<WorkspaceId>(() =>
    resolveInitialWorkspace(window.location.pathname),
  );
  const [labTab, setLabTab] = useState<LabTab>('lab');
  const [visitedCleaner, setVisitedCleaner] = useState<boolean>(
    () => resolveInitialWorkspace(window.location.pathname) === 'cleaner',
  );
  const [visitedLabTabs, setVisitedLabTabs] = useState<Record<LabTab, boolean>>({
    lab: true,
    simulation: false,
    experiment: false,
    guide: false,
  });
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [labHasImage, setLabHasImage] = useState(false);
  const [quickSampleRequest, setQuickSampleRequest] = useState<{
    id: number;
    kind: QuickSampleKind;
  } | null>(null);
  const [labHandoffRequest, setLabHandoffRequest] = useState<LabHandoffRequest | null>(null);
  const [pwaApplyUpdate, setPwaApplyUpdate] = useState<(() => void) | null>(null);

  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const workspaceContentRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({
    'lab:lab': 0,
    'lab:simulation': 0,
    'lab:experiment': 0,
    'lab:guide': 0,
    cleaner: 0,
  });

  const { reducedMotion, systemReduced, isCoarsePointer, toggleUserReduced } =
    useMotionPreferences();

  // Scoped Lenis smooth scroll on desktop presentation surfaces (Lab empty intro & guide).
  const smoothScrollEnabled =
    !reducedMotion &&
    !isCoarsePointer &&
    workspace === 'lab' &&
    (labTab === 'guide' || (labTab === 'lab' && !labHasImage));

  useScopedSmoothScroll({
    wrapperRef: workspaceRef,
    contentRef: workspaceContentRef,
    enabled: smoothScrollEnabled,
    locked: mobileMenuOpen,
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#090b0e' : '#f4f1ea');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write failures in restricted browsing modes.
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-reduced-motion', reducedMotion ? 'true' : 'false');
  }, [reducedMotion]);

  useEffect(() => {
    document.documentElement.lang = workspace === 'cleaner' ? 'en' : 'id';
  }, [workspace]);

  useEffect(() => {
    return registerPwaUpdate((applyUpdate) => {
      setPwaApplyUpdate(() => applyUpdate);
    });
  }, []);

  // Record initial history state and sync browser Back/Forward navigation.
  useEffect(() => {
    try {
      window.history.replaceState(
        { workspace },
        '',
        window.location.pathname + window.location.search + window.location.hash,
      );
    } catch {
      // Ignore history API errors in restricted contexts.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const fromPath = parseWorkspaceFromPath(window.location.pathname);
      const stateWorkspace =
        event.state &&
        typeof event.state === 'object' &&
        (event.state.workspace === 'lab' || event.state.workspace === 'cleaner')
          ? (event.state.workspace as WorkspaceId)
          : null;
      const next = fromPath ?? stateWorkspace ?? readStoredWorkspace() ?? 'lab';
      setWorkspace(next);
      if (next === 'cleaner') {
        setVisitedCleaner(true);
        setMobileMenuOpen(false);
      }
      writeStoredWorkspace(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const currentScrollKey = workspace === 'cleaner' ? 'cleaner' : `lab:${labTab}`;

  const saveAndRestoreScroll = useCallback(
    (nextKey: string) => {
      if (workspaceRef.current) {
        scrollPositionsRef.current[currentScrollKey] = workspaceRef.current.scrollTop;
      }
      window.requestAnimationFrame(() => {
        if (workspaceRef.current) {
          workspaceRef.current.scrollTop = scrollPositionsRef.current[nextKey] ?? 0;
        }
      });
    },
    [currentScrollKey],
  );

  const handleSelectWorkspace = useCallback(
    (nextWorkspace: WorkspaceId) => {
      writeStoredWorkspace(nextWorkspace);
      const targetPath = workspaceToPath(nextWorkspace);
      if (parseWorkspaceFromPath(window.location.pathname) !== nextWorkspace) {
        try {
          window.history.pushState({ workspace: nextWorkspace }, '', targetPath);
        } catch {
          // Ignore pushState errors in restricted contexts.
        }
      }
      if (nextWorkspace === workspace) return;

      const nextKey = nextWorkspace === 'cleaner' ? 'cleaner' : `lab:${labTab}`;
      saveAndRestoreScroll(nextKey);
      setWorkspace(nextWorkspace);
      if (nextWorkspace === 'cleaner') {
        setVisitedCleaner(true);
        setMobileMenuOpen(false);
      }
    },
    [workspace, labTab, saveAndRestoreScroll],
  );

  const handleSelectLabTab = useCallback(
    (nextTab: LabTab) => {
      saveAndRestoreScroll(`lab:${nextTab}`);
      if (workspace !== 'lab') {
        writeStoredWorkspace('lab');
        try {
          window.history.pushState({ workspace: 'lab' }, '', workspaceToPath('lab'));
        } catch {
          // Ignore pushState errors.
        }
        setWorkspace('lab');
      }
      setLabTab(nextTab);
      setVisitedLabTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    },
    [workspace, saveAndRestoreScroll],
  );

  const handleQuickSample = useCallback(
    (kind: QuickSampleKind) => {
      handleSelectLabTab('lab');
      setQuickSampleRequest((prev) => ({ id: (prev?.id ?? 0) + 1, kind }));
    },
    [handleSelectLabTab],
  );

  const handleCleanerHandoffToLab = useCallback(
    (payload: LabHandoffData) => {
      handleSelectLabTab('lab');
      setLabHandoffRequest((prev) => ({
        id: (prev?.id ?? 0) + 1,
        ...payload,
      }));
    },
    [handleSelectLabTab],
  );

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return (
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'user'}>
      <div className={`app-shell${workspace === 'cleaner' ? ' is-cleaner-workspace' : ''}`}>
        <a href="#main-content" className="skip-link">
          {workspace === 'cleaner' ? 'Skip to main content' : 'Langsung ke konten utama'}
        </a>

        {workspace === 'lab' ? (
          <Sidebar
            activeTab={labTab}
            onSelectTab={handleSelectLabTab}
            onQuickSample={handleQuickSample}
            collapsed={sidebarCollapsed}
            onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
            mobileOpen={mobileMenuOpen}
            onCloseMobile={() => setMobileMenuOpen(false)}
            mobileTriggerRef={mobileTriggerRef}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        ) : null}

        <div className="app-main-column">
          <Header
            workspace={workspace}
            onSelectWorkspace={handleSelectWorkspace}
            labTab={labTab}
            theme={theme}
            onToggleTheme={toggleTheme}
            reducedMotion={reducedMotion}
            systemReduced={systemReduced}
            onToggleReducedMotion={toggleUserReduced}
            onOpenGuide={() => handleSelectLabTab('guide')}
            mobileOpen={mobileMenuOpen}
            onOpenMobile={() => setMobileMenuOpen(true)}
            mobileTriggerRef={mobileTriggerRef}
          />

          <main ref={workspaceRef} id="main-content" className="main-workspace">
            <div ref={workspaceContentRef} className="workspace-inner">
              {pwaApplyUpdate ? (
                <div className="status-banner status-banner-info pwa-update-banner" role="status">
                  <div className="handoff-banner-content">
                    <span className="status-prefix">
                      {workspace === 'cleaner' ? 'UPDATE' : 'PEMBARUAN'}
                    </span>
                    <span>
                      {workspace === 'cleaner'
                        ? 'A new app version is ready. Save or export any active work before reloading.'
                        : 'Versi baru aplikasi tersedia. Simpan atau unduh hasil kerja Anda sebelum memuat ulang.'}
                    </span>
                  </div>
                  <div className="handoff-banner-actions">
                    <button
                      type="button"
                      className="btn btn-compact btn-primary"
                      onClick={() => pwaApplyUpdate()}
                    >
                      {workspace === 'cleaner' ? 'Update now' : 'Perbarui sekarang'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() => setPwaApplyUpdate(null)}
                    >
                      {workspace === 'cleaner' ? 'Later' : 'Nanti'}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="workspace-pane" hidden={workspace !== 'lab'}>
                <div className="tab-pane" hidden={labTab !== 'lab'}>
                  <ErrorBoundary inline>
                    <RestorationLabTab
                      isActive={workspace === 'lab' && labTab === 'lab'}
                      quickSampleRequest={quickSampleRequest}
                      labHandoffRequest={labHandoffRequest}
                      onOpenGuide={() => handleSelectLabTab('guide')}
                      onOpenCleaner={() => handleSelectWorkspace('cleaner')}
                      onHasImageChange={setLabHasImage}
                      scrollContainerRef={workspaceRef}
                      reducedMotion={reducedMotion}
                    />
                  </ErrorBoundary>
                </div>

                {visitedLabTabs.simulation ? (
                  <div className="tab-pane" hidden={labTab !== 'simulation'}>
                    <ErrorBoundary inline>
                      <Suspense
                        fallback={
                          <div className="panel loading-panel" role="status" aria-live="polite">
                            <span className="busy-pill">Memuat modul Simulasi Kamera...</span>
                          </div>
                        }
                      >
                        <CameraSimulationTab
                          isActive={workspace === 'lab' && labTab === 'simulation'}
                          onOpenCleaner={() => handleSelectWorkspace('cleaner')}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  </div>
                ) : null}

                {visitedLabTabs.experiment ? (
                  <div className="tab-pane" hidden={labTab !== 'experiment'}>
                    <ErrorBoundary inline>
                      <Suspense
                        fallback={
                          <div className="panel loading-panel" role="status" aria-live="polite">
                            <span className="busy-pill">Memuat modul Eksperimen Sinusoid...</span>
                          </div>
                        }
                      >
                        <SyntheticExperimentTab
                          isActive={workspace === 'lab' && labTab === 'experiment'}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  </div>
                ) : null}

                {visitedLabTabs.guide ? (
                  <div className="tab-pane" hidden={labTab !== 'guide'}>
                    <ErrorBoundary inline>
                      <Suspense
                        fallback={
                          <div className="panel loading-panel" role="status" aria-live="polite">
                            <span className="busy-pill">Memuat Petunjuk &amp; Teori...</span>
                          </div>
                        }
                      >
                        <GuideTab
                          onTrySample={() => handleQuickSample('camera_periodic')}
                          onOpenCleaner={() => handleSelectWorkspace('cleaner')}
                          scrollContainerRef={workspaceRef}
                          reducedMotion={reducedMotion}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  </div>
                ) : null}
              </div>

              {visitedCleaner ? (
                <div className="workspace-pane" hidden={workspace !== 'cleaner'}>
                  <ErrorBoundary inline locale="en">
                    <Suspense
                      fallback={
                        <div className="panel loading-panel" role="status" aria-live="polite">
                          <span className="busy-pill">Opening Photo Cleaner...</span>
                        </div>
                      }
                    >
                      <PhotoCleanerWorkspace
                        isActive={workspace === 'cleaner'}
                        onSendToLab={handleCleanerHandoffToLab}
                        onOpenGuide={() => handleSelectLabTab('guide')}
                        onOpenExperiment={() => handleSelectLabTab('experiment')}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              ) : null}

              <footer className="site-footer">
                <div className="footer-inner">
                  <span>
                    {workspace === 'cleaner'
                      ? 'FFTD Notch · DSP Project Group H, Universitas Padjadjaran'
                      : 'FFTD Notch · Proyek PSD Kelompok H, Universitas Padjadjaran'}
                  </span>
                  <span>
                    {workspace === 'cleaner'
                      ? '100% local browser processing (Float64 Lab & Float32 Live Web Workers)'
                      : 'Pemrosesan 100% lokal di browser (Float64 Lab & Float32 Live Web Workers)'}
                  </span>
                </div>
              </footer>
            </div>
          </main>
        </div>
      </div>
    </MotionConfig>
  );
}

export default App;
