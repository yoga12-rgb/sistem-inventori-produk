"use client";

import { useEffect, useState } from "react";
import { Layers, Minus, Plus, Sparkles } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { formatDate, formatNumber, hoursBetween } from "@/lib/format";
import { cn } from "@/lib/utils";

export type BatchOption = {
  id: string;
  produced_at: string;
  expires_at: string | null;
  remaining_qty: number;
};

export type SplitDraft = {
  batch_id: string | null;
  quantity: number;
};

/**
 * Modal pilih distribusi batch untuk satu line cart.
 * Mode FEFO: 1 split dengan batch_id=null + qty total.
 * Mode Manual: n split dengan batch_id terisi & qty masing-masing.
 */
export function BatchPickerDialog({
  open,
  onOpenChange,
  productName,
  unit,
  isPerishable,
  expiryWarningHours,
  batches,
  current,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productName: string;
  unit: string;
  isPerishable: boolean;
  expiryWarningHours: number;
  batches: BatchOption[];
  current: SplitDraft[];
  onSave: (splits: SplitDraft[]) => void;
}) {
  const isCurrentManual =
    current.length > 0 && current.every((s) => s.batch_id !== null);

  const [mode, setMode] = useState<"fifo" | "manual">("manual");

  // FEFO state.
  const initialFifoQty =
    current.length === 1 && current[0].batch_id === null
      ? current[0].quantity
      : current.reduce((sum, s) => sum + s.quantity, 0) || 1;
  const [fifoQty, setFifoQty] = useState<number>(initialFifoQty);

  // Manual state: map batch_id -> qty (string supaya kosong tampak sebagai 0).
  const [manualQty, setManualQty] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    if (isCurrentManual) {
      for (const s of current) {
        if (s.batch_id) map[s.batch_id] = String(s.quantity);
      }
    }
    return map;
  });

  // Reset state setiap modal dibuka ulang dengan nilai current baru.
  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setMode("manual");
    setFifoQty(initialFifoQty);
    const map: Record<string, string> = {};
    if (isCurrentManual) {
      for (const s of current) {
        if (s.batch_id) map[s.batch_id] = String(s.quantity);
      }
    }
    setManualQty(map);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, isCurrentManual, initialFifoQty, current]);

  const totalAvailable = batches.reduce(
    (sum, b) => sum + Number(b.remaining_qty),
    0,
  );

  // Manual validation: setiap baris tidak kosong harus integer >= 0 dan <= remaining, total > 0.
  const manualErrors: Record<string, string> = {};
  const manualSplits: SplitDraft[] = [];
  for (const b of batches) {
    const raw = (manualQty[b.id] ?? "").trim();
    if (raw === "") continue;
    if (!/^\d+$/.test(raw)) {
      manualErrors[b.id] = "Harus bilangan bulat ≥ 0";
      continue;
    }
    const qty = Number(raw);
    if (qty > Number(b.remaining_qty)) {
      manualErrors[b.id] = `Maks ${formatNumber(Number(b.remaining_qty))}`;
    }
    if (qty > 0) {
      manualSplits.push({ batch_id: b.id, quantity: qty });
    }
  }

  const manualTotal = manualSplits.reduce((s, x) => s + x.quantity, 0);
  const manualHasError = Object.keys(manualErrors).length > 0;

  const fifoQtyValid = fifoQty > 0 && fifoQty <= totalAvailable;
  const manualValid = manualTotal > 0 && !manualHasError;
  const valid = mode === "fifo" ? fifoQtyValid : manualValid;

  function handleSave() {
    if (!valid) return;
    if (mode === "fifo") {
      onSave([{ batch_id: null, quantity: fifoQty }]);
    } else {
      onSave(manualSplits);
    }
    onOpenChange(false);
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Distribusi batch — ${productName}`}
      description={`Total stok layak jual ${formatNumber(totalAvailable)} ${unit}. Pilih FEFO untuk pemotongan otomatis dari batch paling cepat expired, atau Manual untuk menentukan qty per batch.`}
      className="flex max-h-[calc(100dvh-1.5rem)] max-w-xl flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        {/* Toggle FEFO / Manual */}
        <div className="grid flex-shrink-0 grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-1">
          <button
            type="button"
            onClick={() => setMode("fifo")}
            className={cn(
              "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-3 py-2.5 text-sm font-medium transition-colors",
              mode === "fifo"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Sparkles className="h-4 w-4" />
            Otomatis (FEFO)
          </button>
          <button
            type="button"
            onClick={() => setMode("manual")}
            className={cn(
              "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-3 py-2.5 text-sm font-medium transition-colors",
              mode === "manual"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Layers className="h-4 w-4" />
            Pilih batch manual
          </button>
        </div>

        {mode === "fifo" ? (
          <FifoPanel
            batches={batches}
            unit={unit}
            isPerishable={isPerishable}
            expiryWarningHours={expiryWarningHours}
            qty={fifoQty}
            onChangeQty={setFifoQty}
            totalAvailable={totalAvailable}
            valid={fifoQtyValid}
          />
        ) : (
          <ManualPanel
            batches={batches}
            unit={unit}
            isPerishable={isPerishable}
            expiryWarningHours={expiryWarningHours}
            manualQty={manualQty}
            manualErrors={manualErrors}
            onChangeQty={(id, v) =>
              setManualQty((prev) => ({ ...prev, [id]: v }))
            }
            total={manualTotal}
            invalid={manualHasError}
          />
        )}

        <div className="flex flex-shrink-0 justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="min-h-11 px-5"
          >
            Batal
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={!valid}
            className="min-h-11 px-5"
          >
            Simpan
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// --- FEFO panel -----------------------------------------------------------

function FifoPanel({
  batches,
  unit,
  isPerishable,
  expiryWarningHours,
  qty,
  onChangeQty,
  totalAvailable,
  valid,
}: {
  batches: BatchOption[];
  unit: string;
  isPerishable: boolean;
  expiryWarningHours: number;
  qty: number;
  onChangeQty: (qty: number) => void;
  totalAvailable: number;
  valid: boolean;
}) {
  // Hitung simulasi pemotongan FEFO untuk preview.
  const preview: { batch: BatchOption; take: number }[] = [];
  let remaining = qty;
  for (const b of batches) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Number(b.remaining_qty));
    if (take > 0) preview.push({ batch: b, take });
    remaining -= take;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <div className="flex flex-shrink-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          Total qty ({unit})
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-md border bg-background">
            <button
              type="button"
              onClick={() => onChangeQty(Math.max(1, qty - 1))}
              disabled={qty <= 1}
              className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
              aria-label="Kurangi qty"
            >
              <Minus className="h-4 w-4" />
            </button>
            <input
              type="number"
              min={1}
              max={totalAvailable}
              step="1"
              inputMode="numeric"
              value={qty || ""}
              onChange={(e) =>
                onChangeQty(Math.floor(Number(e.currentTarget.value) || 0))
              }
              aria-label="Total qty"
              className="h-11 w-20 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                onChangeQty(Math.min(totalAvailable, Math.max(0, qty) + 1))
              }
              disabled={qty >= totalAvailable}
              className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
              aria-label="Tambah qty"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <span className="text-xs text-muted-foreground">
            maks {formatNumber(totalAvailable)} {unit}
          </span>
        </div>
        {!valid ? (
          <span className="text-xs text-destructive">
            {qty <= 0
              ? "Qty minimal 1"
              : `Stok hanya ${formatNumber(totalAvailable)} ${unit}`}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            Sistem akan memotong dari batch paling cepat expired dulu (FEFO).
          </span>
        )}
      </div>

      {preview.length > 0 ? (
        <div className="flex min-h-0 flex-1 flex-col rounded-lg border bg-muted/20 p-3">
          <div className="mb-2 flex-shrink-0 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Pratinjau pemotongan
          </div>
          <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1 text-sm">
            {preview.map(({ batch, take }) => {
              const expSoon =
                isPerishable &&
                batch.expires_at &&
                hoursBetween(new Date(), batch.expires_at) <=
                  expiryWarningHours;
              return (
                <li
                  key={batch.id}
                  className="flex items-center justify-between gap-2"
                >
                  <span>
                    Batch tgl {formatDate(batch.produced_at)}
                    {isPerishable && batch.expires_at ? (
                      <span
                        className={cn(
                          "ml-2 text-xs",
                          expSoon
                            ? "text-warning"
                            : "text-muted-foreground",
                        )}
                      >
                        exp {formatDate(batch.expires_at)}
                      </span>
                    ) : null}
                  </span>
                  <span className="font-medium tabular-nums">
                    {formatNumber(take)} {unit}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// --- Manual panel ---------------------------------------------------------

function ManualPanel({
  batches,
  unit,
  isPerishable,
  expiryWarningHours,
  manualQty,
  manualErrors,
  onChangeQty,
  total,
  invalid,
}: {
  batches: BatchOption[];
  unit: string;
  isPerishable: boolean;
  expiryWarningHours: number;
  manualQty: Record<string, string>;
  manualErrors: Record<string, string>;
  onChangeQty: (batchId: string, value: string) => void;
  total: number;
  invalid: boolean;
}) {
  if (batches.length === 0) {
    return (
      <p className="rounded-lg border border-dashed bg-muted/30 px-3 py-6 text-center text-sm text-muted-foreground">
        Tidak ada batch aktif yang layak jual untuk produk ini.
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {batches.map((b) => {
          const expSoon =
            isPerishable &&
            b.expires_at &&
            hoursBetween(new Date(), b.expires_at) <= expiryWarningHours;
          const remaining = Number(b.remaining_qty);
          const value = manualQty[b.id] ?? "";
          const rowError = manualErrors[b.id];
          const parsedInt = /^\d+$/.test(value.trim()) ? Number(value.trim()) : 0;
          const num = Math.max(0, Math.floor(Number(value) || 0));
          const over = Boolean(rowError);
          return (
            <li
              key={b.id}
              className={cn(
                "rounded-lg border p-3 transition-colors",
                parsedInt > 0 && !over
                  ? "border-primary/40 bg-primary/5"
                  : "border-border bg-background/40",
                over && "border-destructive/60 bg-destructive/5",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">
                    Batch tgl {formatDate(b.produced_at)}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>
                      Sisa{" "}
                      <span className="font-medium tabular-nums text-foreground">
                        {formatNumber(remaining)}
                      </span>{" "}
                      {unit}
                    </span>
                    {isPerishable && b.expires_at ? (
                      <span
                        className={cn(
                          expSoon &&
                            "rounded-full bg-warning/15 px-2 py-0.5 font-medium text-warning",
                        )}
                      >
                        Exp {formatDate(b.expires_at)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <div className="inline-flex items-center rounded-md border bg-background">
                    <button
                      type="button"
                      onClick={() => {
                        const next = Math.max(0, parsedInt - 1);
                        onChangeQty(b.id, next === 0 ? "" : String(next));
                      }}
                      disabled={parsedInt <= 0}
                      className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                      aria-label={`Kurangi qty batch ${formatDate(b.produced_at)}`}
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                    <input
                      type="number"
                      min={0}
                      max={remaining}
                      step="1"
                      inputMode="numeric"
                      value={value}
                      onChange={(e) => onChangeQty(b.id, e.currentTarget.value)}
                      placeholder="0"
                      aria-label={`Qty batch ${formatDate(b.produced_at)}`}
                      className="h-11 w-14 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const base = /^\d+$/.test(value.trim()) ? parsedInt : num;
                        const next = Math.min(remaining, Math.max(0, base) + 1);
                        onChangeQty(b.id, String(next));
                      }}
                      disabled={parsedInt >= remaining}
                      className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                      aria-label={`Tambah qty batch ${formatDate(b.produced_at)}`}
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  {rowError ? (
                    <span className="text-[11px] text-destructive">
                      {rowError}
                    </span>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div
        className={cn(
          "flex flex-shrink-0 items-center justify-between rounded-md border bg-muted/30 px-3 py-2 text-sm",
          invalid && "border-destructive/40 text-destructive",
          total === 0 && "text-muted-foreground",
        )}
      >
        <span className="font-medium">Total</span>
        <span className="tabular-nums">
          {formatNumber(total)} {unit}
        </span>
      </div>
    </div>
  );
}
