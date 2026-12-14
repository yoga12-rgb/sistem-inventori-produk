"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Factory,
  MessageCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { useMasterData } from "@/components/master-data-provider";
import { downloadCsv, toCsv } from "@/lib/csv";
import { formatNumber, todayJakartaIso } from "@/lib/format";
import {
  computeProductionPlan,
  filterProductionPlanCategories,
  filterProductionPlanProducts,
  formatIsoDateLongId,
  formatProductionWhatsApp,
  getDefaultProductionSession,
  shiftIsoDate,
  type ForecastInputs,
  type HolidayEntry,
  type ProductionShift,
} from "@/lib/production-forecast";
import {
  DEFAULT_KITCHEN_ORDER_CONFIG,
  computeKitchenOrderSummary,
  formatKitchenOrderWhatsApp,
  formatLoyangCount,
  mergeKitchenOrderConfig,
  roundPlanQuantitiesForKitchen,
  type KitchenOrderConfig,
} from "@/lib/production-kitchen-order";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  deleteNationalHolidayAction,
  saveKitchenOrderConfigAction,
  saveNationalHolidayAction,
} from "./actions";

const EMPTY_INPUTS: ForecastInputs = {
  sales_by_day: [],
  active_sale_dates: [],
  outlet_stock: [],
  in_transit: [],
  holidays: [],
  baselines: [],
};

const stickyHeadClass =
  "sticky top-0 z-10 bg-card shadow-[0_1px_0_var(--border)]";

function defaultOrderTitleForShift(shift: ProductionShift): string {
  return shift === "morning" ? "Orderan ke-1" : "Orderan ke-2";
}

