"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { downloadCsv, toCsv } from "@/lib/csv";
import {
  formatJakartaDateLong,
  formatNumber,
  isValidJakartaDate,
  shiftJakartaDate,
  todayJakartaIso,
} from "@/lib/format";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { useMasterData } from "@/components/master-data-provider";
import { cn } from "@/lib/utils";
import { CellDrilldown, type CellKind } from "./cell-drilldown";

type Location = {
  id: string;
  code: string;
  name: string;
  type: "central_kitchen" | "outlet";
};

type MatrixRow = {
  product_id: string;
  sku: string;
  product_name: string;
  unit: string;
  is_perishable: boolean;
  location_id: string;
  location_code: string;
  location_name: string;
  opening: number;
  produced_in: number;
  entered_in: number;
  transfer_in: number;
  transfer_out: number;
  transfer_loss: number;
  sold: number;
  expired_out: number;
  damage_out: number;
  compliment_out: number;
  tester_out: number;
  adjustment_in: number;
  adjustment_out: number;
  closing: number;
};

const FILTER_KEY = "inventory-matrix:filters";
const ESTIMATED_ROW_HEIGHT = 69;
const MIN_PAGE_SIZE = 8;
const OVERSCAN_ROWS = 4;
const stickyHeadClass =
  "sticky top-0 z-10 bg-card shadow-[0_1px_0_var(--border)]";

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

function shiftDate(iso: string, days: number): string {
  return shiftJakartaDate(iso, days);
}

function formatHumanDate(iso: string): string {
  return formatJakartaDateLong(iso);
}

/**
 * Cycle filter lokasi: "all" → semua lokasi (urut sesuai array) → "all".
 * Saat outlet kosong, tetap return "all" (no-op).
 */
function cycleLocation(
  locations: Location[],
  current: string | "all",
  direction: -1 | 1,
): string | "all" {
  if (locations.length === 0) return "all";
  // Urutan siklus: ["all", ...locations[].id]
  const ids: Array<string | "all"> = ["all", ...locations.map((l) => l.id)];
  const idx = ids.indexOf(current);
  const nextIdx = idx === -1 ? 0 : (idx + direction + ids.length) % ids.length;
  return ids[nextIdx];
}

