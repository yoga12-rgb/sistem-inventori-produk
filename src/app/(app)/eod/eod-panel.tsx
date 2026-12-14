"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, RefreshCw, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import {
  formatJakartaDateLong,
  formatNumber,
  isValidJakartaDate,
  jakartaDayRangeIso,
  todayJakartaIso,
} from "@/lib/format";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { useMasterData } from "@/components/master-data-provider";
import { cn } from "@/lib/utils";

type SoldItem = {
  product_id: string;
  sku: string;
  name: string;
  unit: string;
  quantity: number;
};

type StockBatchSummary = { date: string; qty: number };
type StockItem = {
  product_id: string;
  sku: string;
  name: string;
  unit: string;
  total: number;
  batches: StockBatchSummary[];
};

type DisposalCategory =
  | "expired"
  | "compliment"
  | "tester"
  | "damage"
  | "adjustment";
type DisposalItem = {
  product_id: string;
  sku: string;
  name: string;
  unit: string;
  quantity: number;
};

type EodReport = {
  sold: SoldItem[];
  disposal?: Partial<Record<DisposalCategory, DisposalItem[]>>;
  stock_now: StockItem[];
};

type TransferLine = {
  code: string;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit: string;
  from_name: string;
  to_name: string;
  status: string;
};

const DISPOSAL_ORDER: DisposalCategory[] = [
  "expired",
  "compliment",
  "tester",
  "damage",
];

const DISPOSAL_LABEL: Record<DisposalCategory, string> = {
  expired: "Expired",
  compliment: "Compliment",
  tester: "Tester",
  damage: "Rusak",
  adjustment: "Adjustment",
};

const DISPOSAL_EMOJI: Record<DisposalCategory, string> = {
  expired: "❌",
  compliment: "🎁",
  tester: "🧪",
  damage: "🗑️",
  adjustment: "🔧",
};

const TRANSFER_TOGGLE_KEY = "eod-panel:include-transfer";

function formatBatchDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString("id-ID", { day: "2-digit", month: "short" });
}

function formatDateLong(iso: string): string {
  return formatJakartaDateLong(iso).replace(/^\S+,\s*/, "");
}

/**
 * Buat map product_id → category_sort dari master data.
 * Produk tanpa kategori diberi sort = 999 agar muncul paling akhir.
 */
function buildProductSortMap(
  products: Array<{ id: string; sort_order: number; category_id: string | null }>,
  categories: Array<{ id: string; sort: number }>,
): Map<string, number> {
  const catSort = new Map<string, number>();
  for (const c of categories) catSort.set(c.id, c.sort);

  const result = new Map<string, number>();
  for (const p of products) {
    result.set(
      p.id,
      p.sort_order ?? (p.category_id ? (catSort.get(p.category_id) ?? 999) : 999),
    );
  }
  return result;
}

