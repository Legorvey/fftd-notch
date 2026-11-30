import type { RefObject } from 'react';
import type { LabTab, WorkspaceId } from '../utils/navigation';
import type { ThemeMode } from './Sidebar';

interface HeaderProps {
  workspace: WorkspaceId;
  onSelectWorkspace: (workspace: WorkspaceId) => void;
  labTab: LabTab;
  theme: ThemeMode;
  onToggleTheme: () => void;
  reducedMotion: boolean;
  systemReduced: boolean;
  onToggleReducedMotion: () => void;
  onOpenGuide: () => void;
  mobileOpen: boolean;
  onOpenMobile: () => void;
  mobileTriggerRef: RefObject<HTMLButtonElement | null>;
}

const LAB_TAB_TITLES: Record<LabTab, string> = {
  lab: 'Restoration Lab',
  simulation: 'Simulasi Kamera',
  experiment: 'Eksperimen Sinusoid',
  guide: 'Petunjuk & Teori',
};

export function Header({
  workspace,
  onSelectWorkspace,
  labTab,
  theme,
  onToggleTheme,
  reducedMotion,
  systemReduced,
  onToggleReducedMotion,
  onOpenGuide,
  mobileOpen,
  onOpenMobile,
  mobileTriggerRef,
}: HeaderProps) {
  const showGuideShortcut = workspace !== 'lab' || labTab !== 'guide';
  const isCleaner = workspace === 'cleaner';

  return (
    <header className="top-bar">
      <div className="top-bar-left">
        {workspace === 'lab' ? (
          <button
            ref={mobileTriggerRef}
            type="button"
            className="btn btn-compact mobile-menu-trigger"
            onClick={onOpenMobile}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav-drawer"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <span>Menu</span>
          </button>
        ) : null}

        <div className="breadcrumb" aria-label={isCleaner ? 'Current page' : 'Lokasi halaman saat ini'}>
          <h1 className="top-bar-title">FFTD Notch</h1>
          {workspace === 'lab' ? (
            <>
              <span className="breadcrumb-sep" aria-hidden="true">
                /
              </span>
              <span className="breadcrumb-current">{LAB_TAB_TITLES[labTab]}</span>
            </>
          ) : null}
        </div>
      </div>

      <nav className="workspace-switcher" aria-label={isCleaner ? 'Workspace switcher' : 'Pengalih ruang kerja'}>
        <button
          type="button"
          className={`workspace-switch-btn${workspace === 'lab' ? ' is-active' : ''}`}
          aria-current={workspace === 'lab' ? 'page' : undefined}
          onClick={() => onSelectWorkspace('lab')}
        >
          Restoration Lab
        </button>
        <button
          type="button"
          className={`workspace-switch-btn${workspace === 'cleaner' ? ' is-active' : ''}`}
          aria-current={workspace === 'cleaner' ? 'page' : undefined}
          onClick={() => onSelectWorkspace('cleaner')}
        >
          Photo Cleaner
        </button>
      </nav>

      <div className="top-bar-right">
        {showGuideShortcut ? (
          <button
            type="button"
            className="btn btn-compact header-help-btn"
            onClick={onOpenGuide}
            aria-label={isCleaner ? 'Open Guide & Theory' : 'Buka Petunjuk dan Teori'}
          >
            <span>{isCleaner ? 'Guide' : 'Panduan'}</span>
          </button>
        ) : null}

        <button
          type="button"
          className="btn btn-compact btn-toggle header-motion-btn"
          onClick={onToggleReducedMotion}
          disabled={systemReduced}
          aria-pressed={reducedMotion}
          title={
            systemReduced
              ? isCleaner
                ? 'Reduced motion follows your OS setting'
                : 'Animasi dikurangi mengikuti pengaturan sistem operasi Anda'
              : isCleaner
                ? 'Reduce motion and parallax effects'
                : 'Kurangi animasi dan efek parallax'
          }
          aria-label={isCleaner ? 'Reduced motion' : 'Animasi dikurangi'}
        >
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeWidth="1.5" strokeDasharray={reducedMotion ? '3 2.5' : undefined} />
            <circle cx="10" cy="10" r="2.2" fill="currentColor" />
          </svg>
          <span className="header-btn-label">
            {isCleaner
              ? reducedMotion
                ? 'Reduced motion'
                : 'Motion'
              : reducedMotion
                ? 'Gerak minimal'
                : 'Animasi'}
          </span>
        </button>

        <button
          type="button"
          className="theme-toggle"
          onClick={onToggleTheme}
          aria-pressed={theme === 'light'}
          aria-label={
            isCleaner
              ? theme === 'dark'
                ? 'Enable light mode'
                : 'Enable dark mode'
              : theme === 'dark'
                ? 'Aktifkan mode terang'
                : 'Aktifkan mode gelap'
          }
        >
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            {theme === 'dark' ? (
              <>
                <circle cx="10" cy="10" r="4" stroke="currentColor" strokeWidth="1.6" />
                <path
                  d="M10 2V4.2M10 15.8V18M2 10H4.2M15.8 10H18M4.3 4.3L5.9 5.9M14.1 14.1L15.7 15.7M15.7 4.3L14.1 5.9M5.9 14.1L4.3 15.7"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </>
            ) : (
              <path
                d="M15.5 12.6A6.5 6.5 0 0 1 7.4 4.5a6.5 6.5 0 1 0 8.1 8.1Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            )}
          </svg>
          <span className="theme-toggle-label">
            {isCleaner
              ? theme === 'dark'
                ? 'Light'
                : 'Dark'
              : theme === 'dark'
                ? 'Terang'
                : 'Gelap'}
          </span>
        </button>
      </div>
    </header>
  );
}
