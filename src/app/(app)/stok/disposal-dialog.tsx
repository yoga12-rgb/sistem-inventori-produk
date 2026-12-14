"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AlertTriangle, Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatNumber, hoursBetween } from "@/lib/format";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { recordDisposalAction, type DisposalState } from "./actions";

type Batch = {
  id: string;
  produced_at: string;
  expires_at: string | null;
  remaining_qty: number;
};

const initialState: DisposalState = { ok: false };

function getExpiredBatches(batches: Batch[], isPerishable: boolean): Batch[] {
  if (!isPerishable) return [];
  const now = new Date();
  return batches.filter(
    (b) => b.expires_at !== null && hoursBetween(now, b.expires_at) <= 0,
  );
}

export function DisposalDialog({
  productId,
  locationId,
  productName,
  locationLabel,
  unit,
  isPerishable,
  hasExpired = false,
  onSuccess,
}: {
  productId: string;
  locationId: string;
  productName: string;
  locationLabel: string;
  unit: string;
  isPerishable: boolean;
  hasExpired?: boolean;
  onSuccess?: () => void;
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [open, setOpen] = useState(false);
  const [openWithExpired, setOpenWithExpired] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<DisposalState>(initialState);
  const [pending, startTransition] = useTransition();

  const [movementType, setMovementType] = useState<string>(
    isPerishable ? "expired_out" : "compliment_out",
  );
  const [quantity, setQuantity] = useState<string>("1");
  const [batchId, setBatchId] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [expiredPrefillSummary, setExpiredPrefillSummary] = useState<
    string | null
  >(null);

  const onSuccessRef = useRef(onSuccess);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const applyExpiredPrefill = (loadedBatches: Batch[]) => {
    const expired = getExpiredBatches(loadedBatches, isPerishable);
    const expiredTotal = expired.reduce(
      (sum, b) => sum + Number(b.remaining_qty),
      0,
    );
    if (expired.length === 0 || expiredTotal <= 0) {
      setExpiredPrefillSummary(null);
      return;
    }

    setMovementType("expired_out");
    setQuantity(String(expiredTotal));
    if (expired.length === 1) {
      setBatchId(expired[0].id);
      setNotes("Buang batch expired");
      setExpiredPrefillSummary(
        `Terisi otomatis: ${formatNumber(expiredTotal)} ${unit} dari 1 batch expired (tgl ${formatDate(expired[0].produced_at)}).`,
      );
    } else {
      setBatchId("");
      setNotes(`Buang semua ${expired.length} batch expired`);
      setExpiredPrefillSummary(
        `Terisi otomatis: ${formatNumber(expiredTotal)} ${unit} dari ${expired.length} batch expired (potong FEFO dari paling awal expired).`,
      );
    }
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    /* eslint-disable react-hooks/set-state-in-effect */
    setLoading(true);
    void supabase
      .from("stock_batches")
      .select("id, produced_at, expires_at, remaining_qty")
      .eq("product_id", productId)
      .eq("location_id", locationId)
      .gt("remaining_qty", 0)
      .order("expires_at", { ascending: true, nullsFirst: false })
      .order("produced_at", { ascending: true })
      .then(({ data }) => {
        if (!active) return;
        const loaded = (data ?? []) as Batch[];
        setBatches(loaded);
        setLoading(false);
        if (openWithExpired) {
          applyExpiredPrefill(loaded);
        }
      });
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, openWithExpired, supabase, productId, locationId]);

  const openModal = (prefillExpired: boolean) => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setState(initialState);
    setOpenWithExpired(prefillExpired);
    setMovementType(
      prefillExpired || isPerishable ? "expired_out" : "compliment_out",
    );
    setQuantity("1");
    setBatchId("");
    setNotes("");
    setExpiredPrefillSummary(null);
    setOpen(true);
  };

  const totalAvailable = batches.reduce(
    (sum, b) => sum + Number(b.remaining_qty),
    0,
  );
  const expiredBatches = useMemo(
    () => getExpiredBatches(batches, isPerishable),
    [batches, isPerishable],
  );
  const expiredTotalQty = expiredBatches.reduce(
    (sum, b) => sum + Number(b.remaining_qty),
    0,
  );

  const selectedBatch = batches.find((b) => b.id === batchId);
  const maxQty = selectedBatch
    ? Number(selectedBatch.remaining_qty)
    : totalAvailable;
  const qtyNum = Math.floor(Number(quantity) || 0);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData();
    fd.set("product_id", productId);
    fd.set("location_id", locationId);
    fd.set("movement_type", movementType);
    fd.set("quantity", quantity);
    fd.set("batch_id", batchId);
    fd.set("notes", notes);

    startTransition(async () => {
      try {
        const nextState = await recordDisposalAction(state, fd);
        setState(nextState);
        if (nextState.ok) {
          onSuccessRef.current?.();
          if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
          closeTimerRef.current = setTimeout(() => setOpen(false), 800);
        }
      } catch {
        setState({
          ok: false,
          message: "Koneksi bermasalah saat mencatat disposal.",
        });
      }
    });
  };

  return (
    <>
      {hasExpired ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          title="Isi otomatis batch yang sudah expired"
          onClick={() => openModal(true)}
          className="min-h-9 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <AlertTriangle className="h-4 w-4" />
          Buang expired
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        title="Buang stok"
        onClick={() => openModal(false)}
      >
        <Trash2 className="h-4 w-4" />
        Buang
      </Button>
      <Modal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && closeTimerRef.current) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
          setOpen(nextOpen);
        }}
        title={`Buang stok — ${productName}`}
        description={`Lokasi ${locationLabel}. Total tersedia ${formatNumber(totalAvailable)} ${unit}.`}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {expiredPrefillSummary ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{expiredPrefillSummary}</span>
            </div>
          ) : expiredTotalQty > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <span>
                Terdapat{" "}
                <strong>
                  {formatNumber(expiredTotalQty)} {unit}
                </strong>{" "}
                ({expiredBatches.length} batch) sudah expired.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => applyExpiredPrefill(batches)}
                className="h-8 border-destructive/40 px-2.5 text-xs text-destructive hover:bg-destructive/10"
              >
                Isi semua expired
              </Button>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Alasan" htmlFor="movement_type" required>
              <Select
                id="movement_type"
                name="movement_type"
                value={movementType}
                onChange={(e) => setMovementType(e.currentTarget.value)}
                required
              >
                {isPerishable ? (
                  <option value="expired_out">Expired</option>
                ) : null}
                <option value="compliment_out">Compliment</option>
                <option value="tester_out">Tester</option>
                <option value="damage_out">Rusak / waste</option>
              </Select>
            </FormField>

            <FormField
              label={`Qty (${unit})`}
              htmlFor="quantity"
              required
              error={state.fieldErrors?.quantity}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex items-center rounded-md border bg-background">
                  <button
                    type="button"
                    onClick={() =>
                      setQuantity(String(Math.max(1, qtyNum - 1)))
                    }
                    disabled={qtyNum <= 1}
                    className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                    aria-label="Kurangi qty buang stok"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    id="quantity"
                    name="quantity"
                    type="number"
                    min={1}
                    max={maxQty > 0 ? maxQty : undefined}
                    step="1"
                    inputMode="numeric"
                    value={quantity}
                    onChange={(e) => setQuantity(e.currentTarget.value)}
                    required
                    className="h-11 w-16 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next =
                        maxQty > 0
                          ? Math.min(maxQty, Math.max(0, qtyNum) + 1)
                          : Math.max(0, qtyNum) + 1;
                      setQuantity(String(next));
                    }}
                    disabled={maxQty > 0 && qtyNum >= maxQty}
                    className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                    aria-label="Tambah qty buang stok"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                {maxQty > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setQuantity(String(maxQty))}
                    disabled={qtyNum === maxQty}
                    className="h-11 px-2.5 text-xs"
                  >
                    Max ({formatNumber(maxQty)})
                  </Button>
                ) : null}
              </div>
            </FormField>
          </div>

          <FormField
            label="Batch"
            htmlFor="batch_id"
            hint="Kosong = FEFO otomatis (batch paling cepat expired dulu)"
          >
            <Select
              id="batch_id"
              name="batch_id"
              value={batchId}
              onChange={(e) => setBatchId(e.currentTarget.value)}
              disabled={loading || batches.length === 0}
            >
              <option value="">Otomatis (FEFO)</option>
              {batches.map((b) => {
                const exp =
                  isPerishable &&
                  b.expires_at !== null &&
                  hoursBetween(new Date(), b.expires_at) <= 0;
                return (
                  <option key={b.id} value={b.id}>
                    {exp ? "[EXPIRED] " : ""}Tgl {formatDate(b.produced_at)} ·
                    sisa {formatNumber(b.remaining_qty)} {unit}
                    {isPerishable && b.expires_at
                      ? ` · exp ${formatDate(b.expires_at)}`
                      : ""}
                  </option>
                );
              })}
            </Select>
          </FormField>

          <FormField label="Catatan" htmlFor="notes">
            <Textarea
              id="notes"
              name="notes"
              rows={2}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.currentTarget.value)}
            />
          </FormField>

          {state.message ? (
            <p
              className={`text-sm ${
                state.ok
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-destructive"
              }`}
            >
              {state.message}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              className="min-h-11"
            >
              Batal
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={pending || batches.length === 0}
              className="min-h-11"
            >
              {pending ? "Memproses…" : "Buang stok"}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