function buildWaText(
  outletName: string,
  date: string,
  data: EodReport,
  transfers: TransferLine[],
  includeTransfer: boolean,
  master: ReturnType<typeof useMasterData>,
): string {
  const header = `Laporan Stock Abon Gulung Outlet ${outletName}`;
  const dateLine = formatDateLong(date);

  // Urut berdasarkan sort_order SKU, lalu nama produk
  const productSort = buildProductSortMap(master.products, master.categories);
  const compareBySortOrder = (
    a: { product_id?: string | null; name?: string; product_name?: string },
    b: { product_id?: string | null; name?: string; product_name?: string },
  ) => {
    const sortA = a.product_id ? (productSort.get(a.product_id) ?? 999) : 999;
    const sortB = b.product_id ? (productSort.get(b.product_id) ?? 999) : 999;
    if (sortA !== sortB) return sortA - sortB;
    return (a.name ?? a.product_name ?? "").localeCompare(
      b.name ?? b.product_name ?? "",
      "id",
    );
  };

  const sortedSold = [...data.sold].sort(compareBySortOrder);
  const sortedStock = [...data.stock_now].sort(compareBySortOrder);

  // ── STOCK TERJUAL ──
  const soldLines =
    sortedSold.length > 0
      ? sortedSold
          .map(
            (s) =>
              `✅ ${s.name} : ${formatNumber(Number(s.quantity))} ${s.unit}`,
          )
          .join("\n")
      : "Tidak ada transaksi.";

  const soldTotalsByUnit = new Map<string, number>();
  for (const s of sortedSold) {
    soldTotalsByUnit.set(
      s.unit,
      (soldTotalsByUnit.get(s.unit) ?? 0) + Number(s.quantity),
    );
  }
  const totalSummary =
    soldTotalsByUnit.size > 0
      ? Array.from(soldTotalsByUnit.entries())
          .map(([unit, qty]) => `${formatNumber(qty)} ${unit}`)
          .join(", ")
      : "0 pcs";
  const totalLine = `Total : (${totalSummary})`;

  // ── STOCK UPDATE ──
  const stockLines =
    sortedStock.length > 0
      ? sortedStock
          .map((s) => {
            const head = `✅ ${s.name} : ${formatNumber(Number(s.total))} ${s.unit}`;
            const sub = s.batches
              .map(
                (b) =>
                  `  Tanggal ${formatBatchDate(b.date)} : ${formatNumber(Number(b.qty))} ${s.unit}`,
              )
              .join("\n");
            return [head, sub].filter(Boolean).join("\n");
          })
          .join("\n")
      : "Stok kosong.";

  // ── DISPOSAL ──
  const disposalEntries = DISPOSAL_ORDER.flatMap<
    [DisposalCategory, DisposalItem[]]
  >((cat) => {
    const items = data.disposal?.[cat];
    return items && items.length > 0
      ? [[cat, [...items].sort(compareBySortOrder)]]
      : [];
  });

  const disposalLines =
    disposalEntries.length > 0
      ? disposalEntries
          .map(([cat, items]) => {
            const head = `${DISPOSAL_EMOJI[cat]} ${DISPOSAL_LABEL[cat]}`;
            const sub = items
              .map(
                (i) =>
                  `  ✅ ${i.name} : ${formatNumber(Number(i.quantity))} ${i.unit}`,
              )
              .join("\n");
            return [head, sub].filter(Boolean).join("\n");
          })
          .join("\n")
      : null;

  // ── TRANSFER STOCK ──
  const sortedTransfers = [...transfers].sort(compareBySortOrder);
  const transferLines =
    includeTransfer && sortedTransfers.length > 0
      ? sortedTransfers
          .map(
            (t) =>
              `✅ ${t.product_name} : ${formatNumber(Number(t.quantity))} ${t.unit} (${t.from_name} → ${t.to_name})`,
          )
          .join("\n")
      : null;

  // ── BUILD SECTIONS ──
  const sections: string[] = [
    header,
    dateLine,
    "",
    "‎STOCK TERJUAL:",
    soldLines,
    "",
    totalLine,
    "",
    "‎✨ STOCK UPDATE:",
    stockLines,
  ];

  if (disposalLines) {
    sections.push("", "Disposal :", disposalLines);
  }

  if (transferLines) {
    sections.push("", "Transfer stock :", transferLines);
  }

  return sections.join("\n");
}

