/**
 * Mesin prediksi kebutuhan produksi 2x sehari (Pagi 07:00 WIB & Sore 15:00 WIB)
 * dengan pemisahan historis Weekday vs Weekend/Hari Libur Nasional.
 *
 * File ini sengaja bebas dependensi agar bisa langsung diuji oleh Node `--experimental-strip-types`
 * maupun dibundel Next.js client/server.
 */

export type ProductionShift = "morning" | "afternoon";
export type DayType = "weekday" | "weekend" | "holiday";
export type HistoryGroup = "weekday" | "weekend_or_holiday";

export type HolidayEntry = {
  holiday_date: string;
  name: string;
};

export type ForecastSalesDayRow = {
  shift_date: string;
  location_id: string;
  product_id: string;
  qty: number;
};

export type ForecastActiveDateRow = {
  shift_date: string;
  location_id: string;
};

export type ForecastStockRow = {
  location_id: string;
  product_id: string;
  qty: number;
};

export type ForecastInTransitRow = {
  to_location_id: string;
  product_id: string;
  qty: number;
};

export type ForecastBaselineRow = {
  location_id: string;
  product_id: string;
  history_group: HistoryGroup;
  daily_avg: number;
  sample_days: number;
};

export type ForecastInputs = {
  sales_by_day: ForecastSalesDayRow[];
  active_sale_dates: ForecastActiveDateRow[];
  outlet_stock: ForecastStockRow[];
  in_transit: ForecastInTransitRow[];
  holidays: HolidayEntry[];
  baselines?: ForecastBaselineRow[];
};

export type ForecastLocation = {
  id: string;
  code: string;
  name: string;
};

export type ForecastProduct = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category_id: string | null;
  is_perishable: boolean;
  category: {
    id: string;
    name: string;
    icon: string | null;
    color: string | null;
  } | null;
};

export type DateClassification = {
  dayType: DayType;
  historyGroup: HistoryGroup;
  dayOfWeek: number;
  holidayName: string | null;
};

export type OutletHistoryMeta = {
  sampleCount: number;
  totalShiftDays: number;
  fallbackUsed: boolean;
  hasBaseline: boolean;
};

export type ForecastSource = "live" | "blended" | "baseline" | "none";

export type OutletAllocation = {
  outletId: string;
  baseForecast: number;
  adjustedForecast: number;
  targetDemand: number;
  currentStock: number;
  inTransitQty: number;
  recommendedQty: number;
  finalQty: number;
  isOverridden: boolean;
  forecastSource: ForecastSource;
};

export type ForecastProductRow = {
  product: ForecastProduct;
  allocations: Record<string, OutletAllocation>;
  totalOutletNeed: number;
  cpStock: number;
  recommendedProductionQty: number;
};

export type ProductionPlan = {
  targetDate: string;
  shift: ProductionShift;
  targetInfo: DateClassification;
  outletMetaById: Record<string, OutletHistoryMeta>;
  rows: ForecastProductRow[];
  summary: {
    totalProductsToProduce: number;
    totalUnitsToProduce: number;
    totalOutletUnits: number;
  };
};

const WEEKDAY_NAMES_ID = [
  "Minggu",
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
] as const;

const MONTH_NAMES_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

function parseIsoParts(dateIso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = new Date(Date.UTC(y, mo - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== mo - 1 ||
    utc.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m: mo, d };
}

function isoToUtcMs(dateIso: string): number {
  const parts = parseIsoParts(dateIso);
  if (!parts) return 0;
  return Date.UTC(parts.y, parts.m - 1, parts.d);
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const diff = isoToUtcMs(toIso) - isoToUtcMs(fromIso);
  return Math.round(diff / (24 * 60 * 60 * 1000));
}

export function shiftIsoDate(dateIso: string, deltaDays: number): string {
  const parts = parseIsoParts(dateIso);
  if (!parts) return dateIso;
  const next = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + deltaDays));
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatIsoDateLongId(dateIso: string): string {
  const parts = parseIsoParts(dateIso);
  if (!parts) return dateIso;
  const utc = new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
  const dayName = WEEKDAY_NAMES_ID[utc.getUTCDay()];
  const monthName = MONTH_NAMES_ID[parts.m - 1];
  return `${dayName}, ${parts.d} ${monthName} ${parts.y}`;
}

