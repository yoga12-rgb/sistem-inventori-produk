"use client";

import { useSyncExternalStore } from "react";
import { WifiOff } from "lucide-react";

function subscribe(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function getSnapshot(): boolean {
  return navigator.onLine;
}

function getServerSnapshot(): boolean {
  return true;
}

/**
 * Displays a compact non-blocking banner whenever the tablet loses network
 * connectivity so cashiers don't accidentally submit into a dead connection.
 */
export function OfflineBanner() {
  const isOnline = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 border-b border-amber-600/35 bg-amber-100 px-4 py-2 text-xs font-medium text-amber-950 dark:border-amber-400/40 dark:bg-amber-500/20 dark:text-amber-200"
    >
      <WifiOff className="h-3.5 w-3.5 flex-shrink-0" />
      <span>
        Koneksi internet terputus. Periksa Wi-Fi sebelum menyimpan transaksi.
      </span>
    </div>
  );
}
