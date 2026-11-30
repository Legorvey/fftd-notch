export type WorkspaceId = 'lab' | 'cleaner';
export type LabTab = 'lab' | 'simulation' | 'experiment' | 'guide';

export const LAST_WORKSPACE_STORAGE_KEY = 'fftd-notch-last-workspace';

export function parseWorkspaceFromPath(pathname: string): WorkspaceId | null {
  const normalized = pathname.trim().toLowerCase();
  if (normalized === '/cleaner' || normalized.startsWith('/cleaner/')) {
    return 'cleaner';
  }
  if (normalized === '/lab' || normalized.startsWith('/lab/')) {
    return 'lab';
  }
  return null;
}

export function readStoredWorkspace(): WorkspaceId | null {
  try {
    const saved = window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
    if (saved === 'lab' || saved === 'cleaner') return saved;
  } catch {
    // Graceful fallback when storage is blocked or unavailable.
  }
  return null;
}

export function writeStoredWorkspace(workspace: WorkspaceId): void {
  try {
    window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, workspace);
  } catch {
    // Ignore storage write failures in restricted browsing modes.
  }
}

export function resolveInitialWorkspace(pathname: string): WorkspaceId {
  const fromPath = parseWorkspaceFromPath(pathname);
  if (fromPath !== null) return fromPath;
  return readStoredWorkspace() ?? 'lab';
}

export function workspaceToPath(workspace: WorkspaceId): string {
  return workspace === 'cleaner' ? '/cleaner' : '/lab';
}
