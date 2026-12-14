"use client";

import { useEffect } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Segment error boundary inside `(app)` so AppShell navigation stays intact.
 */
export default function AppSegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("App segment error:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[50dvh] w-full max-w-md flex-col items-center justify-center gap-4 rounded-xl border bg-card p-6 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-destructive/15 text-destructive">
        <TriangleAlert className="h-6 w-6" />
      </span>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Gagal memuat halaman</h1>
        <p className="text-sm text-muted-foreground">
          {error.message || "Terjadi kendala saat mengambil data halaman ini."}
        </p>
        {error.digest ? (
          <p className="font-mono text-xs text-muted-foreground">
            Kode: {error.digest}
          </p>
        ) : null}
      </div>
      <Button type="button" onClick={reset}>
        <RefreshCw className="h-4 w-4" />
        Coba lagi
      </Button>
    </div>
  );
}