export function MatrixBoard({
  defaultLocationId,
}: {
  defaultLocationId: string | null;
}) {
  // Locations dari provider — tidak fetch ulang per navigasi.
  const { locations, productById, categoryById } = useMasterData();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const toast = useToast();

  const [date, setDate] = useState<string>(todayJakartaIso());
  const [locationId, setLocationId] = useState<string | "all">(
    defaultLocationId ?? "all",
  );
  const [allRows, setAllRows] = useState<MatrixRow[]>([]);
  const [rows, setRows] = useState<MatrixRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(MIN_PAGE_SIZE);
  const pageSizeRef = useRef<number>(MIN_PAGE_SIZE);
  const requestIdRef = useRef(0);
  const [filterReady, setFilterReady] = useState(false);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Sync filter tersimpan setelah mount agar render pertama server/client sama.
  const handleExportCsv = () => {
    if (allRows.length === 0) return;
    const headers = [
      "Tanggal",
      "SKU",
      "Produk",
      "Satuan",
      "Perishable",
      "Kode Lokasi",
      "Lokasi",
      "Stok Awal",
      "Masuk",
      "Oper In",
      "Oper Out",
      "Susut Transfer",
      "Terjual",
      "Expired",
      "Compliment",
      "Tester",
      "Rusak",
      "Koreksi (-)",
      "Stok Akhir",
    ];
    const dataRows = allRows.map((r) => [
      date,
      r.sku,
      r.product_name,
      r.unit,
      r.is_perishable ? "Ya" : "Tidak",
      r.location_code,
      r.location_name,
      r.opening,
      r.produced_in + r.entered_in + r.adjustment_in,
      r.transfer_in,
      r.transfer_out,
      r.transfer_loss,
      r.sold,
      r.expired_out,
      r.compliment_out,
      r.tester_out,
      r.damage_out,
      r.adjustment_out,
      r.closing,
    ]);
    const loc =
      locationId === "all"
        ? "semua"
        : (locations.find((l) => l.id === locationId)?.code ?? "outlet");
    downloadCsv(
      `matriks-stok-${date}-${loc.toLowerCase()}.csv`,
      toCsv(headers, dataRows),
    );
    toast.success("CSV diunduh", `${allRows.length} baris matriks diekspor.`);
  };

  useEffect(() => {
    const syncId = window.setTimeout(() => {
      const saved = readSavedFilter();
      if (
        saved?.locationId &&
        (saved.locationId === "all" ||
          locations.some((l) => l.id === saved.locationId))
      ) {
        setLocationId(saved.locationId);
      }
      setFilterReady(true);
    }, 0);
    return () => window.clearTimeout(syncId);
  }, [locations]);

  // Persist filter lokasi setelah sync awal selesai.
  useEffect(() => {
    if (!filterReady) return;
    window.localStorage.setItem(
      FILTER_KEY,
      JSON.stringify({ locationId } satisfies FilterState),
    );
  }, [filterReady, locationId]);

  const compareRows = useCallback(
    (a: MatrixRow, b: MatrixRow) => {
      const productA = productById.get(a.product_id);
      const productB = productById.get(b.product_id);
      const productSortA = productA?.sort_order ?? Number.MAX_SAFE_INTEGER;
      const productSortB = productB?.sort_order ?? Number.MAX_SAFE_INTEGER;

      if (productSortA !== productSortB) return productSortA - productSortB;

      const categoryA = productA?.category_id
        ? categoryById.get(productA.category_id)
        : null;
      const categoryB = productB?.category_id
        ? categoryById.get(productB.category_id)
        : null;
      const sortA = categoryA?.sort ?? Number.MAX_SAFE_INTEGER;
      const sortB = categoryB?.sort ?? Number.MAX_SAFE_INTEGER;

      if (sortA !== sortB) return sortA - sortB;

      const categoryCompare = (categoryA?.name ?? "").localeCompare(
        categoryB?.name ?? "",
        "id",
      );
      if (categoryCompare !== 0) return categoryCompare;

      const productCompare = a.product_name.localeCompare(b.product_name, "id");
      if (productCompare !== 0) return productCompare;

      return a.location_code.localeCompare(b.location_code, "id");
    },
    [categoryById, productById],
  );

  const sortRows = useCallback(
    (nextRows: MatrixRow[]) => [...nextRows].sort(compareRows),
    [compareRows],
  );

  const fetchRows = useCallback(
    async () => {
      if (!isValidJakartaDate(date)) {
        return { data: [] as MatrixRow[], error: null };
      }
      return await supabase
        .rpc("fn_inventory_matrix", {
          p_date: date,
          p_location_id: locationId === "all" ? undefined : locationId,
        });
    },
    [date, locationId, supabase],
  );

  useEffect(() => {
    const node = scrollAreaRef.current;
    if (!node) return;

    let frame: number | null = null;
    const measure = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const visibleRows = Math.ceil(node.clientHeight / ESTIMATED_ROW_HEIGHT);
        const next = Math.max(MIN_PAGE_SIZE, visibleRows + OVERSCAN_ROWS);
        pageSizeRef.current = next;
        setPageSize((prev) => (prev === next ? prev : next));
        setRows((prev) =>
          allRows.length > prev.length && next > prev.length
            ? allRows.slice(0, next)
            : prev,
        );
      });
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(node);

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }, [allRows]);

  useEffect(() => {
    if (!filterReady) return;

    const reqId = ++requestIdRef.current;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        setLoading(true);
        setAllRows([]);
        setRows([]);
        setHasMore(true);
        setError(null);

        try {
          const { data, error } = await fetchRows();
          if (cancelled || reqId !== requestIdRef.current) return;
          if (error) {
            setError(error.message);
            return;
          }

          const nextRows = sortRows(((data ?? []) as MatrixRow[]) ?? []);
          const initialSize = pageSizeRef.current;
          setAllRows(nextRows);
          setRows(nextRows.slice(0, initialSize));
          setHasMore(nextRows.length > initialSize);
        } catch (err) {
          if (!cancelled && reqId === requestIdRef.current) {
            setError(
              err instanceof Error ? err.message : "Gagal memuat matriks stok",
            );
          }
        } finally {
          if (!cancelled && reqId === requestIdRef.current) {
            setLoading(false);
          }
        }
      })();
    }, 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fetchRows, filterReady, sortRows]);

  const loadMore = useCallback(() => {
    if (loadingMore || loading || !hasMore) return;
    setLoadingMore(true);
    setError(null);

    const nextSize = rows.length + pageSize;
    setRows(allRows.slice(0, nextSize));
    setHasMore(allRows.length > nextSize);
    setLoadingMore(false);
  }, [allRows, hasMore, loading, loadingMore, pageSize, rows.length]);

  const refresh = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setAllRows([]);
    setRows([]);
    setHasMore(true);
    setError(null);

    try {
      const { data, error } = await fetchRows();
      if (reqId !== requestIdRef.current) return;
      if (error) {
        setError(error.message);
        return;
      }

      const nextRows = sortRows(((data ?? []) as MatrixRow[]) ?? []);
      const initialSize = pageSizeRef.current;
      setAllRows(nextRows);
      setRows(nextRows.slice(0, initialSize));
      setHasMore(nextRows.length > initialSize);
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setError(
          err instanceof Error ? err.message : "Gagal memuat matriks stok",
        );
      }
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [fetchRows, sortRows]);

  useEffect(() => {
    const node = sentinelRef.current;
    const root = scrollAreaRef.current;
    if (!node || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadMore();
        }
      },
      { root, rootMargin: "240px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore]);

  return (
    <div className="flex h-[calc(100dvh-10.5rem)] min-h-[16rem] flex-col gap-4 lg:h-[calc(100dvh-8rem)]">
      <div className="sticky top-0 z-20 flex flex-shrink-0 flex-wrap items-end gap-3 bg-background pb-2">
        <div className="flex items-end gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label="Hari sebelumnya"
            onClick={() => setDate((d) => shiftDate(d, -1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Tanggal
            </span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.currentTarget.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-base"
            />
          </label>
          <Button
            variant="outline"
            size="icon"
            aria-label="Hari berikutnya"
            onClick={() => setDate((d) => shiftDate(d, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDate(todayJakartaIso())}
          >
            Hari ini
          </Button>
        </div>

        <div className="flex items-end gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label="Lokasi sebelumnya"
            onClick={() =>
              setLocationId((cur) => cycleLocation(locations, cur, -1))
            }
            disabled={locations.length === 0}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Lokasi
            </span>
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
                  {l.code} — {l.name}{" "}
                  {l.type === "central_kitchen" ? "(CP)" : ""}
                </option>
              ))}
            </Select>
          </label>
          <Button
            variant="outline"
            size="icon"
            aria-label="Lokasi berikutnya"
            onClick={() =>
              setLocationId((cur) => cycleLocation(locations, cur, +1))
            }
            disabled={locations.length === 0}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLocationId("all")}
            disabled={locationId === "all"}
          >
            Semua
          </Button>
        </div>

        <Button variant="outline" size="sm" onClick={() => void refresh()}>
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          Muat ulang
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={handleExportCsv}
          disabled={loading || allRows.length === 0}
        >
          <Download className="h-4 w-4" />
          Ekspor CSV
        </Button>

        <p className="ml-auto text-xs text-muted-foreground">
          {rows.length} baris dimuat - {formatHumanDate(date)}
        </p>
      </div>

      {error ? (
        <p className="flex-shrink-0 text-sm text-destructive">{error}</p>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-card">
        <div ref={scrollAreaRef} className="h-full overflow-auto">
          <table className="w-full min-w-[76rem] caption-bottom text-sm">
            <TableHeader>
              <TableRow>
                <TableHead
                  className={cn(
                    stickyHeadClass,
                    "left-0 z-20 shadow-[1px_1px_0_var(--border)]",
                  )}
                >
                  Produk
                </TableHead>
                <TableHead className={stickyHeadClass}>Lokasi</TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Stok awal
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Masuk
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Oper in
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Oper out
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Susut
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Terjual
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Expired
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Compliment
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Tester
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Rusak
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Koreksi (-)
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Stok akhir
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: MIN_PAGE_SIZE }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={14} className="py-4">
                      <div className="h-5 animate-pulse rounded bg-muted" />
                    </TableCell>
                  </TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={14} className="py-10">
                    <EmptyState
                      title="Tidak ada aktivitas"
                      description="Belum ada stok atau movement untuk filter ini. Coba tanggal lain atau lokasi lain."
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => {
                const incoming = r.produced_in + r.entered_in + r.adjustment_in;
                const locationLabel = `${r.location_code} - ${r.location_name}`;
                return (
                  <TableRow key={`${r.product_id}-${r.location_id}`}>
                    <TableCell className="sticky left-0 z-10 bg-card shadow-[1px_0_0_var(--border)]">
                      <div className="font-medium">{r.product_name}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {r.sku}
                        {r.is_perishable ? (
                          <Badge variant="warning" className="ml-2 align-middle">
                            Perishable
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      <div>{r.location_name}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {r.location_code}
                      </div>
                    </TableCell>

                    <CellNumeric
                      value={r.opening}
                      unit={r.unit}
                      muted
                    />
                    <Cell
                      value={incoming}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="in"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                      breakdown={[
                        { label: "Produksi", value: r.produced_in },
                        { label: "Stok masuk", value: r.entered_in },
                        { label: "Adjustment in", value: r.adjustment_in },
                      ]}
                    />
                    <Cell
                      value={r.transfer_in}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="transfer_in"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.transfer_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="transfer_out"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.transfer_loss}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="transfer_loss"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.sold}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="sold"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.expired_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="expired"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.compliment_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="compliment"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.tester_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="tester"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.damage_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="damage"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <Cell
                      value={r.adjustment_out}
                      unit={r.unit}
                      productId={r.product_id}
                      locationId={r.location_id}
                      date={date}
                      kind="adjustment_out"
                      productName={r.product_name}
                      locationLabel={locationLabel}
                    />
                    <CellNumeric
                      value={r.closing}
                      unit={r.unit}
                      strong
                    />
                  </TableRow>
                );
              })
            )}
            </TableBody>
          </table>

          <div ref={sentinelRef} className="h-6" />
          {!loading && rows.length > 0 ? (
            <div className="flex justify-center px-3 pb-4 text-sm text-muted-foreground">
              {loadingMore
                ? "Memuat baris berikutnya..."
                : hasMore
                  ? "Gulir tabel untuk memuat lagi"
                  : "Semua data sudah dimuat"}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function CellNumeric({
  value,
  unit,
  muted,
  strong,
}: {
  value: number;
  unit: string;
  muted?: boolean;
  strong?: boolean;
}) {
  return (
    <TableCell className={cn(
      "text-right tabular-nums",
      muted && "text-muted-foreground",
      strong && "font-medium",
    )}>
      {formatNumber(value)} <span className="text-xs text-muted-foreground">{unit}</span>
    </TableCell>
  );
}

function Cell({
  value,
  unit,
  productId,
  locationId,
  date,
  kind,
  productName,
  locationLabel,
  breakdown,
  filterKinds,
}: {
  value: number;
  unit: string;
  productId: string;
  locationId: string;
  date: string;
  kind: CellKind;
  productName: string;
  locationLabel: string;
  breakdown?: { label: string; value: number }[];
  filterKinds?: CellKind[];
}) {
  if (value === 0) {
    return (
      <TableCell className="text-right tabular-nums text-muted-foreground">
        —
      </TableCell>
    );
  }

  return (
    <TableCell className="text-right tabular-nums">
      <CellDrilldown
        productId={productId}
        locationId={locationId}
        date={date}
        kind={kind}
        productName={productName}
        locationLabel={locationLabel}
        breakdown={breakdown}
        filterKinds={filterKinds}
      >
        {(open) => (
          <button
            type="button"
            onClick={open}
            className="rounded-md px-1.5 py-0.5 font-medium tabular-nums hover:bg-accent hover:text-accent-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            title="Klik untuk melihat detail"
          >
            {formatNumber(value)}{" "}
            <span className="text-xs text-muted-foreground">{unit}</span>
          </button>
        )}
      </CellDrilldown>
    </TableCell>
  );
}