/**
 * Mengklasifikasikan tanggal Asia/Jakarta ke 2 grup hari:
 * - `weekday`: Senin - Kamis (non-libur)
 * - `weekend_or_holiday`: Jumat, Sabtu, Minggu, dan Hari Libur Nasional
 */
export function classifyJakartaDate(
  dateIso: string,
  holidays: ReadonlyArray<HolidayEntry>,
): DateClassification {
  const parts = parseIsoParts(dateIso);
  const utc = parts ? new Date(Date.UTC(parts.y, parts.m - 1, parts.d)) : new Date();
  const dayOfWeek = utc.getUTCDay();
  const holiday = holidays.find((h) => h.holiday_date === dateIso);

  if (holiday) {
    return {
      dayType: "holiday",
      historyGroup: "weekend_or_holiday",
      dayOfWeek,
      holidayName: holiday.name,
    };
  }

  // Jumat (5), Sabtu (6), Minggu (0) masuk ke grup weekend
  if (dayOfWeek === 0 || dayOfWeek === 5 || dayOfWeek === 6) {
    return {
      dayType: "weekend",
      historyGroup: "weekend_or_holiday",
      dayOfWeek,
      holidayName: null,
    };
  }

  return {
    dayType: "weekday",
    historyGroup: "weekday",
    dayOfWeek,
    holidayName: null,
  };
}

/**
 * Menentukan target sesi default berdasar jam Asia/Jakarta saat ini:
 * - < 11:00 WIB -> Sesi Pagi hari ini (07:00 WIB)
 * - 11:00 - 20:59 WIB -> Sesi Sore hari ini (15:00 WIB)
 * - >= 21:00 WIB -> Sesi Pagi besok (07:00 WIB)
 */
export function getDefaultProductionSession(now: Date = new Date()): {
  date: string;
  shift: ProductionShift;
} {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (t: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === t)?.value ?? "";
  const dateIso = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour")) % 24;

  if (hour < 11) {
    return { date: dateIso, shift: "morning" };
  }
  if (hour < 21) {
    return { date: dateIso, shift: "afternoon" };
  }
  return { date: shiftIsoDate(dateIso, 1), shift: "morning" };
}

const BLEND_FULL_LIVE_SAMPLES = 4;

/**
 * Menghitung rencana produksi per produk & rincian per outlet menggunakan
 * Weighted Moving Average berbobot resensi (half-life ~3 minggu), membaurkan
 * baseline historis (Sep-Des 2026) pada 0-3 sesi live pertama, lalu dikurangi
 * seluruh stok aktif outlet dan transfer in-transit/pending ke outlet tersebut.
 */
