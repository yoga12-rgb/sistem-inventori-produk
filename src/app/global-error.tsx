"use client";

import { useEffect } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";

/**
 * Root-level error boundary (wraps <html>/<body> when root layout fails).
 */
export default function GlobalRootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Unhandled root error:", error);
  }, [error]);

  return (
    <html lang="id">
      <body className="min-h-dvh bg-background font-sans text-foreground antialiased">
        <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-destructive/15 text-destructive">
            <TriangleAlert className="h-6 w-6" />
          </span>
          <div className="space-y-1">
            <h1 className="text-xl font-semibold">Terjadi kesalahan sistem</h1>
            <p className="text-sm text-muted-foreground">
              {error.message || "Aplikasi mengalami gangguan tak terduga."}
            </p>
            {error.digest ? (
              <p className="font-mono text-xs text-muted-foreground">
                Kode: {error.digest}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            <RefreshCw className="h-4 w-4" />
            Muat ulang
          </button>
        </main>
      </body>
    </html>
  );
}
