export const TOOL_FIT_SCREEN_KEY = 'khmerdub_tool_fit_screen_v1';
export const TOOL_WINDOW_STATE_KEY = 'khmerdub_tool_window_state_v1';

export interface SavedToolWindowState {
  fitScreen: boolean;
  availW: number;
  availH: number;
  innerW: number;
  innerH: number;
  updatedAt: number;
}

export function isTopLevelWindow(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self === window.top;
  } catch {
    return false;
  }
}

export function isDesktopToolWindow(): boolean {
  if (!isTopLevelWindow()) return false;
  try {
    const standaloneMatch =
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches);
    const iosStandalone =
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    const appWindowChromeHidden =
      window.menubar?.visible === false || window.toolbar?.visible === false;
    return standaloneMatch || iosStandalone || appWindowChromeHidden || Boolean(window.opener);
  } catch {
    return false;
  }
}

export function isToolFitScreenEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(TOOL_FIT_SCREEN_KEY);
    return raw === null ? true : raw !== 'false';
  } catch {
    return true;
  }
}

export function saveToolWindowState(fitScreen = isToolFitScreenEnabled()): void {
  if (typeof window === 'undefined') return;
  try {
    const state: SavedToolWindowState = {
      fitScreen,
      availW: Math.max(800, window.screen.availWidth || window.screen.width || 1920),
      availH: Math.max(600, window.screen.availHeight || window.screen.height || 1080),
      innerW: window.innerWidth || 0,
      innerH: window.innerHeight || 0,
      updatedAt: Date.now(),
    };
    localStorage.setItem(TOOL_FIT_SCREEN_KEY, String(fitScreen));
    localStorage.setItem(TOOL_WINDOW_STATE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage failures
  }
}

export function setToolFitScreenEnabled(enabled: boolean): void {
  saveToolWindowState(enabled);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<boolean>('khmerdub:fit-screen-changed', { detail: enabled }));
  }
  if (enabled) {
    applyToolFitScreen(true);
  }
}

export function applyToolFitScreen(force = false): boolean {
  if (!isTopLevelWindow()) return false;
  const enabled = force || isToolFitScreenEnabled();
  if (!enabled) return false;
  if (!force && !isDesktopToolWindow()) {
    saveToolWindowState(true);
    return false;
  }

  try {
    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const availLeft = Number.isFinite(scr.availLeft) ? Number(scr.availLeft) : 0;
    const availTop = Number.isFinite(scr.availTop) ? Number(scr.availTop) : 0;
    const availW = Math.max(800, scr.availWidth || scr.width || 1920);
    const availH = Math.max(600, scr.availHeight || scr.height || 1080);

    const needsMove =
      Math.abs((window.screenX ?? 0) - availLeft) > 8 ||
      Math.abs((window.screenY ?? 0) - availTop) > 8;
    const needsResize =
      Math.abs((window.outerWidth || 0) - availW) > 12 ||
      Math.abs((window.outerHeight || 0) - availH) > 12;

    if (needsMove || needsResize || force) {
      window.moveTo(availLeft, availTop);
      window.resizeTo(availW, availH);
    }

    saveToolWindowState(true);
    return true;
  } catch {
    return false;
  }
}

let lifecycleInstalled = false;

export function installToolWindowFitLifecycle(): () => void {
  if (typeof window === 'undefined') return () => {};

  const runBurst = () => {
    applyToolFitScreen(false);
    window.setTimeout(() => applyToolFitScreen(false), 80);
    window.setTimeout(() => applyToolFitScreen(false), 260);
    window.setTimeout(() => applyToolFitScreen(false), 650);
  };

  runBurst();

  if (lifecycleInstalled) return () => {};
  lifecycleInstalled = true;

  const onPageShow = () => runBurst();
  const onFocus = () => {
    if (isToolFitScreenEnabled()) {
      applyToolFitScreen(false);
    }
  };
  const onVisibilityChange = () => {
    if (!document.hidden && isToolFitScreenEnabled()) {
      applyToolFitScreen(false);
    } else if (document.hidden) {
      saveToolWindowState();
    }
  };
  const onBeforeUnload = () => {
    saveToolWindowState();
  };

  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onBeforeUnload);
  window.addEventListener('beforeunload', onBeforeUnload);

  return () => {
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onBeforeUnload);
    window.removeEventListener('beforeunload', onBeforeUnload);
    lifecycleInstalled = false;
  };
}
