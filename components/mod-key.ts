"use client";

// The key a shortcut is held with, as this computer's keyboard prints it: ⌘
// on Apple's, Ctrl elsewhere. The shortcuts themselves take either.

import { useBrowserValue } from "@/components/browser-value";

/** "⌘S" or "Ctrl+S", for the key given. */
export function shortcut(key: string, platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? `⌘${key}` : `Ctrl+${key}`;
}

/** `shortcut` for this browser, once it is known; Ctrl while the page hydrates. */
export function useShortcut(key: string): string {
  return shortcut(key, useBrowserValue(() => navigator.platform, ""));
}
