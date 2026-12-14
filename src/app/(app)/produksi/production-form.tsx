"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useActionState } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SearchSelect } from "@/components/ui/search-select";
import { FormField } from "@/components/ui/form-field";
import {
  formatJakartaDateTimeLocal,
  parseJakartaDateTimeToIso,
} from "@/lib/format";
import { recordProductionBatchAction } from "./actions";
import type { ProductionFormState } from "./state";

type Product = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  is_perishable: boolean;
  default_shelf_life_hours: number | null;
};

type Location = { id: string; code: string; name: string };

type LineItem = {
  uid: string;
  product_id: string;
  quantity: string;
  /** Expiry datetime-local string atau "" untuk auto-fill / non-perishable. */
  expires_at: string;
  /** Apakah user sudah edit expires_at manual (jangan auto-overwrite). */
  expires_touched: boolean;
};

const initialState: ProductionFormState = { ok: false };

function addHoursLocal(input: string, hours: number): string {
  const iso = parseJakartaDateTimeToIso(input);
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return formatJakartaDateTimeLocal(new Date(ms + hours * 60 * 60 * 1000));
}

function isValidDateInput(value: string): boolean {
  return parseJakartaDateTimeToIso(value) !== null;
}

function getKitchenStepForSku(sku?: string): number {
  const code = sku?.trim().toUpperCase() ?? "";
  if (["SO", "SP", "AO", "AP"].includes(code)) return 4;
  if (["SOM", "SPM", "AOM", "APM", "BK", "BC", "BD"].includes(code)) return 8;
  if (code === "DS") return 5;
  if (code === "DSM") return 10;
  return 10;
}

