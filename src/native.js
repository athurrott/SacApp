import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Clipboard } from '@capacitor/clipboard';

export function isNativeApp() {
  return Capacitor.isNativePlatform();
}

export async function initNativeBridge({ onBackButton } = {}) {
  if (!Capacitor.isNativePlatform()) return;

  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: '#1e1c18' });
  } catch {
    // Ignore on platforms/WebViews where StatusBar plugin is unavailable
  }

  try {
    await App.addListener('backButton', ({ canGoBack }) => {
      if (typeof onBackButton === 'function' && onBackButton()) {
        return;
      }
      if (canGoBack) {
        window.history.back();
      } else {
        App.exitApp();
      }
    });
  } catch {
    // Ignore listener errors
  }
}

export async function copyTextToClipboard(text) {
  if (!text) return false;

  if (Capacitor.isNativePlatform()) {
    try {
      await Clipboard.write({ string: text });
      return true;
    } catch {
      // Fall through to web clipboard fallbacks
    }
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  const inp = document.createElement('input');
  inp.value = text;
  document.body.appendChild(inp);
  inp.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  document.body.removeChild(inp);
  return copied;
}