export function computeProductionPlan(params: {
  targetDate: string;
  shift: ProductionShift;
  outlets: ReadonlyArray<ForecastLocation>;
  centralKitchenIds: ReadonlyArray<string>;
  products: ReadonlyArray<ForecastProduct>;
  inputs: ForecastInputs;
  bufferPct: number;
  holidayBoosterPct: number;
  morningSharePct?: number;
  subtractCpStock: boolean;
  manualOverrides?: Record<string, number>;
}): ProductionPlan {
  const {
    targetDate,
    shift,
    outlets,
    centralKitchenIds,
    products,
    inputs,
    manualOverrides,
  } = params;

  const bufferPct = Number.isFinite(params.bufferPct)
    ? Math.max(0, Math.min(200, params.bufferPct))
    : 0;
  const holidayBoosterPct = Number.isFinite(params.holidayBoosterPct)
    ? Math.max(0, Math.min(200, params.holidayBoosterPct))
    : 0;
  const morningSharePct =
    typeof params.morningSharePct === "number" &&
    Number.isFinite(params.morningSharePct)
      ? Math.max(10, Math.min(90, params.morningSharePct))
      : 50;
  const shiftShare =
    shift === "morning" ? morningSharePct / 100 : (100 - morningSharePct) / 100;

  const targetInfo = classifyJakartaDate(targetDate, inputs.holidays);

  // Indeks penjualan: `${shift_date}:${location_id}:${product_id}` -> qty
  const salesMap = new Map<string, number>();
  for (const s of inputs.sales_by_day) {
    const k = `${s.shift_date}:${s.location_id}:${s.product_id}`;
    salesMap.set(k, (salesMap.get(k) ?? 0) + Number(s.qty ?? 0));
  }

  // Indeks stok aktif saat ini: `${location_id}:${product_id}` -> qty
  const stockMap = new Map<string, number>();
  for (const st of inputs.outlet_stock) {
    const k = `${st.location_id}:${st.product_id}`;
    stockMap.set(k, (stockMap.get(k) ?? 0) + Number(st.qty ?? 0));
  }

  // Indeks transfer in-transit/pending: `${to_location_id}:${product_id}` -> qty
  const transitMap = new Map<string, number>();
  for (const tr of inputs.in_transit) {
    const k = `${tr.to_location_id}:${tr.product_id}`;
    transitMap.set(k, (transitMap.get(k) ?? 0) + Number(tr.qty ?? 0));
  }

  // Indeks baseline historis harian: `${location_id}:${product_id}` -> daily_avg (untuk historyGroup target)
  const baselineMap = new Map<string, number>();
  const outletsWithBaseline = new Set<string>();
  for (const b of inputs.baselines ?? []) {
    if (b.history_group !== targetInfo.historyGroup) continue;
    const avg = Number(b.daily_avg ?? 0);
    if (avg > 0) {
      baselineMap.set(`${b.location_id}:${b.product_id}`, avg);
      outletsWithBaseline.add(b.location_id);
    }
  }

  // Kumpulkan tanggal aktif berjualan per outlet sebelum targetDate.
  const activeDatesByOutlet = new Map<string, Set<string>>();
  for (const d of inputs.active_sale_dates) {
    if (d.shift_date >= targetDate) continue;
    let set = activeDatesByOutlet.get(d.location_id);
    if (!set) {
      set = new Set<string>();
      activeDatesByOutlet.set(d.location_id, set);
    }
    set.add(d.shift_date);
  }

  const outletMetaById: Record<string, OutletHistoryMeta> = {};
  const weightedDatesByOutlet = new Map<
    string,
    Array<{ date: string; weight: number }>
  >();
  const allWeightedDatesByOutlet = new Map<
    string,
    Array<{ date: string; weight: number }>
  >();

  for (const outlet of outlets) {
    const allDates = [...(activeDatesByOutlet.get(outlet.id) ?? [])];
    const matching = allDates.filter(
      (d) =>
        classifyJakartaDate(d, inputs.holidays).historyGroup ===
        targetInfo.historyGroup,
    );
    const hasBaseline = outletsWithBaseline.has(outlet.id);
    const fallbackUsed =
      matching.length === 0 && !hasBaseline && allDates.length > 0;
    const chosen = fallbackUsed ? allDates : matching;

    outletMetaById[outlet.id] = {
      sampleCount: matching.length > 0 ? matching.length : chosen.length,
      totalShiftDays: allDates.length,
      fallbackUsed,
      hasBaseline,
    };

    weightedDatesByOutlet.set(
      outlet.id,
      chosen.map((d) => ({
        date: d,
        weight: Math.pow(0.8, Math.max(0, daysBetweenIso(d, targetDate)) / 7),
      })),
    );
    allWeightedDatesByOutlet.set(
      outlet.id,
      allDates.map((d) => ({
        date: d,
        weight: Math.pow(0.8, Math.max(0, daysBetweenIso(d, targetDate)) / 7),
      })),
    );
  }

  const rows: ForecastProductRow[] = [];
  let totalProductsToProduce = 0;
  let totalUnitsToProduce = 0;
  let totalOutletUnits = 0;

  for (const product of products) {
    const allocations: Record<string, OutletAllocation> = {};
    let totalOutletNeed = 0;

    for (const outlet of outlets) {
      const dateWeights = weightedDatesByOutlet.get(outlet.id) ?? [];
      let weightedQtySum = 0;
      let weightTotal = 0;

      for (const dw of dateWeights) {
        const sold = salesMap.get(`${dw.date}:${outlet.id}:${product.id}`) ?? 0;
        weightedQtySum += sold * dw.weight;
        weightTotal += dw.weight;
      }

      const liveForecast = weightTotal > 0 ? weightedQtySum / weightTotal : 0;
      const meta = outletMetaById[outlet.id];
      const matchingLiveCount = meta.fallbackUsed ? 0 : meta.sampleCount;

      const baselineDaily = baselineMap.get(`${outlet.id}:${product.id}`) ?? 0;
      const hasProductBaseline = baselineDaily > 0;
      const baselineShift = baselineDaily * shiftShare;

      let baseForecast = 0;
      let forecastSource: ForecastSource = "none";

      if (matchingLiveCount >= BLEND_FULL_LIVE_SAMPLES) {
        baseForecast = liveForecast;
        forecastSource = "live";
      } else if (matchingLiveCount > 0 && hasProductBaseline) {
        const liveWeight = matchingLiveCount / BLEND_FULL_LIVE_SAMPLES;
        baseForecast =
          liveForecast * liveWeight + baselineShift * (1 - liveWeight);
        forecastSource = "blended";
      } else if (matchingLiveCount === 0 && hasProductBaseline) {
        baseForecast = baselineShift;
        forecastSource = "baseline";
      } else if (dateWeights.length > 0) {
        baseForecast = liveForecast;
        forecastSource = "live";
      } else {
        const allDatesWeights = allWeightedDatesByOutlet.get(outlet.id) ?? [];
        if (allDatesWeights.length > 0) {
          let sumAll = 0;
          let weightAll = 0;
          for (const dw of allDatesWeights) {
            sumAll +=
              (salesMap.get(`${dw.date}:${outlet.id}:${product.id}`) ?? 0) *
              dw.weight;
            weightAll += dw.weight;
          }
          if (weightAll > 0) {
            baseForecast = sumAll / weightAll;
            forecastSource = "live";
          }
        }
      }

      const adjustedForecast =
        targetInfo.dayType === "holiday"
          ? baseForecast * (1 + holidayBoosterPct / 100)
          : baseForecast;

      const targetDemand =
        adjustedForecast > 0
          ? Math.ceil(adjustedForecast * (1 + bufferPct / 100))
          : 0;

      const currentStock = Math.round(
        stockMap.get(`${outlet.id}:${product.id}`) ?? 0,
      );
      const inTransitQty = Math.round(
        transitMap.get(`${outlet.id}:${product.id}`) ?? 0,
      );
      const recommendedQty = Math.max(
        0,
        targetDemand - currentStock - inTransitQty,
      );

      const overrideKey = `${product.id}:${outlet.id}`;
      const overrideVal = manualOverrides?.[overrideKey];
      const isOverridden =
        typeof overrideVal === "number" &&
        Number.isFinite(overrideVal) &&
        overrideVal >= 0;
      const finalQty = isOverridden
        ? Math.floor(overrideVal)
        : recommendedQty;

      allocations[outlet.id] = {
        outletId: outlet.id,
        baseForecast,
        adjustedForecast,
        targetDemand,
        currentStock,
        inTransitQty,
        recommendedQty,
        finalQty,
        isOverridden,
        forecastSource,
      };
      totalOutletNeed += finalQty;
    }

    let cpStock = 0;
    for (const cpId of centralKitchenIds) {
      cpStock += Math.round(stockMap.get(`${cpId}:${product.id}`) ?? 0);
    }

    const recommendedProductionQty = params.subtractCpStock
      ? Math.max(0, totalOutletNeed - cpStock)
      : totalOutletNeed;

    if (recommendedProductionQty > 0) {
      totalProductsToProduce += 1;
      totalUnitsToProduce += recommendedProductionQty;
    }
    totalOutletUnits += totalOutletNeed;

    rows.push({
      product,
      allocations,
      totalOutletNeed,
      cpStock,
      recommendedProductionQty,
    });
  }

  return {
    targetDate,
    shift,
    targetInfo,
    outletMetaById,
    rows,
    summary: {
      totalProductsToProduce,
      totalUnitsToProduce,
      totalOutletUnits,
    },
  };
}

