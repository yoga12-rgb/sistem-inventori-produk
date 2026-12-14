"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  Check,
  CheckCheck,
  ClipboardCheck,
  Eye,
  Minus,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CategoryBadge } from "@/components/ui/category-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { ViewportTable } from "@/components/viewport-table";
import { useMasterData } from "@/components/master-data-provider";
import { formatDateTime, formatNumber } from "@/lib/format";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { recordStockOpnameAction } from "./actions";

type TabKey = "input" | "history";

type DraftEntry = {
  physicalQty: string;
  notes: string;
};

type OpnameProductRow = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category_id: string | null;
  category: {
    id: string;
    name: string;
    icon: string | null;
    color: string | null;
  } | null;
  systemQty: number;
};

type OpnameHistoryItem = {
  id: string;
  product_id: string;
  system_qty: number;
  physical_qty: number;
  variance: number;
  notes: string | null;
  product: { sku: string; name: string; unit: string } | null;
};

type OpnameHistoryRow = {
  id: string;
  location_id: string;
  occurred_at: string;
  notes: string | null;
  location: { code: string; name: string } | null;
  actor: { full_name: string } | null;
  items: OpnameHistoryItem[];
};

const inputColumns = [
  { key: "product", label: "Produk" },
  { key: "category", label: "Kategori" },
  { key: "system", label: "Stok sistem", className: "text-right" },
  { key: "physical", label: "Stok fisik", className: "min-w-[15.5rem]" },
  { key: "variance", label: "Selisih", className: "text-right" },
  { key: "notes", label: "Catatan item" },
];

const historyColumns = [
  { key: "time", label: "Waktu" },
  { key: "location", label: "Lokasi" },
  { key: "actor", label: "Pelaku" },
  { key: "count", label: "Item", className: "text-right" },
  { key: "variance", label: "Selisih (+/-)" },
  { key: "notes", label: "Catatan" },
  { key: "actions", label: "Aksi", className: "text-right" },
];

function unwrapSingle<T>(val: T | T[] | null | undefined): T | null {
  if (!val) return null;
  return Array.isArray(val) ? (val[0] ?? null) : val;
}