export function ProductionForm({
  products,
  centralKitchens,
  defaultLocationId,
  initialItems,
}: {
  products: Product[];
  centralKitchens: Location[];
  defaultLocationId: string;
  initialItems?: Array<{ product_id: string; quantity: number }>;
}) {
  const [state, action, pending] = useActionState(
    recordProductionBatchAction,
    initialState,
  );
  const formRef = useRef<HTMLFormElement>(null);

  // Stable id prefix + counter (deterministik antara SSR & CSR).
  // counterRef hanya dibaca dari event handler / effect (tidak boleh saat render).
  const idPrefix = useId();
  const counterRef = useRef(1); // 0 dipakai row awal.
  const nextUid = useCallback(
    () => `${idPrefix}-${counterRef.current++}`,
    [idPrefix],
  );
  const makeEmptyRow = useCallback(
    (uid: string = nextUid()): LineItem => ({
      uid,
      product_id: "",
      quantity: "",
      expires_at: "",
      expires_touched: false,
    }),
    [nextUid],
  );

  const [producedAt, setProducedAt] = useState<string>(() =>
    formatJakartaDateTimeLocal(),
  );
  const [items, setItems] = useState<LineItem[]>(() => {
    if (initialItems && initialItems.length > 0) {
      const baseProduced = formatJakartaDateTimeLocal();
      const byId = new Map(products.map((p) => [p.id, p]));
      return initialItems.map((it, idx) => {
        const p = byId.get(it.product_id);
        const expiresAt =
          p?.is_perishable && p.default_shelf_life_hours
            ? addHoursLocal(baseProduced, p.default_shelf_life_hours)
            : "";
        return {
          uid: `${idPrefix}-init-${idx}`,
          product_id: it.product_id,
          quantity: String(it.quantity),
          expires_at: expiresAt,
          expires_touched: false,
        };
      });
    }
    return [
      {
        uid: `${idPrefix}-0`,
        product_id: "",
        quantity: "",
        expires_at: "",
        expires_touched: false,
      },
    ];
  });

  // Reset form setelah server action sukses.
  useEffect(() => {
    if (!state.ok) return;
    formRef.current?.reset();
    /* eslint-disable react-hooks/set-state-in-effect */
    setProducedAt(formatJakartaDateTimeLocal());
    setItems([makeEmptyRow()]);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [state, makeEmptyRow]);

  const productById = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  // Re-compute expires_at otomatis untuk semua row yang belum di-touch
  // saat producedAt berubah. Pakai handler eksplisit (bukan useEffect)
  // supaya React lint tidak salah-deteksi sebagai cascading render.
  const handleProducedAtChange = (next: string) => {
    setProducedAt(next);
    setItems((prev) =>
      prev.map((row) => {
        if (row.expires_touched || !row.product_id) return row;
        const p = productById.get(row.product_id);
        if (!p?.is_perishable || !p.default_shelf_life_hours) return row;
        return {
          ...row,
          expires_at: addHoursLocal(next, p.default_shelf_life_hours),
        };
      }),
    );
  };

  const addRow = () => setItems((prev) => [...prev, makeEmptyRow()]);

  const removeRow = (uid: string) =>
    setItems((prev) =>
      prev.length > 1 ? prev.filter((i) => i.uid !== uid) : prev,
    );

  const updateRow = (uid: string, patch: Partial<LineItem>) =>
    setItems((prev) =>
      prev.map((i) => (i.uid === uid ? { ...i, ...patch } : i)),
    );

  /**
   * Saat produk berubah, isi otomatis expires_at jika belum di-touch
   * dan produknya perishable + punya default shelf life.
   */
  const handleProductChange = (uid: string, productId: string) => {
    setItems((prev) =>
      prev.map((row) => {
        if (row.uid !== uid) return row;
        const p = productById.get(productId);
        const next: LineItem = {
          ...row,
          product_id: productId,
          expires_touched: false,
        };
        if (p?.is_perishable && p.default_shelf_life_hours) {
          next.expires_at = addHoursLocal(
            producedAt,
            p.default_shelf_life_hours,
          );
        } else {
          next.expires_at = "";
        }
        return next;
      }),
    );
  };

  // Validasi per baris.
  const producedIso = parseJakartaDateTimeToIso(producedAt);
  const rowsInfo = items.map((row) => {
    const product = row.product_id
      ? productById.get(row.product_id)
      : undefined;
    const qty = Number(row.quantity);
    let error: string | null = null;
    if (!row.product_id) error = "Pilih produk";
    else if (!Number.isFinite(qty) || qty <= 0) error = "Qty min. 1";
    else if (!Number.isInteger(qty)) error = "Qty harus bilangan bulat";
    else if (
      product?.is_perishable &&
      !product.default_shelf_life_hours &&
      !row.expires_at
    ) {
      error = "Expiry wajib diisi (produk tanpa default shelf life)";
    } else if (product?.is_perishable && row.expires_at) {
      const expIso = parseJakartaDateTimeToIso(row.expires_at);
      if (!expIso) {
        error = "Expiry tidak valid";
      } else if (producedIso && Date.parse(expIso) <= Date.parse(producedIso)) {
        error = "Expiry harus lebih lambat dari waktu produksi";
      }
    }
    return { product, error };
  });

  const dupProduct = items.some(
    (row, i) =>
      row.product_id &&
      items.findIndex((r) => r.product_id === row.product_id) !== i,
  );

  const valid =
    items.length > 0 && rowsInfo.every((r) => r.error === null) && !dupProduct;

  const itemsJson = JSON.stringify(
    items
      .filter((i) => i.product_id && Number(i.quantity) > 0)
      .map((i) => {
        const product = productById.get(i.product_id);
        return {
          product_id: i.product_id,
          quantity: Number(i.quantity),
          // Hanya kirim expires_at untuk perishable. Non-perishable: null.
          expires_at:
            product?.is_perishable &&
            i.expires_at &&
            isValidDateInput(i.expires_at)
              ? parseJakartaDateTimeToIso(i.expires_at)
              : null,
        };
      }),
  );

  return (
    <form
      ref={formRef}
      action={action}
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      <div className="grid flex-shrink-0 gap-3 sm:grid-cols-2">
        <FormField
          label="Lokasi"
          htmlFor="location_id"
          required
          error={state.fieldErrors?.location_id}
          hint="Hanya Central Pastry yang boleh produksi"
        >
          <Select
            id="location_id"
            name="location_id"
            defaultValue={defaultLocationId}
            required
          >
            {centralKitchens.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} — {l.name}
              </option>
            ))}
          </Select>
        </FormField>

        <FormField
          label="Tanggal & jam produksi"
          htmlFor="produced_at"
          required
          error={state.fieldErrors?.produced_at}
          hint="Berlaku untuk semua item di bawah"
        >
          <Input
            id="produced_at"
            name="produced_at"
            type="datetime-local"
            value={producedAt}
            onChange={(e) => handleProducedAtChange(e.currentTarget.value)}
            required
          />
        </FormField>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-shrink-0 items-center justify-between">
          <h3 className="text-sm font-semibold">Item</h3>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={addRow}
            disabled={products.length === 0}
          >
            <Plus className="h-4 w-4" />
            Tambah varian
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {items.map((row, idx) => {
            const info = rowsInfo[idx];
            const product = info.product;
            const isPerishable = product?.is_perishable ?? false;
            const hasShelfLife =
              isPerishable && Boolean(product?.default_shelf_life_hours);
            const expiryHint = isPerishable
              ? hasShelfLife
                ? `Default: ${product?.default_shelf_life_hours} jam dari produksi`
                : "Wajib diisi (produk tanpa default)"
              : "Tidak berlaku untuk non-perishable";

            const qtyNum = Math.max(0, Math.floor(Number(row.quantity) || 0));
            const kitchenStep = getKitchenStepForSku(product?.sku);

            return (
              <div
                key={row.uid}
                className="grid gap-2.5 rounded-lg border bg-background/50 p-2.5 sm:grid-cols-[2fr_auto_1fr_auto] sm:items-start"
              >
                <FormField
                  label={`Produk ${idx + 1}`}
                  htmlFor={`product-${row.uid}`}
                  error={info.error ?? undefined}
                >
                  <SearchSelect
                    id={`product-${row.uid}`}
                    value={row.product_id}
                    placeholder="Pilih produk"
                    searchPlaceholder="Cari produk…"
                    onChange={(e) =>
                      handleProductChange(row.uid, e.currentTarget.value)
                    }
                  >
                    <option value="" disabled>
                      Pilih produk
                    </option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} — {p.name}{" "}
                        {p.is_perishable ? "" : "(non-perishable)"}
                      </option>
                    ))}
                  </SearchSelect>
                </FormField>

                <FormField
                  label={`Qty${product?.unit ? ` (${product.unit})` : ""}`}
                  htmlFor={`qty-${row.uid}`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex items-center rounded-md border bg-background">
                      <button
                        type="button"
                        onClick={() => {
                          const next = Math.max(1, qtyNum - 1);
                          updateRow(row.uid, { quantity: String(next) });
                        }}
                        disabled={qtyNum <= 1}
                        className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                        aria-label={`Kurangi qty baris ${idx + 1}`}
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        id={`qty-${row.uid}`}
                        type="number"
                        min={1}
                        step="1"
                        inputMode="numeric"
                        value={row.quantity}
                        onChange={(e) =>
                          updateRow(row.uid, {
                            quantity: e.currentTarget.value,
                          })
                        }
                        className="h-11 w-16 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const next = Math.max(0, qtyNum) + 1;
                          updateRow(row.uid, { quantity: String(next) });
                        }}
                        className="grid h-11 w-11 place-items-center active:bg-accent"
                        aria-label={`Tambah qty baris ${idx + 1}`}
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const next = Math.max(0, qtyNum) + kitchenStep;
                        updateRow(row.uid, { quantity: String(next) });
                      }}
                      title={`Tambah 1 kelipatan resep/loyang (+${kitchenStep})`}
                      className="h-11 px-2.5 text-xs font-semibold tabular-nums"
                    >
                      +{kitchenStep}
                    </Button>
                  </div>
                </FormField>

                <FormField
                  label="Kedaluwarsa"
                  htmlFor={`expires-${row.uid}`}
                  hint={expiryHint}
                >
                  <Input
                    id={`expires-${row.uid}`}
                    type="datetime-local"
                    value={isPerishable ? row.expires_at : ""}
                    onChange={(e) =>
                      updateRow(row.uid, {
                        expires_at: e.currentTarget.value,
                        expires_touched: true,
                      })
                    }
                    disabled={!isPerishable}
                  />
                </FormField>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeRow(row.uid)}
                  disabled={items.length === 1}
                  aria-label="Hapus baris"
                  className="h-11 w-11 sm:mt-6"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>

        {dupProduct ? (
          <p className="text-sm text-destructive">
            Produk yang sama tidak boleh dipakai di dua baris. Gabungkan
            kuantitasnya saja.
          </p>
        ) : null}
      </div>

      <input type="hidden" name="items" value={itemsJson} />

      {state.message ? (
        <p
          className={`flex-shrink-0 text-sm ${
            state.ok
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-destructive"
          }`}
        >
          {state.message}
        </p>
      ) : null}

      <div className="flex flex-shrink-0 justify-end">
        <Button type="submit" disabled={pending || !valid}>
          {pending ? "Menyimpan…" : `Catat ${items.length} batch`}
        </Button>
      </div>
    </form>
  );
}