/**
 * Menyusun ringkasan WhatsApp siap kirim untuk tim Central Pastry & distribusi outlet.
 */
export function formatProductionWhatsApp(
  plan: ProductionPlan,
  options: {
    outlets: ReadonlyArray<ForecastLocation>;
    bufferPct: number;
    holidayBoosterPct: number;
    subtractCpStock: boolean;
  },
): string {
  const shiftLabel =
    plan.shift === "morning"
      ? "Sesi Pagi (07:00 WIB · jual 07:00-15:00)"
      : "Sesi Sore (15:00 WIB · jual 15:00-07:00)";
  const dayLabel =
    plan.targetInfo.dayType === "holiday"
      ? `Hari Libur Nasional (${plan.targetInfo.holidayName})`
      : plan.targetInfo.dayType === "weekend"
        ? "Weekend (Jumat-Minggu)"
        : "Weekday (Senin-Kamis)";

  const lines: string[] = [
    `*RENCANA PRODUKSI CENTRAL PASTRY*`,
    `Tanggal: *${formatIsoDateLongId(plan.targetDate)}*`,
    `Sesi: ${shiftLabel}`,
    `Pola Hari: ${dayLabel}`,
    `Buffer: +${options.bufferPct}%${
      plan.targetInfo.dayType === "holiday" && options.holidayBoosterPct > 0
        ? ` | Booster Libur: +${options.holidayBoosterPct}%`
        : ""
    }`,
    ``,
    `*TOTAL PRODUKSI DAPUR*`,
  ];

  const produceRows = plan.rows.filter((r) => r.recommendedProductionQty > 0);
  if (produceRows.length === 0) {
    lines.push("- Tidak ada item yang perlu diproduksi.");
  } else {
    for (const r of produceRows) {
      const cpNote =
        options.subtractCpStock && r.cpStock > 0
          ? ` (kebutuhan outlet ${r.totalOutletNeed}, stok CP ${r.cpStock})`
          : "";
      lines.push(
        `- ${r.product.name}: *${r.recommendedProductionQty} ${r.product.unit}*${cpNote}`,
      );
    }
  }

  lines.push(``, `*RINCIAN PER OUTLET*`);
  let hasOutletOrders = false;
  for (const outlet of options.outlets) {
    const items = plan.rows
      .map((r) => ({ row: r, alloc: r.allocations[outlet.id] }))
      .filter((x) => x.alloc && x.alloc.finalQty > 0);
    if (items.length === 0) continue;
    hasOutletOrders = true;
    lines.push(`*${outlet.code} - ${outlet.name}*`);
    for (const { row, alloc } of items) {
      lines.push(
        `  - ${row.product.name}: *${alloc.finalQty} ${row.product.unit}* (butuh ${alloc.targetDemand}, stok ${alloc.currentStock}, OTW ${alloc.inTransitQty})`,
      );
    }
  }
  if (!hasOutletOrders) {
    lines.push("- Semua outlet masih tercukupi oleh stok & transfer berjalan.");
  }

  return lines.join("\n");
}

