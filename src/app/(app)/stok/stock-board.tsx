"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CategoryBadge } from "@/components/ui/category-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ViewportTable } from "@/components/viewport-table";
import {
  formatDate,
  formatDateTime,
  formatNumber,
  hoursBetween,
} from "@/lib/format";
import { publicEnv } from "@/lib/env";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { useMasterData } from "@/components/master-data-provider";
import { cn } from "@/lib/utils";
import { DisposalDialog } from "./disposal-dialog";

type StockRow = {
  product_id: string;
  sku: string;
  product_name: string;
  unit: string;
  is_perishable: boolean;
  category_id: string | null;
  category_name: string | null;
  category_icon: string | null;
  category_color: string | null;
  location_id: string;
  location_code: string;
  location_name: string;
  total_qty: number;
  active_batches: number;
  nearest_expiry: string | null;
  oldest_produced_at: string | null;
  min_stock: number;
};

type BatchRow = {
  id: string;
  produced_at: string;
  expires_at: string | null;
  initial_qty: number;
  remaining_qty: number;
  notes: string | null;
};

const FILTER_KEY = "stock-board:filters";

const columns = [
  { key: "product", label: "Produk" },
  { key: "category", label: "Kategori" },
  { key: "location", label: "Lokasi" },
  { key: "total", label: "Total stok", className: "text-right" },
  { key: "batches", label: "Batch", className: "text-right" },
  { key: "expiry", label: "Expired terdekat" },
  { key: "actions", label: "Aksi", className: "text-right" },
];

type FilterState = { locationId: string | "all" };

function readSavedFilter(): FilterState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FILTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.locationId === "string") return parsed as FilterState;
  } catch {
    /* ignore */
  }
  return null;
}