export function EodPanel({
  allowedOutletIds,
  defaultOutletId,
}: {
  allowedOutletIds: string[];
  defaultOutletId: string;
}) {
  const master = useMasterData();
  const allowedSet = useMemo(
    () => new Set(allowedOutletIds),
    [allowedOutletIds],
  );
  const outlets = useMemo(
    () =>
      master.locations.filter(
        (l) => l.type === "outlet" && allowedSet.has(l.id),
      ),
    [master.locations, allowedSet],
  );

  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const toast = useToast();
  const requestIdRef = useRef(0);

  const [outletId, setOutletId] = useState<string>(defaultOutletId);
  const [date, setDate] = useState<string>(() => todayJakartaIso());
  const [includeTransfer, setIncludeTransfer] = useState<boolean>(true);
  const [filterReady, setFilterReady] = useState(false);
  const [report, setReport] = useState<EodReport | null>(null);
  const [transfers, setTransfers] = useState<TransferLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyOk, setCopyOk] = useState(false);

  const outlet = outlets.find((o) => o.id === outletId);

  // Sync toggle transfer dari localStorage setelah mount (tanggal selalu default hari ini).
  useEffect(() => {
    const syncId = window.setTimeout(() => {
      try {
        const savedTransfer = window.localStorage.getItem(TRANSFER_TOGGLE_KEY);
        if (savedTransfer !== null) setIncludeTransfer(savedTransfer !== "0");
      } catch {
        /* ignore */
      }
      setFilterReady(true);
    }, 0);
    return () => window.clearTimeout(syncId);
  }, []);

  useEffect(() => {
    if (!filterReady || typeof window === "undefined") return;
    window.localStorage.setItem(
      TRANSFER_TOGGLE_KEY,
      includeTransfer ? "1" : "0",
    );
  }, [filterReady, includeTransfer]);

  const loadData = useCallback(async () => {
    if (!outletId || !isValidJakartaDate(date)) {
      setReport(null);
      setTransfers([]);
      setError(null);
      setLoading(false);
      return;
    }
    const reqId = ++requestIdRef.current;
    setReport(null);
    setTransfers([]);
    setLoading(true);
    setError(null);

    try {
      const transferRange = jakartaDayRangeIso(date);
      const [
        { data: eodData, error: eodErr },
        { data: transferData, error: transferErr },
      ] = await Promise.all([
        supabase.rpc("fn_eod_report", {
          p_location_id: outletId,
          p_date: date,
        }),
        supabase
          .from("transfers")
          .select(
            `
          code,
          status,
          from_location:locations!transfers_from_location_id_fkey ( name ),
          to_location:locations!transfers_to_location_id_fkey ( name ),
          transfer_items (
            product_id,
            quantity,
            received_qty,
            product:products!transfer_items_product_id_fkey ( name, unit )
          )
        `,
          )
          .or(`from_location_id.eq.${outletId},to_location_id.eq.${outletId}`)
          .eq("status", "received")
          .gte("received_at", transferRange.start)
          .lt("received_at", transferRange.end)
          .order("received_at", { ascending: true }),
      ]);

      if (reqId !== requestIdRef.current) return;
      if (eodErr) {
        setReport(null);
        setTransfers([]);
        setError(eodErr.message);
        setLoading(false);
        return;
      }
      if (transferErr) {
        setReport(null);
        setTransfers([]);
        setError(transferErr.message);
        setLoading(false);
        return;
      }
      setReport(
        (eodData as EodReport) ?? { sold: [], disposal: {}, stock_now: [] },
      );

      const lines: TransferLine[] = [];
      if (transferData) {
        const raw = transferData as unknown as Array<{
          code: string;
          status: string;
          from_location: { name: string } | Array<{ name: string }> | null;
          to_location: { name: string } | Array<{ name: string }> | null;
          transfer_items: Array<{
            product_id: string;
            quantity: number;
            received_qty: number | null;
            product:
              | { name: string; unit: string }
              | Array<{ name: string; unit: string }>
              | null;
          }>;
        }>;
        for (const t of raw) {
          const fromLocation = Array.isArray(t.from_location)
            ? t.from_location[0]
            : t.from_location;
          const toLocation = Array.isArray(t.to_location)
            ? t.to_location[0]
            : t.to_location;
          const fromName = fromLocation?.name ?? "";
          const toName = toLocation?.name ?? "";
          for (const item of t.transfer_items) {
            const qty = Number(item.received_qty ?? item.quantity);
            if (!Number.isFinite(qty) || qty <= 0) continue;
            const prod = Array.isArray(item.product)
              ? item.product[0]
              : item.product;
            lines.push({
              code: t.code,
              product_id: item.product_id ?? null,
              product_name: prod?.name ?? "—",
              quantity: qty,
              unit: prod?.unit ?? "",
              from_name: fromName,
              to_name: toName,
              status: t.status,
            });
          }
        }
      }
      setTransfers(lines);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(String(err));
    }

    if (reqId === requestIdRef.current) {
      setLoading(false);
    }
  }, [supabase, outletId, date]);

  useEffect(() => {
    if (!filterReady) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    void loadData();
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [filterReady, loadData]);

  const productSort = useMemo(
    () => buildProductSortMap(master.products, master.categories),
    [master.products, master.categories],
  );
  const sortedSoldItems = useMemo(() => {
    if (!report?.sold) return [];
    return [...report.sold].sort((a, b) => {
      const sa = productSort.get(a.product_id) ?? 999;
      const sb = productSort.get(b.product_id) ?? 999;
      return sa - sb || a.name.localeCompare(b.name, "id");
    });
  }, [report, productSort]);
  const sortedStockItems = useMemo(() => {
    if (!report?.stock_now) return [];
    return [...report.stock_now].sort((a, b) => {
      const sa = productSort.get(a.product_id) ?? 999;
      const sb = productSort.get(b.product_id) ?? 999;
      return sa - sb || a.name.localeCompare(b.name, "id");
    });
  }, [report, productSort]);

  const text = useMemo(() => {
    if (loading || error || !report || !outlet) return "";
    return buildWaText(
      outlet.name,
      date,
      report,
      transfers,
      includeTransfer,
      master,
    );
  }, [loading, error, report, outlet, date, transfers, includeTransfer, master]);

  const disposalCount = useMemo(() => {
    if (!report?.disposal) return 0;
    return DISPOSAL_ORDER.reduce(
      (sum, cat) => sum + (report.disposal?.[cat]?.length ?? 0),
      0,
    );
  }, [report]);

  const soldTotalsSummary = useMemo(() => {
    if (!report?.sold || report.sold.length === 0) return "0 pcs";
    const byUnit = new Map<string, number>();
    for (const s of report.sold) {
      byUnit.set(s.unit, (byUnit.get(s.unit) ?? 0) + Number(s.quantity));
    }
    return Array.from(byUnit.entries())
      .map(([unit, qty]) => `${formatNumber(qty)} ${unit}`)
      .join(", ");
  }, [report]);

  const waUrl = text ? `https://wa.me/?text=${encodeURIComponent(text)}` : "#";
  const waTooLong = waUrl.length > 2000;

  async function handleCopy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopyOk(true);
      toast.success("Teks disalin ke clipboard");
      setTimeout(() => setCopyOk(false), 1600);
    } catch {
      toast.error(
        "Gagal menyalin teks",
        "Salin teks secara manual dari kotak pratinjau.",
      );
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Outlet</span>
          <Select
            value={outletId}
            onChange={(e) => setOutletId(e.currentTarget.value)}
            className="min-w-60"
            disabled={outlets.length === 1}
          >
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.code} — {o.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Tanggal</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.currentTarget.value)}
            className="h-10 rounded-md border border-input bg-background px-3 text-base"
          />
        </label>
        <Button variant="outline" size="sm" onClick={() => void loadData()}>
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          Muat ulang
        </Button>
      </div>

      <Switch
        checked={includeTransfer}
        onChange={(e) => setIncludeTransfer(e.currentTarget.checked)}
        label="Sertakan riwayat Transfer stock dalam laporan"
      />

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Pratinjau pesan WhatsApp</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <pre className="whitespace-pre-wrap rounded-md border bg-muted/30 p-4 font-sans text-sm leading-6">
              {text || (loading ? "Memuat…" : "Tidak ada data.")}
            </pre>
            <div className="flex flex-wrap gap-2">
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={!text || loading || Boolean(error)}
                className={cn(
                  "inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90",
                  (!text || loading || Boolean(error)) &&
                    "pointer-events-none opacity-60",
                )}
              >
                <Share2 className="h-4 w-4" />
                Bagikan ke WhatsApp
              </a>
              <Button
                variant="outline"
                onClick={handleCopy}
                disabled={!text || loading || Boolean(error)}
              >
                <Copy className="h-4 w-4" />
                {copyOk ? "Tersalin" : "Salin teks"}
              </Button>
            </div>
            {waTooLong ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
                Panjang tautan WhatsApp ({waUrl.length} karakter) melebihi batas
                aman URL browser. Gunakan tombol <strong>Salin teks</strong>{" "}
                lalu tempel langsung di WhatsApp agar laporan tidak terpotong.
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Tombol akan membuka WhatsApp; pilih kontak / grup tujuan secara
              manual.
            </p>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle>
                STOCK TERJUAL{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({report?.sold.length ?? 0} produk)
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {!report || report.sold.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Belum ada transaksi.
                </p>
              ) : (
                <div className="space-y-2">
                  <ul className="divide-y">
                    {sortedSoldItems.map((s) => (
                      <li
                        key={s.product_id}
                        className="flex items-center justify-between py-2 text-sm"
                      >
                        <span>✅ {s.name}</span>
                        <span className="font-medium tabular-nums">
                          {formatNumber(Number(s.quantity))} {s.unit}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="border-t pt-2 text-right text-sm font-semibold">
                    Total : ({soldTotalsSummary})
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>
                Disposal{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({disposalCount} produk)
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {disposalCount === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Tidak ada barang yang dibuang.
                </p>
              ) : (
                <ul className="space-y-3">
                  {DISPOSAL_ORDER.map((cat) => {
                    const items = report?.disposal?.[cat] ?? [];
                    if (items.length === 0) return null;
                    const sortedItems = [...items].sort((a, b) => {
                      const sa = productSort.get(a.product_id) ?? 999;
                      const sb = productSort.get(b.product_id) ?? 999;
                      return sa - sb || a.name.localeCompare(b.name, "id");
                    });
                    return (
                      <li key={cat}>
                        <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                          {DISPOSAL_EMOJI[cat]} {DISPOSAL_LABEL[cat]}
                        </div>
                        <ul className="mt-1 divide-y">
                          {sortedItems.map((i) => (
                            <li
                              key={`${cat}-${i.product_id}`}
                              className="flex items-center justify-between py-1.5 text-sm"
                            >
                              <span>✅ {i.name}</span>
                              <span className="font-medium tabular-nums">
                                {formatNumber(Number(i.quantity))} {i.unit}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle>
                Stok akhir{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({report?.stock_now.length ?? 0} produk)
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {!report || report.stock_now.length === 0 ? (
                <p className="text-sm text-muted-foreground">Stok kosong.</p>
              ) : (
                <ul className="space-y-3">
                  {sortedStockItems.map((s) => (
                    <li key={s.product_id}>
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium">✅ {s.name}</span>
                        <span className="tabular-nums">
                          {formatNumber(Number(s.total))} {s.unit}
                        </span>
                      </div>
                      <ul className="mt-1 ml-4 space-y-0.5 text-xs text-muted-foreground">
                        {s.batches.map((b, i) => (
                          <li
                            key={`${b.date}-${i}`}
                            className="flex items-center justify-between"
                          >
                            <span>Tanggal {formatBatchDate(b.date)}</span>
                            <span className="tabular-nums">
                              {formatNumber(Number(b.qty))} {s.unit}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