/**
 * Kode kategori produk yang diproduksi harian oleh Central Kitchen pada tab
 * Rencana Produksi: Abon Gulung (reguler & mini), Bolu Susu, dan Roti Durian Sobek.
 */
export const PRODUCTION_PLAN_CATEGORY_CODES = new Set(["ag", "agm", "bs", "rt"]);

const PRODUCTION_PLAN_NAME_PREFIXES = [
  "abon gulung",
  "bolu susu",
  "roti durian sobek",
];

/**
 * Menentukan apakah kategori termasuk cakupan Rencana Produksi harian
 * (Abon Gulung, Roti Durian Sobek, atau Bolu Susu).
 */
export function isProductionPlanCategory(
  category:
    | { code?: string | null; name?: string | null }
    | null
    | undefined,
): boolean {
  if (!category) return false;
  const code = category.code?.trim().toLowerCase() ?? "";
  if (code && PRODUCTION_PLAN_CATEGORY_CODES.has(code)) return true;
  const name = category.name?.trim().toLowerCase() ?? "";
  if (!name) return false;
  return PRODUCTION_PLAN_NAME_PREFIXES.some((prefix) => name.includes(prefix));
}

/**
 * Menyaring daftar kategori agar hanya menyisakan Abon Gulung, Roti Durian Sobek,
 * dan Bolu Susu.
 */
export function filterProductionPlanCategories<
  T extends { code?: string | null; name?: string | null },
>(categories: ReadonlyArray<T>): T[] {
  return categories.filter((c) => isProductionPlanCategory(c));
}

/**
 * Menyaring daftar produk agar tab Rencana Produksi hanya memproses & menampilkan
 * Abon Gulung, Roti Durian Sobek, dan Bolu Susu, sambil mempertahankan urutan.
 */
export function filterProductionPlanProducts<
  T extends {
    category_id: string | null;
    category?: { code?: string | null; name?: string | null } | null;
  },
>(
  products: ReadonlyArray<T>,
  categories: ReadonlyArray<{
    id: string;
    code?: string | null;
    name?: string | null;
  }>,
): T[] {
  const knownIds = new Set<string>();
  const allowedIds = new Set<string>();
  for (const cat of categories) {
    knownIds.add(cat.id);
    if (isProductionPlanCategory(cat)) {
      allowedIds.add(cat.id);
    }
  }

  return products.filter((p) => {
    if (p.category_id && knownIds.has(p.category_id)) {
      return allowedIds.has(p.category_id);
    }
    return isProductionPlanCategory(p.category);
  });
}