export function StockBoard({
  defaultLocationId,
  role,
  myOutletId,
}: {
  defaultLocationId: string | null;
  role: "super_admin" | "cashier";
  myOutletId: string | null;
}) {
  // Master data dari layout provider — tidak fetch ulang per navigasi.
  const master = useMasterData();
  const locations = master.locations;
  const categories = master.categories;
  const activeLocationIds = useMemo(
    () => new Set(master.locations.map((l) => l.id)),
    [master.locations],
  );
  const outletLocationIds = useMemo(
    () => new Set(master.locations.filter((l) => l.type === "outlet").map((l) => l.id)),
    [master.locations],
  );

  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const alertParam = searchParams.get("alert");
  const alertFilter: "all" | "expiring" | "low" =
    alertParam === "expiring" || alertParam === "low" ? alertParam : "all";

  const setAlertFilter = (nextAlert: "all" | "expiring" | "low") => {
    const next = new URLSearchParams(searchParams.toString());
    if (nextAlert === "all") next.delete("alert");
    else next.set("alert", nextAlert);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  };
  // Init dengan server value saja — localStorage di-sync via useEffect
  // supaya tidak menyebabkan hydration mismatch (server vs client).
  const [locationId, setLocationId] = useState<string | "all">(
    defaultLocationId ?? "all",
  );
  const [filterReady, setFilterReady] = useState(false);

  // Sync filter dari localStorage setelah mount (client-only).
  useEffect(() => {
    const syncId = window.setTimeout(() => {
      const saved = readSavedFilter();
      if (
        saved?.locationId &&
        (saved.locationId === "all" ||
          master.locations.some((l) => l.id === saved.locationId))
      ) {
        setLocationId(saved.locationId);
      }
      setFilterReady(true);
    }, 0);
    return () => window.clearTimeout(syncId);
  }, [master.locations]);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [rows, setRows] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  // Persist filter.
  useEffect(() => {
    if (!filterReady || typeof window === "undefined") return;
    window.localStorage.setItem(
      FILTER_KEY,
      JSON.stringify({ locationId } satisfies FilterState),
    );
  }, [filterReady, locationId]);

  const refresh = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    let query = supabase
      .from("v_stock_per_location")
      .select(
        "product_id, sku, product_name, unit, is_perishable, category_id, category_name, category_icon, category_color, location_id, location_code, location_name, total_qty, active_batches, nearest_expiry, oldest_produced_at, min_stock",
      )
      .order("product_name", { ascending: true });
    if (locationId !== "all") query = query.eq("location_id", locationId);

    const { data, error } = await query;
    if (reqId !== requestIdRef.current) return;
    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }
    setRows((data ?? []) as StockRow[]);
    setLoading(false);
  }, [supabase, locationId]);

  // Bridge ke Supabase (sumber EXTERNAL): setState di sini intentional.
  // Lihat https://react.dev/reference/react/useEffect#fetching-data-with-effects
  useEffect(() => {
    if (!filterReady) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [filterReady, refresh]);

  // Realtime: any batch / movement change → debounced re-fetch view.
  useEffect(() => {
    if (!filterReady || !publicEnv.supabaseRealtimeEnabled) return;
    let timer: number | null = null;
    const scheduleRefresh = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 350);
    };
    const channel = supabase
      .channel("stock-board")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "stock_batches" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "stock_movements" },
        scheduleRefresh,
      )
      .subscribe();

    return () => {
      if (timer != null) window.clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [filterReady, supabase, refresh]);

  const filteredRows = useMemo(() => {
    const now = new Date();
    const combinedRows: StockRow[] = [...rows];

    // Ketika filter "Stok menipis" aktif, sertakan juga produk aktif yang
    // memiliki min_stock > 0 tetapi stoknya 0 di lokasi terkait (karena
    // v_stock_per_location hanya memuat remaining_qty > 0).
    if (alertFilter === "low") {
      const existingKeys = new Set(
        rows.map((r) => `${r.product_id}:${r.location_id}`),
      );
      const targetLocations =
        locationId !== "all"
          ? master.locations.filter((l) => l.id === locationId)
          : master.locations.filter((l) => l.type === "outlet");

      for (const p of master.products) {
        if (Number(p.min_stock ?? 0) <= 0) continue;
        for (const loc of targetLocations) {
          const key = `${p.id}:${loc.id}`;
          if (existingKeys.has(key)) continue;
          combinedRows.push({
            product_id: p.id,
            sku: p.sku,
            product_name: p.name,
            unit: p.unit,
            is_perishable: p.is_perishable,
            category_id: p.category_id,
            category_name: p.category?.name ?? null,
            category_icon: p.category?.icon ?? null,
            category_color: p.category?.color ?? null,
            location_id: loc.id,
            location_code: loc.code,
            location_name: loc.name,
            total_qty: 0,
            active_batches: 0,
            nearest_expiry: null,
            oldest_produced_at: null,
            min_stock: p.min_stock,
          });
        }
      }
    }

    return combinedRows
      .filter((r) => {
        if (categoryFilter === "none" && r.category_id != null) return false;
        if (
          categoryFilter !== "all" &&
          categoryFilter !== "none" &&
          r.category_id !== categoryFilter
        ) {
          return false;
        }
        if (alertFilter === "expiring") {
          if (!r.is_perishable || !r.nearest_expiry) return false;
          const warningHours =
            master.productById.get(r.product_id)?.expiry_warning_hours ?? 24;
          if (hoursBetween(now, r.nearest_expiry) > warningHours) return false;
        } else if (alertFilter === "low") {
          if (locationId === "all") {
            if (!outletLocationIds.has(r.location_id)) return false;
          } else if (!activeLocationIds.has(r.location_id)) {
            return false;
          }
          if (!master.productById.has(r.product_id)) return false;
          const minStock = Number(r.min_stock ?? 0);
          if (minStock <= 0 || r.total_qty > minStock) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const sortA = master.productById.get(a.product_id)?.sort_order ?? 999;
        const sortB = master.productById.get(b.product_id)?.sort_order ?? 999;
        if (sortA !== sortB) return sortA - sortB;
        const nameCmp = a.product_name.localeCompare(b.product_name, "id");
        if (nameCmp !== 0) return nameCmp;
        return a.location_code.localeCompare(b.location_code, "id");
      });
  }, [
    activeLocationIds,
    alertFilter,
    categoryFilter,
    locationId,
    master.locations,
    master.productById,
    master.products,
    outletLocationIds,
    rows,
  ]);

  return (
    <ViewportTable
      rows={filteredRows}
      columns={columns}
      resetKey={`${locationId}:${categoryFilter}:${alertFilter}`}
      getRowKey={(r) => `${r.product_id}-${r.location_id}`}
      empty={
        loading ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Memuat stok...
          </div>
        ) : (
          <EmptyState
            title="Belum ada stok"
            description="Catat produksi atau stok masuk untuk mulai mengisi inventaris."
          />
        )
      }
      filters={
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">Lokasi</span>
              <Select
                value={locationId}
                onChange={(e) =>
                  setLocationId(e.currentTarget.value as string | "all")
                }
                className="min-w-60"
              >
                <option value="all">Semua lokasi</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} - {l.name}{" "}
                    {l.type === "central_kitchen" ? "(CP)" : ""}
                  </option>
                ))}
              </Select>
            </label>
            <div className="flex items-center gap-1.5 rounded-lg border bg-background p-1">
              {(
                [
                  ["all", "Semua"],
                  ["expiring", "Hampir expired"],
                  ["low", "Stok menipis"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setAlertFilter(value)}
                  className={cn(
                    "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                    alertFilter === value
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              <RefreshCw
                className={cn("h-4 w-4", loading && "animate-spin")}
              />
              Muat ulang
            </Button>
            <p className="ml-auto text-xs text-muted-foreground">
              {filteredRows.length} stok
            </p>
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

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
      }
      renderRow={(r) => {
        const product = master.productById.get(r.product_id);
        const warningHours = product?.expiry_warning_hours ?? 24;
        const hoursLeft =
          r.is_perishable && r.nearest_expiry
            ? hoursBetween(new Date(), r.nearest_expiry)
            : null;
        const isExpired = hoursLeft !== null && hoursLeft <= 0;
        const isWarning = hoursLeft !== null && hoursLeft <= warningHours;

        return (
          <>
            <TableCell>
              <div className="font-medium">{r.product_name}</div>
              <div className="font-mono text-xs text-muted-foreground">
                {r.sku}
              </div>
            </TableCell>
            <TableCell>
              {r.category_name ? (
                <CategoryBadge
                  name={r.category_name}
                  color={r.category_color}
                  icon={r.category_icon}
                />
              ) : (
                <span className="text-xs text-muted-foreground">-</span>
              )}
            </TableCell>
            <TableCell>
              <div className="text-sm">{r.location_name}</div>
              <div className="font-mono text-xs text-muted-foreground">
                {r.location_code}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums font-medium">
              <div>
                {formatNumber(r.total_qty)}{" "}
                <span className="text-muted-foreground">{r.unit}</span>
              </div>
              {Number(r.min_stock ?? 0) > 0 &&
              r.total_qty <= Number(r.min_stock) ? (
                <div className="mt-1 flex justify-end">
                  <Badge variant="warning">
                    Menipis (min {formatNumber(Number(r.min_stock))})
                  </Badge>
                </div>
              ) : null}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {r.active_batches}
            </TableCell>
            <TableCell>
              {r.is_perishable ? (
                <span className="flex items-center gap-2">
                  {isWarning ? (
                    <AlertTriangle
                      aria-label={
                        isExpired ? "Sudah kedaluwarsa" : "Mendekati kedaluwarsa"
                      }
                      className={cn(
                        "h-4 w-4",
                        isExpired
                          ? "text-destructive dark:text-red-400"
                          : "text-warning",
                      )}
                    />
                  ) : null}
                  <span
                    className={cn(
                      "text-sm",
                      isExpired
                        ? "font-semibold text-destructive dark:text-red-400"
                        : isWarning
                          ? "font-semibold text-warning-foreground"
                          : undefined,
                    )}
                  >
                    {formatDateTime(r.nearest_expiry)}
                  </span>
                  {!isExpired && isWarning && product?.expiry_discount_percent ? (
                    <Badge variant="warning">
                      Saran diskon{" "}
                      {Math.round(product.expiry_discount_percent)}%
                    </Badge>
                  ) : null}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">-</span>
              )}
            </TableCell>
            <TableCell className="text-right">
              <div className="inline-flex items-center gap-1">
                {r.total_qty > 0 ? (
                  <BatchListModal
                    productId={r.product_id}
                    locationId={r.location_id}
                    productName={r.product_name}
                    locationLabel={`${r.location_code} - ${r.location_name}`}
                    unit={r.unit}
                    isPerishable={r.is_perishable}
                    warningHours={warningHours}
                  />
                ) : null}
                {r.total_qty > 0 &&
                (role === "super_admin" || r.location_id === myOutletId) ? (
                  <DisposalDialog
                    productId={r.product_id}
                    locationId={r.location_id}
                    productName={r.product_name}
                    locationLabel={`${r.location_code} - ${r.location_name}`}
                    unit={r.unit}
                    isPerishable={r.is_perishable}
                    hasExpired={isExpired}
                    onSuccess={() => void refresh()}
                  />
                ) : null}
              </div>
            </TableCell>
          </>
        );
      }}
    />
  );
}
function BatchListModal({
  productId,
  locationId,
  productName,
  locationLabel,
  unit,
  isPerishable,
  warningHours,
}: {
  productId: string;
  locationId: string;
  productName: string;
  locationLabel: string;
  unit: string;
  isPerishable: boolean;
  warningHours: number;
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [open, setOpen] = useState(false);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Bridge ke Supabase: setState di effect adalah pola data fetching standar.
  useEffect(() => {
    if (!open) return;
    let active = true;
    /* eslint-disable react-hooks/set-state-in-effect */
    setLoading(true);
    setError(null);
    void supabase
      .from("stock_batches")
      .select("id, produced_at, expires_at, initial_qty, remaining_qty, notes")
      .eq("product_id", productId)
      .eq("location_id", locationId)
      .gt("remaining_qty", 0)
      .order("produced_at", { ascending: true })
      .then(({ data, error }) => {
        if (!active) return;
        if (error) setError(error.message);
        else setBatches((data ?? []) as BatchRow[]);
        setLoading(false);
      });
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => {
      active = false;
    };
  }, [open, supabase, productId, locationId]);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Detail batch
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={productName}
        description={`Batch aktif di ${locationLabel}`}
        className="max-w-2xl"
      >
        {loading ? (
          <p className="text-sm text-muted-foreground">Memuat…</p>
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : batches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Tidak ada batch aktif di lokasi ini.
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tgl produksi</TableHead>
                  {isPerishable ? <TableHead>Expired</TableHead> : null}
                  <TableHead className="text-right">Awal</TableHead>
                  <TableHead className="text-right">Sisa</TableHead>
                  <TableHead>Catatan</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {batches.map((b) => {
                  const hoursLeft =
                    isPerishable && b.expires_at
                      ? hoursBetween(new Date(), b.expires_at)
                      : null;
                  const isExpired = hoursLeft !== null && hoursLeft <= 0;
                  const isWarning =
                    hoursLeft !== null && hoursLeft <= warningHours;
                  return (
                    <TableRow key={b.id}>
                      <TableCell className="text-sm">
                        {formatDateTime(b.produced_at)}
                      </TableCell>
                      {isPerishable ? (
                        <TableCell
                          className={cn(
                            "text-sm",
                            isExpired
                              ? "font-semibold text-destructive dark:text-red-400"
                              : isWarning
                                ? "font-semibold text-warning-foreground"
                                : undefined,
                          )}
                        >
                          <span className="inline-flex items-center gap-1">
                            {isWarning ? (
                              <AlertTriangle
                                className={cn(
                                  "h-3.5 w-3.5",
                                  isExpired
                                    ? "text-destructive dark:text-red-400"
                                    : "text-warning",
                                )}
                              />
                            ) : null}
                            {formatDate(b.expires_at)}
                          </span>
                        </TableCell>
                      ) : null}
                      <TableCell className="text-right tabular-nums text-sm">
                        {formatNumber(b.initial_qty)} {unit}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-medium">
                        {formatNumber(b.remaining_qty)} {unit}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {b.notes ?? "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Modal>
    </>
  );
}