export function OpnameBoard({
  role,
  defaultLocationId,
}: {
  role: "super_admin" | "cashier";
  defaultLocationId: string;
}) {
  const { locations, categories, products } = useMasterData();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const toast = useToast();

  const isAdmin = role === "super_admin";
  const [tab, setTab] = useState<TabKey>("input");
  const [locationId, setLocationId] = useState<string>(defaultLocationId);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [headerNotes, setHeaderNotes] = useState("");
  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const submitInFlightRef = useRef(false);

  const [systemQtyByProduct, setSystemQtyByProduct] = useState<
    Record<string, number>
  >({});
  const [loadingStock, setLoadingStock] = useState(true);
  const [stockError, setStockError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [historyRows, setHistoryRows] = useState<OpnameHistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [detailRow, setDetailRow] = useState<OpnameHistoryRow | null>(null);

  const fetchSystemStock = useCallback(async () => {
    const { data, error } = await supabase
      .from("v_stock_per_location")
      .select("product_id, total_qty")
      .eq("location_id", locationId);
    if (error) return { map: {} as Record<string, number>, error: error.message };
    const map: Record<string, number> = {};
    for (const row of data ?? []) {
      if (row.product_id) {
        map[row.product_id] = Number(row.total_qty ?? 0);
      }
    }
    return { map, error: null };
  }, [locationId, supabase]);

  const fetchHistory = useCallback(async () => {
    let q = supabase
      .from("stock_opnames")
      .select(
        `
          id, location_id, occurred_at, notes,
          location:locations(code, name),
          actor:profiles(full_name),
          items:stock_opname_items(
            id, product_id, system_qty, physical_qty, variance, notes,
            product:products(sku, name, unit)
          )
        `,
      )
      .order("occurred_at", { ascending: false })
      .limit(50);

    if (locationId) q = q.eq("location_id", locationId);

    const { data, error } = await q;
    if (error) return { rows: [] as OpnameHistoryRow[], error: error.message };

    const normalized = ((data ?? []) as unknown as Array<Record<string, unknown>>).map(
      (r) => ({
        id: String(r.id),
        location_id: String(r.location_id),
        occurred_at: String(r.occurred_at),
        notes: typeof r.notes === "string" ? r.notes : null,
        location: unwrapSingle(
          r.location as OpnameHistoryRow["location"] | OpnameHistoryRow["location"][],
        ),
        actor: unwrapSingle(
          r.actor as OpnameHistoryRow["actor"] | OpnameHistoryRow["actor"][],
        ),
        items: (Array.isArray(r.items) ? r.items : []).map((it) => {
          const item = it as Record<string, unknown>;
          return {
            id: String(item.id),
            product_id: String(item.product_id),
            system_qty: Number(item.system_qty),
            physical_qty: Number(item.physical_qty),
            variance: Number(item.variance),
            notes: typeof item.notes === "string" ? item.notes : null,
            product: unwrapSingle(
              item.product as
                | OpnameHistoryItem["product"]
                | OpnameHistoryItem["product"][],
            ),
          };
        }),
      }),
    );

    return { rows: normalized, error: null };
  }, [locationId, supabase]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoadingStock(true);
        setStockError(null);
        const [stockRes, histRes] = await Promise.all([
          fetchSystemStock(),
          fetchHistory(),
        ]);
        if (cancelled) return;
        if (stockRes.error) setStockError(stockRes.error);
        else setSystemQtyByProduct(stockRes.map);
        setLoadingStock(false);

        if (histRes.error) setHistoryError(histRes.error);
        else {
          setHistoryError(null);
          setHistoryRows(histRes.rows);
        }
        setLoadingHistory(false);
      })();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fetchHistory, fetchSystemStock, reloadTick]);

  const productRows = useMemo<OpnameProductRow[]>(() => {
    return products.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      category_id: p.category_id,
      category: p.category,
      systemQty: systemQtyByProduct[p.id] ?? 0,
    }));
  }, [products, systemQtyByProduct]);

  const filteredProductRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return productRows.filter((p) => {
      if (categoryFilter === "none" && p.category_id != null) return false;
      if (
        categoryFilter !== "all" &&
        categoryFilter !== "none" &&
        p.category_id !== categoryFilter
      ) {
        return false;
      }
      if (onlyFilled) {
        const raw = drafts[p.id]?.physicalQty?.trim() ?? "";
        if (raw === "") return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, drafts, onlyFilled, productRows, query]);

  const filledEntries = useMemo(() => {
    const validItems: Array<{
      product: OpnameProductRow;
      physicalQty: number;
      variance: number;
      notes: string | null;
    }> = [];
    const invalidErrors: string[] = [];

    for (const p of productRows) {
      const entry = drafts[p.id];
      const raw = entry?.physicalQty?.trim() ?? "";
      if (raw === "") continue;
      const num = Number(raw);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
        invalidErrors.push(`${p.name}: stok fisik harus bilangan bulat >= 0`);
        continue;
      }
      validItems.push({
        product: p,
        physicalQty: num,
        variance: num - p.systemQty,
        notes: entry?.notes?.trim() || null,
      });
    }

    const surplusCount = validItems.filter((i) => i.variance > 0).length;
    const shortageCount = validItems.filter((i) => i.variance < 0).length;
    const matchedCount = validItems.filter((i) => i.variance === 0).length;

    return {
      validItems,
      invalidErrors,
      surplusCount,
      shortageCount,
      matchedCount,
    };
  }, [drafts, productRows]);

  const updateDraftQty = (productId: string, physicalQty: string) => {
    setDrafts((prev) => ({
      ...prev,
      [productId]: {
        physicalQty,
        notes: prev[productId]?.notes ?? "",
      },
    }));
  };

  const updateDraftNotes = (productId: string, notes: string) => {
    setDrafts((prev) => ({
      ...prev,
      [productId]: {
        physicalQty: prev[productId]?.physicalQty ?? "",
        notes,
      },
    }));
  };

  const remainingUnfilledCount = useMemo(
    () =>
      filteredProductRows.filter(
        (r) => (drafts[r.id]?.physicalQty?.trim() ?? "") === "",
      ).length,
    [drafts, filteredProductRows],
  );

  const handleMarkRemainingMatched = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const r of filteredProductRows) {
        const cur = next[r.id]?.physicalQty?.trim() ?? "";
        if (cur === "") {
          next[r.id] = {
            physicalQty: String(r.systemQty),
            notes: next[r.id]?.notes ?? "",
          };
        }
      }
      return next;
    });
  };

  const handleLocationChange = (nextLocationId: string) => {
    setLocationId(nextLocationId);
    setSystemQtyByProduct({});
    setDrafts({});
    setHeaderNotes("");
  };

  const handleOpenConfirm = () => {
    if (filledEntries.invalidErrors.length > 0) {
      toast.error("Periksa isian", filledEntries.invalidErrors[0]);
      return;
    }
    if (filledEntries.validItems.length === 0) {
      toast.error("Belum ada isian", "Isi stok fisik minimal satu produk.");
      return;
    }
    setConfirmOpen(true);
  };

  const handleSubmitOpname = () => {
    if (
      submitInFlightRef.current ||
      Boolean(stockError) ||
      loadingStock ||
      filledEntries.validItems.length === 0 ||
      filledEntries.invalidErrors.length > 0
    ) {
      return;
    }

    submitInFlightRef.current = true;
    startTransition(async () => {
      try {
        const res = await recordStockOpnameAction({
          location_id: locationId,
          notes: headerNotes.trim() || null,
          items: filledEntries.validItems.map((entry) => ({
            product_id: entry.product.id,
            physical_qty: entry.physicalQty,
            notes: entry.notes,
          })),
        });

        if (!res.ok) {
          toast.error("Gagal menyimpan", res.message);
          return;
        }

        toast.success("Stock opname tersimpan", res.message);
        setConfirmOpen(false);
        setDrafts({});
        setHeaderNotes("");
        setOnlyFilled(false);
        setReloadTick((t) => t + 1);
      } catch {
        toast.error(
          "Gagal menyimpan",
          "Koneksi bermasalah saat menyimpan stock opname.",
        );
      } finally {
        submitInFlightRef.current = false;
      }
    });
  };

  const selectedLocation = locations.find((l) => l.id === locationId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-lg border bg-card p-1">
          <button
            type="button"
            onClick={() => setTab("input")}
            className={cn(
              "min-h-9 rounded-md px-3.5 text-sm font-medium transition-colors",
              tab === "input"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Input Opname
          </button>
          <button
            type="button"
            onClick={() => setTab("history")}
            className={cn(
              "min-h-9 rounded-md px-3.5 text-sm font-medium transition-colors",
              tab === "history"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Riwayat Opname ({historyRows.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={locationId}
            onChange={(e) => handleLocationChange(e.currentTarget.value)}
            disabled={!isAdmin}
            aria-label="Pilih lokasi"
            className="min-w-60"
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} - {l.name}{" "}
                {l.type === "central_kitchen" ? "(CP)" : ""}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReloadTick((t) => t + 1)}
            disabled={loadingStock || loadingHistory}
          >
            <RefreshCw
              className={cn(
                "h-4 w-4",
                (loadingStock || loadingHistory) && "animate-spin",
              )}
            />
            Muat ulang
          </Button>
        </div>
      </div>

      {tab === "input" ? (
        <div className="space-y-3">
          <ViewportTable
            rows={filteredProductRows}
            columns={inputColumns}
            className="h-[calc(100dvh-14.5rem)] lg:h-[calc(100dvh-11.5rem)]"
            resetKey={`${locationId}:${categoryFilter}:${onlyFilled}:${query}`}
            getRowKey={(r) => r.id}
            rowEstimate={66}
            empty={
              loadingStock ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  Memuat stok sistem...
                </div>
              ) : (
                <EmptyState
                  icon={ClipboardCheck}
                  title="Tidak ada produk"
                  description="Ubah filter pencarian atau kategori untuk melihat daftar produk."
                />
              )
            }
            filters={
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="relative min-w-56 flex-1 sm:max-w-xs">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.currentTarget.value)}
                      placeholder="Cari SKU atau nama produk..."
                      className="pl-9"
                    />
                  </div>
                  <div className="min-w-56 flex-1 sm:max-w-sm">
                    <Input
                      value={headerNotes}
                      onChange={(e) => setHeaderNotes(e.currentTarget.value)}
                      placeholder="Catatan umum opname (opsional)"
                      maxLength={500}
                    />
                  </div>
                  <div className="flex items-center gap-3 pb-1">
                    <Switch
                      checked={onlyFilled}
                      onChange={(e) => setOnlyFilled(e.currentTarget.checked)}
                      label="Hanya yg diisi"
                    />
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {filledEntries.validItems.length} diisi
                      {filledEntries.surplusCount > 0
                        ? ` · +${filledEntries.surplusCount} lebih`
                        : ""}
                      {filledEntries.shortageCount > 0
                        ? ` · -${filledEntries.shortageCount} kurang`
                        : ""}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleMarkRemainingMatched}
                      disabled={
                        loadingStock ||
                        Boolean(stockError) ||
                        isPending ||
                        remainingUnfilledCount === 0
                      }
                      className="min-h-9"
                    >
                      <CheckCheck className="h-4 w-4" />
                      Tandai sisanya cocok ({remainingUnfilledCount})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleOpenConfirm}
                      disabled={
                        loadingStock ||
                        Boolean(stockError) ||
                        isPending ||
                        filledEntries.validItems.length === 0
                      }
                      className="min-h-9"
                    >
                      <ClipboardCheck className="h-4 w-4" />
                      Simpan Opname ({filledEntries.validItems.length})
                    </Button>
                  </div>
                </div>

                {categories.length > 0 ? (
                  <div className="no-scrollbar flex flex-nowrap items-center gap-2 overflow-x-auto pb-1">
                    <button
                      type="button"
                      onClick={() => setCategoryFilter("all")}
                      className={cn(
                        "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
                        categoryFilter === "all"
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      Semua kategori
                    </button>
                    {categories.map((c) => {
                      const active = categoryFilter === c.id;
                      const style =
                        active && c.color
                          ? {
                              borderColor: `color-mix(in srgb, ${c.color} 55%, var(--border))`,
                              backgroundColor: `color-mix(in srgb, ${c.color} 18%, var(--card))`,
                            }
                          : undefined;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setCategoryFilter(c.id)}
                          className={cn(
                            "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
                            active
                              ? c.color
                                ? "text-foreground"
                                : "border-primary/40 bg-primary/10 text-primary"
                              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                          )}
                          style={style}
                        >
                          {c.color ? (
                            <span
                              aria-hidden
                              className="h-2 w-2 flex-shrink-0 rounded-full ring-1 ring-black/20 dark:ring-white/30"
                              style={{ backgroundColor: c.color }}
                            />
                          ) : null}
                          {c.icon ? <span>{c.icon}</span> : null}
                          <span>{c.name}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setCategoryFilter("none")}
                      className={cn(
                        "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
                        categoryFilter === "none"
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      Tanpa kategori
                    </button>
                  </div>
                ) : null}

                {stockError ? (
                  <p className="text-sm text-destructive">{stockError}</p>
                ) : null}
              </div>
            }
            renderRow={(r) => {
              const draft = drafts[r.id];
              const raw = draft?.physicalQty?.trim() ?? "";
              const hasVal = raw !== "";
              const num = hasVal ? Number(raw) : null;
              const isValid =
                num !== null &&
                Number.isFinite(num) &&
                Number.isInteger(num) &&
                num >= 0;
              const variance = isValid ? num - r.systemQty : null;

              return (
                <>
                  <TableCell>
                    <div className="font-medium">{r.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {r.sku}
                    </div>
                  </TableCell>
                  <TableCell>
                    {r.category ? (
                      <CategoryBadge
                        name={r.category.name}
                        color={r.category.color}
                        icon={r.category.icon}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-medium">
                    {formatNumber(r.systemQty)}{" "}
                    <span className="text-muted-foreground">{r.unit}</span>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <div
                        className={cn(
                          "inline-flex items-center rounded-md border bg-background",
                          hasVal && !isValid && "border-destructive",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const base = isValid ? num! : 0;
                            const next = Math.max(0, base - 1);
                            updateDraftQty(r.id, String(next));
                          }}
                          disabled={!hasVal || (isValid && num! <= 0)}
                          className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                          aria-label={`Kurangi stok fisik ${r.name}`}
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          aria-label={`Stok fisik ${r.name}`}
                          placeholder="—"
                          value={draft?.physicalQty ?? ""}
                          onChange={(e) =>
                            updateDraftQty(r.id, e.currentTarget.value)
                          }
                          className="h-11 w-14 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const base = isValid ? num! : 0;
                            const next = base + 1;
                            updateDraftQty(r.id, String(next));
                          }}
                          className="grid h-11 w-11 place-items-center active:bg-accent"
                          aria-label={`Tambah stok fisik ${r.name}`}
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                      <Button
                        type="button"
                        variant={
                          isValid && variance === 0 ? "secondary" : "outline"
                        }
                        size="sm"
                        onClick={() =>
                          updateDraftQty(r.id, String(r.systemQty))
                        }
                        title={`Setel sama dengan stok sistem (${formatNumber(r.systemQty)})`}
                        className="h-11 px-2.5 text-xs"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Cocok
                      </Button>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {!hasVal ? (
                      <span className="text-xs text-muted-foreground">-</span>
                    ) : !isValid ? (
                      <Badge variant="danger">Tidak valid</Badge>
                    ) : variance! > 0 ? (
                      <Badge variant="success">+{formatNumber(variance)}</Badge>
                    ) : variance! < 0 ? (
                      <Badge variant="danger">{formatNumber(variance)}</Badge>
                    ) : (
                      <Badge variant="outline">0 (Cocok)</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Input
                      value={draft?.notes ?? ""}
                      onChange={(e) =>
                        updateDraftNotes(r.id, e.currentTarget.value)
                      }
                      placeholder="Alasan selisih (opsional)"
                      maxLength={300}
                      disabled={!hasVal}
                      className="h-10 min-w-44"
                    />
                  </TableCell>
                </>
              );
            }}
          />
        </div>
      ) : (
        <ViewportTable
          rows={historyRows}
          columns={historyColumns}
          className="h-[calc(100dvh-14.5rem)] lg:h-[calc(100dvh-11.5rem)]"
          resetKey={`${locationId}:${historyRows.length}`}
          getRowKey={(r) => r.id}
          empty={
            loadingHistory ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                Memuat riwayat opname...
              </div>
            ) : (
              <EmptyState
                icon={ClipboardCheck}
                title="Belum ada riwayat opname"
                description="Catat hasil perhitungan stok fisik melalui tab Input Opname."
              />
            )
          }
          filters={
            historyError ? (
              <p className="text-sm text-destructive">{historyError}</p>
            ) : (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Menampilkan maksimal 50 sesi opname terbaru.</span>
                <span>{historyRows.length} sesi</span>
              </div>
            )
          }
          renderRow={(r) => {
            const surplus = r.items.filter((i) => i.variance > 0).length;
            const shortage = r.items.filter((i) => i.variance < 0).length;
            const matched = r.items.filter((i) => i.variance === 0).length;
            return (
              <>
                <TableCell className="whitespace-nowrap text-xs">
                  {formatDateTime(r.occurred_at)}
                </TableCell>
                <TableCell className="text-sm">
                  {r.location ? `${r.location.code} - ${r.location.name}` : "-"}
                </TableCell>
                <TableCell className="text-sm">
                  {r.actor?.full_name ?? "-"}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.items.length}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {surplus > 0 ? (
                      <Badge variant="success">+{surplus} lebih</Badge>
                    ) : null}
                    {shortage > 0 ? (
                      <Badge variant="danger">-{shortage} kurang</Badge>
                    ) : null}
                    {matched > 0 ? (
                      <Badge variant="outline">{matched} cocok</Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                  {r.notes ?? "-"}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setDetailRow(r)}
                  >
                    <Eye className="h-4 w-4" />
                    Detail
                  </Button>
                </TableCell>
              </>
            );
          }}
        />
      )}

      <Modal
        open={confirmOpen}
        onOpenChange={(nextOpen) => {
          if (isPending || submitInFlightRef.current) return;
          setConfirmOpen(nextOpen);
        }}
        title="Konfirmasi Stock Opname"
        description={
          selectedLocation
            ? `${selectedLocation.code} - ${selectedLocation.name} · ${filledEntries.validItems.length} produk dihitung`
            : undefined
        }
        className="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border bg-muted/30 p-2.5">
              <div className="text-xs text-muted-foreground">Surplus (+)</div>
              <div className="text-lg font-semibold text-emerald-600 dark:text-emerald-400">
                {filledEntries.surplusCount}
              </div>
            </div>
            <div className="rounded-lg border bg-muted/30 p-2.5">
              <div className="text-xs text-muted-foreground">Kurang (-)</div>
              <div className="text-lg font-semibold text-destructive dark:text-red-400">
                {filledEntries.shortageCount}
              </div>
            </div>
            <div className="rounded-lg border bg-muted/30 p-2.5">
              <div className="text-xs text-muted-foreground">Cocok (0)</div>
              <div className="text-lg font-semibold">
                {filledEntries.matchedCount}
              </div>
            </div>
          </div>

          <div className="max-h-72 overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Produk</TableHead>
                  <TableHead className="text-right">Sistem</TableHead>
                  <TableHead className="text-right">Fisik</TableHead>
                  <TableHead className="text-right">Selisih</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filledEntries.validItems.map((entry) => (
                  <TableRow key={entry.product.id}>
                    <TableCell>
                      <div className="font-medium">{entry.product.name}</div>
                      {entry.notes ? (
                        <div className="text-xs text-muted-foreground">
                          {entry.notes}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatNumber(entry.product.systemQty)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium">
                      {formatNumber(entry.physicalQty)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {entry.variance > 0 ? (
                        <Badge variant="success">
                          +{formatNumber(entry.variance)}
                        </Badge>
                      ) : entry.variance < 0 ? (
                        <Badge variant="danger">
                          {formatNumber(entry.variance)}
                        </Badge>
                      ) : (
                        <Badge variant="outline">0</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <p className="text-xs text-muted-foreground">
            Selisih positif akan dicatat sebagai adjustment masuk, dan selisih
            negatif memotong batch dengan aturan FIFO. Semua perubahan masuk ke
            log Aktivitas.
          </p>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleSubmitOpname}
              disabled={isPending}
            >
              {isPending ? "Menyimpan..." : "Konfirmasi & Simpan"}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={detailRow !== null}
        onOpenChange={(open) => {
          if (!open) setDetailRow(null);
        }}
        title="Detail Stock Opname"
        description={
          detailRow
            ? `${detailRow.location ? `${detailRow.location.code} - ${detailRow.location.name}` : "-"} · ${formatDateTime(detailRow.occurred_at)}`
            : undefined
        }
        className="max-w-2xl"
      >
        {detailRow ? (
          <div className="space-y-4">
            <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>Pelaku: {detailRow.actor?.full_name ?? "-"}</span>
              {detailRow.notes ? <span>Catatan: {detailRow.notes}</span> : null}
            </div>
            <div className="max-h-80 overflow-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Produk</TableHead>
                    <TableHead className="text-right">Sistem</TableHead>
                    <TableHead className="text-right">Fisik</TableHead>
                    <TableHead className="text-right">Selisih</TableHead>
                    <TableHead>Catatan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detailRow.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <div className="font-medium">
                          {item.product?.name ?? "-"}
                        </div>
                        <div className="font-mono text-xs text-muted-foreground">
                          {item.product?.sku ?? "-"}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatNumber(item.system_qty)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-medium">
                        {formatNumber(item.physical_qty)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {item.variance > 0 ? (
                          <Badge variant="success">
                            +{formatNumber(item.variance)}
                          </Badge>
                        ) : item.variance < 0 ? (
                          <Badge variant="danger">
                            {formatNumber(item.variance)}
                          </Badge>
                        ) : (
                          <Badge variant="outline">0</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {item.notes ?? "-"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDetailRow(null)}
              >
                Tutup
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
