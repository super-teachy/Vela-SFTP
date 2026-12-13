/**
 * Lightweight cross-platform haptic feedback helper.
 * Uses Android WebView / browser Vibration API (`navigator.vibrate`) with safe no-op fallback.
 */
export type HapticKind = 'tap' | 'connect' | 'complete' | 'error';

export function triggerHapticFeedback(kind: HapticKind = 'tap'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return;
  }
  try {
    switch (kind) {
      case 'tap':
        navigator.vibrate(12);
        break;
      case 'connect':
        navigator.vibrate([15, 35, 22]);
        break;
      case 'complete':
        navigator.vibrate([18, 40, 24, 40, 35]);
        break;
      case 'error':
        navigator.vibrate([45, 35, 45]);
        break;
    }
  } catch {
    // Ignore vibration errors on restricted devices/browsers
  }
}