export function ProductionPlan({
  active,
  onApplyToProduction,
}: {
  active: boolean;
  onApplyToProduction: (
    items: Array<{ product_id: string; quantity: number }>,
  ) => void;
}) {
  const { locations, categories, products } = useMasterData();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const toast = useToast();

  const outlets = useMemo(
    () => locations.filter((l) => l.type === "outlet"),
    [locations],
  );
  const centralKitchenIds = useMemo(
    () =>
      locations
        .filter((l) => l.type === "central_kitchen")
        .map((l) => l.id),
    [locations],
  );
  const planCategories = useMemo(
    () => filterProductionPlanCategories(categories),
    [categories],
  );
  const planProducts = useMemo(
    () => filterProductionPlanProducts(products, categories),
    [categories, products],
  );

  // Init deterministik untuk SSR, lalu sinkronkan ke sesi 07:00/15:00 WIB saat mount.
  const [targetDate, setTargetDate] = useState<string>(todayJakartaIso());
  const [shift, setShift] = useState<ProductionShift>("morning");
  const [orderTitle, setOrderTitle] = useState<string>("Orderan ke-1");
  const [sessionReady, setSessionReady] = useState(false);

  const [lookbackDays, setLookbackDays] = useState<number>(56);
  const [bufferPct, setBufferPct] = useState<number>(15);
  const [holidayBoosterPct, setHolidayBoosterPct] = useState<number>(10);
  const [subtractCpStock, setSubtractCpStock] = useState<boolean>(true);
  const [roundToLoyang, setRoundToLoyang] = useState<boolean>(true);
  const [onlyNeedProduction, setOnlyNeedProduction] = useState<boolean>(false);

  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [manualOverrides, setManualOverrides] = useState<
    Record<string, number>
  >({});
  const [productionOverrides, setProductionOverrides] = useState<
    Record<string, number>
  >({});

  const [inputs, setInputs] = useState<ForecastInputs>(EMPTY_INPUTS);
  const [kitchenConfig, setKitchenConfig] = useState<KitchenOrderConfig>(
    DEFAULT_KITCHEN_ORDER_CONFIG,
  );
  const [configLoaded, setConfigLoaded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);
  const [editingCell, setEditingCell] = useState<{
    key: string;
    value: string;
  } | null>(null);

  const [holidaysOpen, setHolidaysOpen] = useState<boolean>(false);
  const [configOpen, setConfigOpen] = useState<boolean>(false);
  const [waPreview, setWaPreview] = useState<{
    kind: "kitchen" | "outlet";
    text: string;
  } | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      const def = getDefaultProductionSession();
      setTargetDate(def.date);
      setShift(def.shift);
      setOrderTitle(defaultOrderTitleForShift(def.shift));
      setSessionReady(true);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!active || !sessionReady) return;

    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        setError(null);
        try {
          const [rpcRes, cfgRes] = await Promise.all([
            supabase.rpc("fn_production_forecast_inputs", {
              p_target_date: targetDate,
              p_shift: shift,
              p_lookback_days: lookbackDays,
            }),
            supabase
              .from("app_settings")
              .select("value")
              .eq("key", "production_kitchen_order")
              .maybeSingle(),
          ]);
          if (cancelled) return;
          if (rpcRes.error) {
            setInputs(EMPTY_INPUTS);
            setError(rpcRes.error.message);
            return;
          }
          const raw = (rpcRes.data ?? {}) as Partial<ForecastInputs>;
          setInputs({
            sales_by_day: Array.isArray(raw.sales_by_day) ? raw.sales_by_day : [],
            active_sale_dates: Array.isArray(raw.active_sale_dates)
              ? raw.active_sale_dates
              : [],
            outlet_stock: Array.isArray(raw.outlet_stock) ? raw.outlet_stock : [],
            in_transit: Array.isArray(raw.in_transit) ? raw.in_transit : [],
            holidays: Array.isArray(raw.holidays) ? raw.holidays : [],
            baselines: Array.isArray(raw.baselines) ? raw.baselines : [],
          });
          if (cfgRes.error) {
            setConfigLoaded(false);
            setError((prev) =>
              prev ?? `Gagal memuat konfigurasi Resep & Loyang: ${cfgRes.error.message}`,
            );
          } else {
            if (cfgRes.data) {
              setKitchenConfig(mergeKitchenOrderConfig(cfgRes.data.value));
            }
            setConfigLoaded(true);
          }
        } catch (err) {
          if (cancelled) return;
          setInputs(EMPTY_INPUTS);
          setConfigLoaded(false);
          setError(
            err instanceof Error ? err.message : "Gagal memuat rencana produksi.",
          );
        } finally {
          if (!cancelled) {
            setLoading(false);
          }
        }
      })();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [active, lookbackDays, reloadTick, sessionReady, shift, supabase, targetDate]);

  const basePlan = useMemo(
    () =>
      computeProductionPlan({
        targetDate,
        shift,
        outlets,
        centralKitchenIds,
        products: planProducts,
        inputs,
        bufferPct,
        holidayBoosterPct,
        morningSharePct: kitchenConfig.morningSharePct,
        subtractCpStock,
        manualOverrides,
      }),
    [
      bufferPct,
      centralKitchenIds,
      holidayBoosterPct,
      inputs,
      kitchenConfig.morningSharePct,
      manualOverrides,
      outlets,
      planProducts,
      shift,
      subtractCpStock,
      targetDate,
    ],
  );

  // Terapkan pembulatan kelipatan loyang & resep (opsional) dan edit manual kolom Order Produksi.
  const rowsWithKitchenQty = useMemo(() => {
    const roundedMap = roundToLoyang
      ? roundPlanQuantitiesForKitchen(
          basePlan.rows.map((r) => ({
            id: r.product.id,
            sku: r.product.sku,
            rawQty: r.recommendedProductionQty,
          })),
          kitchenConfig,
        )
      : null;

    return basePlan.rows.map((row) => {
      const autoRounded = roundedMap
        ? (roundedMap.get(row.product.id) ?? 0)
        : row.recommendedProductionQty;
      const overrideVal = productionOverrides[row.product.id];
      const hasProdOverride =
        typeof overrideVal === "number" &&
        Number.isFinite(overrideVal) &&
        overrideVal >= 0;
      const finalProductionQty = hasProdOverride
        ? Math.floor(overrideVal)
        : autoRounded;

      return {
        ...row,
        autoRoundedProductionQty: autoRounded,
        finalProductionQty,
        hasProdOverride,
      };
    });
  }, [
    basePlan.rows,
    kitchenConfig,
    productionOverrides,
    roundToLoyang,
  ]);

  const kitchenSummary = useMemo(
    () =>
      computeKitchenOrderSummary(
        rowsWithKitchenQty.map((r) => ({
          sku: r.product.sku,
          qty: r.finalProductionQty,
        })),
        kitchenConfig,
      ),
    [kitchenConfig, rowsWithKitchenQty],
  );

  const productionTotals = useMemo(() => {
    let totalProductsToProduce = 0;
    let totalUnitsToProduce = 0;
    for (const r of rowsWithKitchenQty) {
      if (r.finalProductionQty > 0) {
        totalProductsToProduce += 1;
        totalUnitsToProduce += r.finalProductionQty;
      }
    }
    return { totalProductsToProduce, totalUnitsToProduce };
  }, [rowsWithKitchenQty]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rowsWithKitchenQty.filter((r) => {
      if (categoryFilter === "none" && r.product.category_id != null) {
        return false;
      }
      if (
        categoryFilter !== "all" &&
        categoryFilter !== "none" &&
        r.product.category_id !== categoryFilter
      ) {
        return false;
      }
      if (onlyNeedProduction && r.finalProductionQty <= 0) {
        return false;
      }
      if (!q) return true;
      return (
        r.product.name.toLowerCase().includes(q) ||
        r.product.sku.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, onlyNeedProduction, query, rowsWithKitchenQty]);

  const overrideCount =
    Object.keys(manualOverrides).length +
    Object.keys(productionOverrides).length;

  const outletsWithoutHistory = useMemo(
    () =>
      outlets.filter((o) => {
        const meta = basePlan.outletMetaById[o.id];
        return (meta?.totalShiftDays ?? 0) === 0 && !meta?.hasBaseline;
      }),
    [outlets, basePlan.outletMetaById],
  );
  const outletsUsingBaseline = useMemo(
    () =>
      outlets.filter((o) => {
        const meta = basePlan.outletMetaById[o.id];
        return meta?.hasBaseline && (meta.fallbackUsed || meta.sampleCount < 4);
      }),
    [outlets, basePlan.outletMetaById],
  );
  const outletsUsingFallback = useMemo(
    () => outlets.filter((o) => basePlan.outletMetaById[o.id]?.fallbackUsed),
    [outlets, basePlan.outletMetaById],
  );

  const handleDateChange = (nextDate: string) => {
    setTargetDate(nextDate);
    setManualOverrides({});
    setProductionOverrides({});
  };

  const handleShiftChange = (nextShift: ProductionShift) => {
    setShift(nextShift);
    setOrderTitle(defaultOrderTitleForShift(nextShift));
    setManualOverrides({});
    setProductionOverrides({});
  };

  const handleOverrideChange = (
    productId: string,
    outletId: string,
    rawValue: string,
  ) => {
    const key = `${productId}:${outletId}`;
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setManualOverrides((prev) => {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setManualOverrides((prev) => ({
      ...prev,
      [key]: Math.floor(parsed),
    }));
  };

  const handleProductionOverrideChange = (
    productId: string,
    rawValue: string,
  ) => {
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setProductionOverrides((prev) => {
        if (!(productId in prev)) return prev;
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setProductionOverrides((prev) => ({
      ...prev,
      [productId]: Math.floor(parsed),
    }));
  };

  const openKitchenWaPreview = () => {
    const text = formatKitchenOrderWhatsApp({
      orderTitle,
      items: rowsWithKitchenQty.map((r) => ({
        sku: r.product.sku,
        name: r.product.name,
        categoryName: r.product.category?.name ?? null,
        qty: r.finalProductionQty,
      })),
      config: kitchenConfig,
    });
    setWaPreview({ kind: "kitchen", text });
  };

  const openOutletWaPreview = () => {
    const adjustedPlan = {
      ...basePlan,
      rows: rowsWithKitchenQty.map((r) => ({
        ...r,
        recommendedProductionQty: r.finalProductionQty,
      })),
    };
    const text = formatProductionWhatsApp(adjustedPlan, {
      outlets,
      bufferPct,
      holidayBoosterPct,
      subtractCpStock,
    });
    setWaPreview({ kind: "outlet", text });
  };

  const handleCopyPreviewText = async () => {
    if (!waPreview) return;
    try {
      await navigator.clipboard.writeText(waPreview.text);
      toast.success("Teks WA disalin", "Siap ditempel ke WhatsApp.");
    } catch {
      toast.error("Gagal menyalin", "Browser menolak akses clipboard.");
    }
  };

  const handleSendPreviewWa = () => {
    if (!waPreview) return;
    window.open(
      `https://wa.me/?text=${encodeURIComponent(waPreview.text)}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  const handleExportCsv = () => {
    if (rowsWithKitchenQty.length === 0) return;
    const headers = [
      "Tanggal Target",
      "Sesi",
      "Pola Hari",
      "Buffer (%)",
      "SKU",
      "Produk",
      "Satuan",
      ...outlets.flatMap((o) => [
        `${o.code} Prediksi`,
        `${o.code} Stok`,
        `${o.code} OTW`,
        `${o.code} Order`,
      ]),
      "Total Outlet",
      "Stok CP",
      "Saran Produksi",
    ];
    const shiftText = shift === "morning" ? "Pagi 07:00" : "Sore 15:00";
    const dayText =
      basePlan.targetInfo.dayType === "holiday"
        ? `Libur Nasional (${basePlan.targetInfo.holidayName})`
        : basePlan.targetInfo.dayType === "weekend"
          ? "Weekend"
          : "Weekday";

    const dataRows = rowsWithKitchenQty.map((r) => [
      targetDate,
      shiftText,
      dayText,
      bufferPct,
      r.product.sku,
      r.product.name,
      r.product.unit,
      ...outlets.flatMap((o) => {
        const a = r.allocations[o.id];
        return [
          a?.targetDemand ?? 0,
          a?.currentStock ?? 0,
          a?.inTransitQty ?? 0,
          a?.finalQty ?? 0,
        ];
      }),
      r.totalOutletNeed,
      r.cpStock,
      r.finalProductionQty,
    ]);

    downloadCsv(
      `rencana-produksi-${targetDate}-${shift === "morning" ? "pagi" : "sore"}.csv`,
      toCsv(headers, dataRows),
    );
    toast.success("CSV diunduh", "Rencana produksi berhasil diekspor.");
  };

  const handleCreateProductionDraft = () => {
    const items = rowsWithKitchenQty
      .filter((r) => r.finalProductionQty > 0)
      .map((r) => ({
        product_id: r.product.id,
        quantity: r.finalProductionQty,
      }));
    if (items.length === 0) {
      toast.info("Tidak ada produksi", "Semua item berjumlah 0.");
      return;
    }
    onApplyToProduction(items);
  };

  const dayBadge =
    basePlan.targetInfo.dayType === "holiday" ? (
      <Badge variant="warning">
        Libur Nasional: {basePlan.targetInfo.holidayName}
      </Badge>
    ) : basePlan.targetInfo.dayType === "weekend" ? (
      <Badge variant="warning">Weekend (Jumat–Minggu)</Badge>
    ) : (
      <Badge variant="outline">Weekday (Senin–Kamis)</Badge>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Toolbar pengaturan sesi & parameter prediksi */}
      <div className="flex flex-shrink-0 flex-col gap-2.5 border-b pb-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="flex items-end gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Hari sebelumnya"
              onClick={() => handleDateChange(shiftIsoDate(targetDate, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Tanggal target
              </span>
              <input
                type="date"
                value={targetDate}
                onChange={(e) => {
                  if (e.currentTarget.value) {
                    handleDateChange(e.currentTarget.value);
                  }
                }}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
              />
            </label>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Hari berikutnya"
              onClick={() => handleDateChange(shiftIsoDate(targetDate, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Sesi produksi
            </span>
            <div className="inline-flex h-10 items-center gap-1 rounded-md border bg-background p-1">
              <button
                type="button"
                onClick={() => handleShiftChange("morning")}
                className={cn(
                  "h-8 rounded px-3 text-xs font-medium transition-colors",
                  shift === "morning"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Pagi 07:00
              </button>
              <button
                type="button"
                onClick={() => handleShiftChange("afternoon")}
                className={cn(
                  "h-8 rounded px-3 text-xs font-medium transition-colors",
                  shift === "afternoon"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Sore 15:00
              </button>
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Judul Order WA
            </span>
            <Input
              value={orderTitle}
              onChange={(e) => setOrderTitle(e.currentTarget.value)}
              placeholder="Orderan ke-1"
              maxLength={40}
              className="h-10 w-36"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Histori
            </span>
            <Select
              value={String(lookbackDays)}
              onChange={(e) => setLookbackDays(Number(e.currentTarget.value))}
              className="w-24"
            >
              <option value="28">4 mgg</option>
              <option value="56">8 mgg</option>
              <option value="84">12 mgg</option>
            </Select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Buffer %
            </span>
            <Input
              type="number"
              min={0}
              max={100}
              step={5}
              inputMode="numeric"
              value={bufferPct}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                setBufferPct(
                  Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0,
                );
              }}
              className="h-10 w-20 text-right tabular-nums"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Booster Libur %
            </span>
            <Input
              type="number"
              min={0}
              max={100}
              step={5}
              inputMode="numeric"
              value={holidayBoosterPct}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                setHolidayBoosterPct(
                  Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0,
                );
              }}
              className={cn(
                "h-10 w-24 text-right tabular-nums",
                basePlan.targetInfo.dayType === "holiday" && "border-warning",
              )}
            />
          </label>

          <div className="flex flex-wrap items-center gap-3 pb-1">
            <Switch
              checked={subtractCpStock}
              onChange={(e) => setSubtractCpStock(e.currentTarget.checked)}
              label="Kurangi stok CP"
            />
            <Switch
              checked={roundToLoyang}
              onChange={(e) => setRoundToLoyang(e.currentTarget.checked)}
              label="Bulatkan loyang/resep"
            />
            <Switch
              checked={onlyNeedProduction}
              onChange={(e) => setOnlyNeedProduction(e.currentTarget.checked)}
              label="Hanya yg produksi"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-foreground">
              {formatIsoDateLongId(targetDate)}
            </span>
            {dayBadge}
            <span className="text-xs text-muted-foreground">
              Jendela jual{" "}
              {shift === "morning"
                ? "07:00 – 15:00 WIB"
                : "15:00 – 07:00 WIB (+1 hari)"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setHolidaysOpen(true)}
            >
              <CalendarDays className="h-4 w-4" />
              Hari Libur ({inputs.holidays.length})
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfigOpen(true)}
              disabled={loading || !configLoaded}
            >
              <Settings2 className="h-4 w-4" />
              Resep &amp; Loyang
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setReloadTick((n) => n + 1)}
              disabled={loading}
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
              Muat ulang
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openKitchenWaPreview}
              disabled={loading}
            >
              <MessageCircle className="h-4 w-4" />
              WA Dapur
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openOutletWaPreview}
              disabled={loading}
            >
              <Send className="h-4 w-4" />
              WA Outlet
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleExportCsv}
              disabled={loading || rowsWithKitchenQty.length === 0}
            >
              <Download className="h-4 w-4" />
              CSV
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleCreateProductionDraft}
              disabled={loading || productionTotals.totalProductsToProduce === 0}
            >
              <Factory className="h-4 w-4" />
              Catat Produksi ({productionTotals.totalProductsToProduce})
            </Button>
          </div>
        </div>

        {/* Ringkasan Dapur: Total Loyang Abon Gulung, Resep Bolu Susu, Durian Sobek & Gramasi Abon */}
        {kitchenSummary.totalAbonRegularEq > 0 ||
        kitchenSummary.boluTotalBoxes > 0 ||
        kitchenSummary.durianRegularEq > 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
            {kitchenSummary.totalAbonRegularEq > 0 ? (
              <>
                <Badge variant="default" className="font-semibold">
                  Total {formatLoyangCount(kitchenSummary.totalLoyang)} Loyang
                </Badge>
                <span className="text-muted-foreground">
                  Abon Gulung (
                  {formatLoyangCount(kitchenSummary.totalAbonRegularEq)} eq ·{" "}
                  {kitchenConfig.boxesPerLoyang} box/loyang):
                </span>
                {kitchenSummary.soEq > 0 ? (
                  <Badge variant="outline" className="tabular-nums">
                    SO B: {formatNumber(kitchenSummary.soBottomTotalGrams)}g · SO
                    A: {formatNumber(kitchenSummary.soTopTotalGrams)}g
                  </Badge>
                ) : null}
                {kitchenSummary.spEq > 0 ? (
                  <Badge variant="outline" className="tabular-nums">
                    SP B: {formatNumber(kitchenSummary.spBottomTotalGrams)}g · SP
                    A: {formatNumber(kitchenSummary.spTopTotalGrams)}g
                  </Badge>
                ) : null}
                {kitchenSummary.aoEq > 0 ? (
                  <Badge variant="outline" className="tabular-nums">
                    AO: {formatNumber(kitchenSummary.aoTotalGrams)}g
                  </Badge>
                ) : null}
                {kitchenSummary.apEq > 0 ? (
                  <Badge variant="outline" className="tabular-nums">
                    AP: {formatNumber(kitchenSummary.apTotalGrams)}g
                  </Badge>
                ) : null}
              </>
            ) : null}

            {kitchenSummary.boluTotalBoxes > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="default" className="font-semibold tabular-nums">
                  Bolu Susu: {formatLoyangCount(kitchenSummary.boluTotalRecipes)}{" "}
                  Resep ({formatLoyangCount(kitchenSummary.boluTotalLoyang)}{" "}
                  Loyang · {formatNumber(kitchenSummary.boluTotalBoxes)} box)
                </Badge>
                {!kitchenSummary.boluIsRecipeBalanced ? (
                  <Badge variant="warning" className="tabular-nums">
                    Belum genap kelipatan {kitchenConfig.boluBoxesPerLoyang} box/rasa
                    &amp;{" "}
                    {kitchenConfig.boluBoxesPerLoyang *
                      kitchenConfig.boluLoyangPerRecipe}{" "}
                    box/resep
                  </Badge>
                ) : null}
              </div>
            ) : null}

            {kitchenSummary.durianRegularEq > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="font-semibold tabular-nums">
                  Durian Sobek:{" "}
                  {formatLoyangCount(kitchenSummary.durianTotalRecipes)} Resep (
                  {formatLoyangCount(kitchenSummary.durianRegularEq)} eq DS)
                </Badge>
                {!kitchenSummary.durianIsRecipeBalanced ? (
                  <Badge variant="warning" className="tabular-nums">
                    Belum genap kelipatan 1 resep (
                    {kitchenConfig.durianBoxesPerRecipe} DS /{" "}
                    {kitchenConfig.durianBoxesPerRecipe * 2} DSM)
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Filter cari & kategori + info fallback */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder="Cari produk atau SKU..."
              className="h-9 pl-9"
            />
          </div>

          {planCategories.length > 0 ? (
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5">
              <button
                type="button"
                onClick={() => setCategoryFilter("all")}
                className={cn(
                  "inline-flex min-h-9 flex-shrink-0 items-center rounded-full border px-3 text-xs font-medium transition-colors",
                  categoryFilter === "all"
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:bg-accent",
                )}
              >
                Semua
              </button>
              {planCategories.map((c) => {
                const isActive = categoryFilter === c.id;
                const style =
                  isActive && c.color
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
                      "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                      isActive
                        ? c.color
                          ? "text-foreground"
                          : "border-primary/40 bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:bg-accent",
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
                    <span>{c.name}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {overrideCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setManualOverrides({});
                setProductionOverrides({});
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset edit ({overrideCount})
            </Button>
          ) : null}

          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            Total produksi:{" "}
            <strong className="text-foreground">
              {formatNumber(productionTotals.totalUnitsToProduce)} unit
            </strong>{" "}
            ({productionTotals.totalProductsToProduce} varian)
          </span>
        </div>

        {outletsUsingBaseline.length > 0 ||
        outletsWithoutHistory.length > 0 ||
        outletsUsingFallback.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <MessageCircle className="h-4 w-4 flex-shrink-0 text-primary" />
            <span>
              {outletsUsingBaseline.length > 0
                ? `Prediksi memakai baseline Sep–Des 2026 (Pagi ${kitchenConfig.morningSharePct}% / Sore ${100 - kitchenConfig.morningSharePct}%) dan otomatis beralih penuh ke POS live setelah 4 sesi tercatat. `
                : null}
              {outletsWithoutHistory.length > 0
                ? `Belum ada data sesi ini maupun baseline untuk: ${outletsWithoutHistory.map((o) => o.code).join(", ")}. `
                : null}
              {outletsUsingFallback.length > 0
                ? `Histori ${basePlan.targetInfo.historyGroup === "weekend_or_holiday" ? "akhir pekan/libur" : "weekday"} belum cukup untuk ${outletsUsingFallback.map((o) => o.code).join(", ")}, memakai seluruh hari sesi sebagai estimasi.`
                : null}
            </span>
          </div>
        ) : null}

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>

      {/* Tabel Matriks Rencana Produksi */}
      {outlets.length === 0 ? (
        <EmptyState
          title="Belum ada outlet aktif"
          description="Tambahkan minimal satu lokasi bertipe Outlet di Master Data."
        />
      ) : visibleRows.length === 0 && !loading ? (
        <EmptyState
          icon={Factory}
          title="Tidak ada item ditampilkan"
          description="Matikan filter 'Hanya yg produksi' atau ubah kata kunci pencarian."
        />
      ) : (
        <div className="min-h-[16rem] flex-1 overflow-auto rounded-lg border bg-background/40">
          <table className="w-full min-w-[52rem] caption-bottom text-sm">
            <TableHeader>
              <TableRow>
                <TableHead
                  className={cn(
                    stickyHeadClass,
                    "left-0 z-20 w-24 min-w-20 shadow-[1px_1px_0_var(--border)]",
                  )}
                >
                  SKU
                </TableHead>
                {outlets.map((o) => {
                  const meta = basePlan.outletMetaById[o.id];
                  const subtitle = !meta
                    ? "0 hari"
                    : !meta.fallbackUsed && meta.sampleCount >= 4
                      ? `${meta.sampleCount} hari live`
                      : !meta.fallbackUsed &&
                          meta.sampleCount > 0 &&
                          meta.hasBaseline
                        ? `${meta.sampleCount} live + baseline`
                        : meta.hasBaseline
                          ? "Baseline Sep–Des"
                          : `${meta.sampleCount} hari sample${meta.fallbackUsed ? " *" : ""}`;
                  return (
                    <TableHead
                      key={o.id}
                      className={cn(stickyHeadClass, "min-w-36 text-right")}
                    >
                      <div>{o.code}</div>
                      <div className="text-[11px] font-normal text-muted-foreground">
                        {subtitle}
                      </div>
                    </TableHead>
                  );
                })}
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Total Outlet
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "text-right")}>
                  Stok CP
                </TableHead>
                <TableHead className={cn(stickyHeadClass, "min-w-32 text-right")}>
                  Order Produksi
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <TableRow key={idx}>
                    <TableCell colSpan={outlets.length + 4} className="py-4">
                      <div className="h-5 animate-pulse rounded bg-muted" />
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                visibleRows.map((row) => (
                  <TableRow key={row.product.id}>
                    <TableCell className="sticky left-0 z-10 bg-card shadow-[1px_0_0_var(--border)]">
                      <span
                        className="font-mono text-sm font-semibold"
                        title={row.product.name}
                      >
                        {row.product.sku}
                      </span>
                    </TableCell>

                    {outlets.map((o) => {
                      const alloc = row.allocations[o.id];
                      const overrideKey = `${row.product.id}:${o.id}`;
                      const cellKey = `outlet:${overrideKey}`;
                      const hasOverride = overrideKey in manualOverrides;
                      const displayValue =
                        editingCell?.key === cellKey
                          ? editingCell.value
                          : String(alloc?.finalQty ?? 0);
                      return (
                        <TableCell key={o.id} className="align-top text-right">
                          <div className="flex flex-col items-end gap-1">
                            <Input
                              type="number"
                              min={0}
                              step={1}
                              inputMode="numeric"
                              aria-label={`Order ${row.product.name} untuk ${o.code}`}
                              value={displayValue}
                              onChange={(e) => {
                                const val = e.currentTarget.value;
                                setEditingCell({ key: cellKey, value: val });
                                handleOverrideChange(row.product.id, o.id, val);
                              }}
                              onBlur={() =>
                                setEditingCell((prev) =>
                                  prev?.key === cellKey ? null : prev,
                                )
                              }
                              className={cn(
                                "h-9 w-20 text-right tabular-nums",
                                hasOverride &&
                                  "border-primary ring-1 ring-primary/30",
                              )}
                            />
                            <div className="text-[11px] leading-tight text-muted-foreground tabular-nums">
                              Pred {alloc?.targetDemand ?? 0} · Stok{" "}
                              {alloc?.currentStock ?? 0}
                              {(alloc?.inTransitQty ?? 0) > 0
                                ? ` · OTW ${alloc.inTransitQty}`
                                : ""}
                            </div>
                          </div>
                        </TableCell>
                      );
                    })}

                    <TableCell className="text-right font-medium tabular-nums">
                      {formatNumber(row.totalOutletNeed)}
                    </TableCell>

                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatNumber(row.cpStock)}
                    </TableCell>

                    <TableCell className="align-top text-right tabular-nums">
                      <div className="flex flex-col items-end gap-1">
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          inputMode="numeric"
                          aria-label={`Order produksi ${row.product.name}`}
                          value={
                            editingCell?.key === `prod:${row.product.id}`
                              ? editingCell.value
                              : String(row.finalProductionQty)
                          }
                          onChange={(e) => {
                            const val = e.currentTarget.value;
                            const key = `prod:${row.product.id}`;
                            setEditingCell({ key, value: val });
                            handleProductionOverrideChange(row.product.id, val);
                          }}
                          onBlur={() => {
                            const key = `prod:${row.product.id}`;
                            setEditingCell((prev) =>
                              prev?.key === key ? null : prev,
                            );
                          }}
                          className={cn(
                            "h-9 w-24 text-right font-semibold tabular-nums",
                            row.hasProdOverride
                              ? "border-primary ring-1 ring-primary/40"
                              : row.finalProductionQty > 0
                                ? "border-primary/50 bg-primary/5"
                                : undefined,
                          )}
                        />
                        {roundToLoyang &&
                        row.autoRoundedProductionQty !==
                          row.recommendedProductionQty ? (
                          <span className="text-[11px] text-muted-foreground">
                            Butuh {row.recommendedProductionQty} → loyang{" "}
                            {row.autoRoundedProductionQty}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </table>
        </div>
      )}

      <ManageHolidaysModal
        open={holidaysOpen}
        onOpenChange={setHolidaysOpen}
        holidays={inputs.holidays}
        onChanged={() => setReloadTick((n) => n + 1)}
      />

      <KitchenConfigModal
        key={configOpen ? "open" : "closed"}
        open={configOpen}
        onOpenChange={setConfigOpen}
        config={kitchenConfig}
        onSaved={(nextCfg) => {
          setKitchenConfig(nextCfg);
          setReloadTick((n) => n + 1);
        }}
      />

      <Modal
        open={waPreview !== null}
        onOpenChange={(open) => {
          if (!open) setWaPreview(null);
        }}
        title={
          waPreview?.kind === "kitchen"
            ? "Preview WhatsApp Order Dapur"
            : "Preview WhatsApp Rincian Outlet"
        }
        description="Periksa kembali teks pesanan sebelum disalin atau dikirim ke WhatsApp."
        className="max-w-lg"
      >
        {waPreview ? (
          <div className="space-y-4">
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
              {waPreview.text}
            </pre>
            {`https://wa.me/?text=${encodeURIComponent(waPreview.text)}`.length > 2000 ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
                Panjang tautan WhatsApp melebihi batas aman URL browser. Gunakan
                tombol <strong>Salin Teks</strong> lalu tempel langsung di WhatsApp
                agar pesan tidak terpotong.
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setWaPreview(null)}
              >
                Tutup
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleCopyPreviewText()}
              >
                <Copy className="h-4 w-4" />
                Salin Teks
              </Button>
              <Button type="button" onClick={handleSendPreviewWa}>
                <Send className="h-4 w-4" />
                Kirim via WhatsApp
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function KitchenConfigModal({
  open,
  onOpenChange,
  config,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: KitchenOrderConfig;
  onSaved: (nextConfig: KitchenOrderConfig) => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<KitchenOrderConfig>(config);
  const [pending, startTransition] = useTransition();

  const updateNum = (
    field: Exclude<keyof KitchenOrderConfig, "noteText">,
    raw: string,
  ) => {
    const n = Number(raw);
    setForm((prev) => ({
      ...prev,
      [field]: Number.isFinite(n) ? Math.max(0, n) : 0,
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const payload: KitchenOrderConfig = {
        ...form,
        boxesPerLoyang: Math.max(
          1,
          Math.min(100, Math.floor(form.boxesPerLoyang || 4)),
        ),
        boluBoxesPerLoyang: Math.max(
          1,
          Math.min(100, Math.floor(form.boluBoxesPerLoyang || 8)),
        ),
        boluLoyangPerRecipe: Math.max(
          1,
          Math.min(20, Math.floor(form.boluLoyangPerRecipe || 2)),
        ),
        durianBoxesPerRecipe: Math.max(
          1,
          Math.min(50, Math.floor(form.durianBoxesPerRecipe || 5)),
        ),
        morningSharePct: Math.max(
          10,
          Math.min(90, Math.floor(form.morningSharePct || 50)),
        ),
      };
      const res = await saveKitchenOrderConfigAction(payload);
      if (!res.ok) {
        toast.error("Gagal menyimpan pengaturan", res.message);
        return;
      }
      toast.success("Pengaturan disimpan", res.message);
      onSaved(payload);
      onOpenChange(false);
    });
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Pengaturan Resep Abon & Loyang"
      description="Dipakai untuk konversi gramasi abon dan pembulatan kelipatan loyang di Rencana Produksi."
      className="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              SO B — Sapi Ori Bawah (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.soBottomGrams}
              onChange={(e) =>
                updateNum("soBottomGrams", e.currentTarget.value)
              }
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              SO A — Sapi Ori Atas (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.soTopGrams}
              onChange={(e) => updateNum("soTopGrams", e.currentTarget.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              SP B — Sapi Pedas Bawah (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.spBottomGrams}
              onChange={(e) =>
                updateNum("spBottomGrams", e.currentTarget.value)
              }
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              SP A — Sapi Pedas Atas (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.spTopGrams}
              onChange={(e) => updateNum("spTopGrams", e.currentTarget.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              AO — Ayam Ori (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.aoGrams}
              onChange={(e) => updateNum("aoGrams", e.currentTarget.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              AP — Ayam Pedas (gram)
            </span>
            <Input
              type="number"
              min={0}
              max={10000}
              value={form.apGrams}
              onChange={(e) => updateNum("apGrams", e.currentTarget.value)}
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Box reguler Abon Gulung / Loyang
            </span>
            <Input
              type="number"
              min={1}
              max={100}
              value={form.boxesPerLoyang}
              onChange={(e) =>
                updateNum("boxesPerLoyang", e.currentTarget.value)
              }
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Porsi Baseline Sesi Pagi % (Sore: {Math.max(10, Math.min(90, 100 - (form.morningSharePct || 50)))}%)
            </span>
            <Input
              type="number"
              min={10}
              max={90}
              step={5}
              value={form.morningSharePct}
              onChange={(e) =>
                updateNum("morningSharePct", e.currentTarget.value)
              }
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Box Bolu Susu / Loyang
            </span>
            <Input
              type="number"
              min={1}
              max={100}
              value={form.boluBoxesPerLoyang}
              onChange={(e) =>
                updateNum("boluBoxesPerLoyang", e.currentTarget.value)
              }
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Loyang Bolu Susu / Resep (1 resep ={" "}
              {Math.max(1, Math.floor(form.boluBoxesPerLoyang || 8)) *
                Math.max(1, Math.floor(form.boluLoyangPerRecipe || 2))}{" "}
              box)
            </span>
            <Input
              type="number"
              min={1}
              max={20}
              value={form.boluLoyangPerRecipe}
              onChange={(e) =>
                updateNum("boluLoyangPerRecipe", e.currentTarget.value)
              }
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            Box DS / Resep Durian Sobek (1 resep ={" "}
            {Math.max(1, Math.floor(form.durianBoxesPerRecipe || 5))} DS atau{" "}
            {Math.max(1, Math.floor(form.durianBoxesPerRecipe || 5)) * 2} DSM)
          </span>
          <Input
            type="number"
            min={1}
            max={50}
            value={form.durianBoxesPerRecipe}
            onChange={(e) =>
              updateNum("durianBoxesPerRecipe", e.currentTarget.value)
            }
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            Catatan di bawah rincian abon (*Note:*)
          </span>
          <Input
            maxLength={300}
            value={form.noteText}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, noteText: e.target.value }))
            }
          />
        </label>

        <div className="flex flex-wrap justify-between gap-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setForm({ ...DEFAULT_KITCHEN_ORDER_CONFIG })}
            disabled={pending}
          >
            Kembalikan Default
          </Button>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Menyimpan..." : "Simpan Pengaturan"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function ManageHolidaysModal({
  open,
  onOpenChange,
  holidays,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  holidays: ReadonlyArray<HolidayEntry>;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [dateInput, setDateInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [pending, startTransition] = useTransition();

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const h of holidays) {
      const y = h.holiday_date.slice(0, 4);
      if (y) set.add(y);
    }
    return [...set].sort();
  }, [holidays]);

  const filtered = useMemo(
    () =>
      yearFilter === "all"
        ? holidays
        : holidays.filter((h) => h.holiday_date.startsWith(yearFilter)),
    [holidays, yearFilter],
  );

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = await saveNationalHolidayAction({
        holiday_date: dateInput,
        name: nameInput,
      });
      if (!res.ok) {
        toast.error("Gagal menyimpan hari libur", res.message);
        return;
      }
      toast.success("Hari libur tersimpan", res.message);
      setDateInput("");
      setNameInput("");
      onChanged();
    });
  };

  const handleDelete = (holidayDate: string) => {
    startTransition(async () => {
      const res = await deleteNationalHolidayAction(holidayDate);
      if (!res.ok) {
        toast.error("Gagal menghapus hari libur", res.message);
        return;
      }
      toast.success("Hari libur dihapus", res.message);
      onChanged();
    });
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Kelola Hari Libur Nasional"
      description="Tanggal yang terdaftar otomatis memakai pola Weekend (+ Booster Libur %) pada Rencana Produksi."
      className="max-w-2xl"
    >
      <div className="space-y-4">
        <form onSubmit={handleSave} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Tanggal
            </span>
            <Input
              type="date"
              required
              value={dateInput}
              onChange={(e) => setDateInput(e.currentTarget.value)}
              className="w-40"
            />
          </label>
          <label className="flex min-w-52 flex-1 flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              Nama hari libur / cuti bersama
            </span>
            <Input
              required
              minLength={2}
              maxLength={120}
              placeholder="Contoh: Cuti Bersama Lebaran"
              value={nameInput}
              onChange={(e) => setNameInput(e.currentTarget.value)}
            />
          </label>
          <Button type="submit" disabled={pending}>
            <Plus className="h-4 w-4" />
            Simpan
          </Button>
        </form>

        <div className="flex items-center justify-between gap-2">
          <Select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.currentTarget.value)}
            className="w-36"
          >
            <option value="all">Semua tahun ({holidays.length})</option>
            {years.map((y) => (
              <option key={y} value={y}>
                Tahun {y}
              </option>
            ))}
          </Select>
          <span className="text-xs text-muted-foreground">
            {filtered.length} tanggal terdaftar
          </span>
        </div>

        <div className="max-h-72 overflow-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tanggal</TableHead>
                <TableHead>Keterangan</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={3}
                    className="py-6 text-center text-sm text-muted-foreground"
                  >
                    Tidak ada hari libur di filter ini.
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((h) => (
                  <TableRow key={h.holiday_date}>
                    <TableCell className="whitespace-nowrap font-mono text-xs">
                      {h.holiday_date}
                    </TableCell>
                    <TableCell className="text-sm">{h.name}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        aria-label={`Hapus ${h.name}`}
                        onClick={() => handleDelete(h.holiday_date)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Tutup
          </Button>
        </div>
      </div>
    </Modal>
  );
}
