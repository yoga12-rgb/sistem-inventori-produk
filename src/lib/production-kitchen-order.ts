/**
 * Kalkulator Order Dapur:
 * - Konversi box reguler & mini Abon Gulung (1 reguler = 2 mini)
 * - Pembulatan ke kelipatan loyang (default 4 reguler / 8 mini per loyang)
 * - Perhitungan gramasi pemakaian abon (SO B/A, SP B/A, AO, AP)
 * - Pemformatan pesan WhatsApp siap kirim ke dapur
 */

export type KitchenOrderConfig = {
  soBottomGrams: number;
  soTopGrams: number;
  spBottomGrams: number;
  spTopGrams: number;
  aoGrams: number;
  apGrams: number;
  boxesPerLoyang: number;
  boluBoxesPerLoyang: number;
  boluLoyangPerRecipe: number;
  durianBoxesPerRecipe: number;
  morningSharePct: number;
  noteText: string;
};

export const DEFAULT_KITCHEN_ORDER_CONFIG: KitchenOrderConfig = {
  soBottomGrams: 100,
  soTopGrams: 50,
  spBottomGrams: 100,
  spTopGrams: 50,
  aoGrams: 175,
  apGrams: 175,
  boxesPerLoyang: 4,
  boluBoxesPerLoyang: 8,
  boluLoyangPerRecipe: 2,
  durianBoxesPerRecipe: 5,
  morningSharePct: 50,
  noteText:
    "Siapkan abon sesuai perhitungan diatas,agar pemakaian abon tidak berlebihan.",
};

export const ABON_REGULAR_SKUS = ["SO", "SP", "AO", "AP"] as const;
export const ABON_MINI_SKUS = ["SOM", "SPM", "AOM", "APM"] as const;
export const BOLU_SUSU_SKUS = ["BK", "BC", "BD"] as const;
export const DURIAN_SOBEK_SKUS = ["DS", "DSM"] as const;

const KNOWN_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ["SO", "SP", "AO", "AP"],
  ["SOM", "SPM", "AOM", "APM"],
  ["BK", "BC", "BD"],
  ["DS", "DSM"],
];

const KNOWN_SKU_SET = new Set(KNOWN_GROUPS.flat());

function cleanNonNegNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 10000) return fallback;
  return n;
}

/**
 * Menggabungkan objek settings (mis. dari Supabase `app_settings`) secara aman
 * dengan nilai default agar config korup/parsial tetap aman dihitung.
 */
export function mergeKitchenOrderConfig(raw: unknown): KitchenOrderConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_KITCHEN_ORDER_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const boxesRaw = Number(obj.boxesPerLoyang);
  const boxesPerLoyang =
    Number.isFinite(boxesRaw) && boxesRaw >= 1 && boxesRaw <= 100
      ? Math.floor(boxesRaw)
      : DEFAULT_KITCHEN_ORDER_CONFIG.boxesPerLoyang;
  const boluBoxesRaw = Number(obj.boluBoxesPerLoyang);
  const boluBoxesPerLoyang =
    Number.isFinite(boluBoxesRaw) && boluBoxesRaw >= 1 && boluBoxesRaw <= 100
      ? Math.floor(boluBoxesRaw)
      : DEFAULT_KITCHEN_ORDER_CONFIG.boluBoxesPerLoyang;
  const boluLoyangRaw = Number(obj.boluLoyangPerRecipe);
  const boluLoyangPerRecipe =
    Number.isFinite(boluLoyangRaw) && boluLoyangRaw >= 1 && boluLoyangRaw <= 20
      ? Math.floor(boluLoyangRaw)
      : DEFAULT_KITCHEN_ORDER_CONFIG.boluLoyangPerRecipe;
  const durianBoxesRaw = Number(obj.durianBoxesPerRecipe);
  const durianBoxesPerRecipe =
    Number.isFinite(durianBoxesRaw) &&
    durianBoxesRaw >= 1 &&
    durianBoxesRaw <= 50
      ? Math.floor(durianBoxesRaw)
      : DEFAULT_KITCHEN_ORDER_CONFIG.durianBoxesPerRecipe;
  const shareRaw = Number(obj.morningSharePct);
  const morningSharePct =
    Number.isFinite(shareRaw) && shareRaw >= 10 && shareRaw <= 90
      ? Math.floor(shareRaw)
      : DEFAULT_KITCHEN_ORDER_CONFIG.morningSharePct;
  const noteText =
    typeof obj.noteText === "string"
      ? obj.noteText.trim().slice(0, 300)
      : DEFAULT_KITCHEN_ORDER_CONFIG.noteText;

  return {
    soBottomGrams: cleanNonNegNumber(
      obj.soBottomGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.soBottomGrams,
    ),
    soTopGrams: cleanNonNegNumber(
      obj.soTopGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.soTopGrams,
    ),
    spBottomGrams: cleanNonNegNumber(
      obj.spBottomGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.spBottomGrams,
    ),
    spTopGrams: cleanNonNegNumber(
      obj.spTopGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.spTopGrams,
    ),
    aoGrams: cleanNonNegNumber(
      obj.aoGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.aoGrams,
    ),
    apGrams: cleanNonNegNumber(
      obj.apGrams,
      DEFAULT_KITCHEN_ORDER_CONFIG.apGrams,
    ),
    boxesPerLoyang,
    boluBoxesPerLoyang,
    boluLoyangPerRecipe,
    durianBoxesPerRecipe,
    morningSharePct,
    noteText,
  };
}

/**
 * Membulatkan kebutuhan produksi per SKU agar pas dengan kelipatan loyang dapur.
 * - Abon Gulung reguler (SO/SP/AO/AP): kelipatan `boxesPerLoyang` (default 4).
 * - Abon Gulung mini (SOM/SPM/AOM/APM): kelipatan `boxesPerLoyang * 2` (default 8).
 * - Produk lain: dibulatkan ke integer >= 0 tanpa kelipatan loyang.
 */
export function roundQuantityForKitchen(
  sku: string,
  qty: number,
  boxesPerLoyang: number = DEFAULT_KITCHEN_ORDER_CONFIG.boxesPerLoyang,
): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const normSku = sku.trim().toUpperCase();
  const cap = Math.max(1, Math.floor(boxesPerLoyang || 4));
  const ceiled = Math.ceil(qty);

  if ((ABON_REGULAR_SKUS as ReadonlyArray<string>).includes(normSku)) {
    return Math.ceil(ceiled / cap) * cap;
  }
  if ((ABON_MINI_SKUS as ReadonlyArray<string>).includes(normSku)) {
    const miniCap = cap * 2;
    return Math.ceil(ceiled / miniCap) * miniCap;
  }
  return ceiled;
}

/**
 * Membulatkan kebutuhan produksi seluruh item pada Rencana Produksi agar pas
 * dengan kelipatan loyang & resep dapur:
 * - Abon Gulung reguler: kelipatan `boxesPerLoyang` (default 4).
 * - Abon Gulung mini: kelipatan `boxesPerLoyang * 2` (default 8).
 * - Bolu Susu (BK, BC, BD): masing-masing rasa kelipatan `boluBoxesPerLoyang`
 *   (default 8 box/loyang), dan total gabungannya harus kelipatan
 *   `boluLoyangPerRecipe` (default 2 loyang = 16 box/resep, minimal 1 resep saat > 0).
 * - Roti Durian Sobek (DS, DSM): campuran 1 DS = 2 DSM dengan total ekuivalen
 *   DS + DSM/2 kelipatan `durianBoxesPerRecipe` (default 5 box DS atau 10 box DSM
 *   per resep, minimal 1 resep saat > 0).
 * - Produk lain: dibulatkan ke integer >= 0.
 */
export function roundPlanQuantitiesForKitchen(
  items: ReadonlyArray<{ id: string; sku: string; rawQty: number }>,
  config: KitchenOrderConfig = DEFAULT_KITCHEN_ORDER_CONFIG,
): Map<string, number> {
  const result = new Map<string, number>();
  const boluBoxesPerLoyang = Math.max(
    1,
    Math.floor(config.boluBoxesPerLoyang || 8),
  );
  const boluLoyangPerRecipe = Math.max(
    1,
    Math.floor(config.boluLoyangPerRecipe || 2),
  );
  const durianBoxesPerRecipe = Math.max(
    1,
    Math.floor(config.durianBoxesPerRecipe || 5),
  );

  const boluEntries: Array<{
    id: string;
    sku: string;
    rawQty: number;
    loyangs: number;
    skuRank: number;
    index: number;
  }> = [];
  let dsEntry: { id: string; rawQty: number } | null = null;
  let dsmEntry: { id: string; rawQty: number } | null = null;

  for (const [index, item] of items.entries()) {
    const normSku = item.sku.trim().toUpperCase();
    if ((BOLU_SUSU_SKUS as ReadonlyArray<string>).includes(normSku)) {
      const raw = Number.isFinite(item.rawQty) && item.rawQty > 0 ? item.rawQty : 0;
      const loyangs =
        raw > 0 ? Math.ceil(Math.ceil(raw) / boluBoxesPerLoyang) : 0;
      const rank = (BOLU_SUSU_SKUS as ReadonlyArray<string>).indexOf(normSku);
      boluEntries.push({
        id: item.id,
        sku: normSku,
        rawQty: raw,
        loyangs,
        skuRank: rank >= 0 ? rank : 99,
        index,
      });
    } else if (normSku === "DS") {
      dsEntry = {
        id: item.id,
        rawQty:
          Number.isFinite(item.rawQty) && item.rawQty > 0
            ? Math.ceil(item.rawQty)
            : 0,
      };
    } else if (normSku === "DSM") {
      dsmEntry = {
        id: item.id,
        rawQty:
          Number.isFinite(item.rawQty) && item.rawQty > 0
            ? Math.ceil(item.rawQty)
            : 0,
      };
    } else {
      result.set(
        item.id,
        roundQuantityForKitchen(item.sku, item.rawQty, config.boxesPerLoyang),
      );
    }
  }

  // Hitung Roti Durian Sobek (1 DS = 2 unit mini, 1 DSM = 1 unit mini).
  if (dsEntry || dsmEntry) {
    const rawDS = dsEntry?.rawQty ?? 0;
    const rawDSM = dsmEntry?.rawQty ?? 0;
    let dsQty = rawDS;
    let dsmQty = rawDSM;

    if (rawDS > 0 || rawDSM > 0) {
      const recipeMiniCap = durianBoxesPerRecipe * 2;
      const totalMini = dsQty * 2 + dsmQty;
      const rem = totalMini % recipeMiniCap;
      if (rem !== 0) {
        let deficitMini = recipeMiniCap - rem;
        if (rawDSM === 0) {
          dsQty += Math.ceil(deficitMini / 2);
        } else if (rawDS === 0) {
          dsmQty += deficitMini;
        } else {
          if (deficitMini % 2 === 1) {
            dsmQty += 1;
            deficitMini -= 1;
          }
          const pairs = deficitMini / 2;
          if (pairs > 0) {
            if (rawDS * 2 >= rawDSM) {
              dsQty += pairs;
            } else {
              dsmQty += pairs * 2;
            }
          }
        }
      }
    }

    if (dsEntry) result.set(dsEntry.id, dsQty);
    if (dsmEntry) result.set(dsmEntry.id, dsmQty);
  }

  const activeBolu = boluEntries.filter((e) => e.rawQty > 0);
  const totalLoyangs = activeBolu.reduce((sum, e) => sum + e.loyangs, 0);

  if (totalLoyangs > 0 && totalLoyangs % boluLoyangPerRecipe !== 0) {
    const extraLoyangs =
      boluLoyangPerRecipe - (totalLoyangs % boluLoyangPerRecipe);
    const ranked = [...activeBolu].sort((a, b) => {
      if (b.rawQty !== a.rawQty) return b.rawQty - a.rawQty;
      const remA = a.rawQty / boluBoxesPerLoyang - Math.floor(a.rawQty / boluBoxesPerLoyang);
      const remB = b.rawQty / boluBoxesPerLoyang - Math.floor(b.rawQty / boluBoxesPerLoyang);
      if (remB !== remA) return remB - remA;
      if (a.skuRank !== b.skuRank) return a.skuRank - b.skuRank;
      return a.index - b.index;
    });

    for (let i = 0; i < extraLoyangs; i++) {
      ranked[i % ranked.length].loyangs += 1;
    }
  }

  for (const entry of boluEntries) {
    result.set(entry.id, entry.loyangs * boluBoxesPerLoyang);
  }

  return result;
}

export type KitchenVariantCalc = {
  eqBoxes: number;
  soBottomTotal: number;
  soTopTotal: number;
};

export type KitchenOrderSummary = {
  soEq: number;
  spEq: number;
  aoEq: number;
  apEq: number;
  soBottomTotalGrams: number;
  soTopTotalGrams: number;
  spBottomTotalGrams: number;
  spTopTotalGrams: number;
  aoTotalGrams: number;
  apTotalGrams: number;
  totalAbonRegularEq: number;
  totalLoyang: number;
  boluTotalBoxes: number;
  boluTotalLoyang: number;
  boluTotalRecipes: number;
  boluIsRecipeBalanced: boolean;
  durianRegularEq: number;
  durianTotalRecipes: number;
  durianIsRecipeBalanced: boolean;
};

function fmtQtyId(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded).replace(".", ",");
}

export function formatLoyangCount(totalLoyang: number): string {
  return fmtQtyId(totalLoyang);
}

/**
 * Menghitung ekuivalen reguler Abon Gulung, total gramasi pemakaian abon,
 * serta kebutuhan loyang.
 */
export function computeKitchenOrderSummary(
  items: ReadonlyArray<{ sku: string; qty: number }>,
  config: KitchenOrderConfig = DEFAULT_KITCHEN_ORDER_CONFIG,
): KitchenOrderSummary {
  const qtyBySku = new Map<string, number>();
  for (const it of items) {
    const sku = it.sku.trim().toUpperCase();
    const q = Number.isFinite(it.qty) && it.qty > 0 ? it.qty : 0;
    qtyBySku.set(sku, (qtyBySku.get(sku) ?? 0) + q);
  }

  const soEq = (qtyBySku.get("SO") ?? 0) + (qtyBySku.get("SOM") ?? 0) / 2;
  const spEq = (qtyBySku.get("SP") ?? 0) + (qtyBySku.get("SPM") ?? 0) / 2;
  const aoEq = (qtyBySku.get("AO") ?? 0) + (qtyBySku.get("AOM") ?? 0) / 2;
  const apEq = (qtyBySku.get("AP") ?? 0) + (qtyBySku.get("APM") ?? 0) / 2;

  const totalAbonRegularEq = soEq + spEq + aoEq + apEq;
  const cap = Math.max(1, Math.floor(config.boxesPerLoyang || 4));
  const boluTotalBoxes = BOLU_SUSU_SKUS.reduce(
    (sum, sku) => sum + (qtyBySku.get(sku) ?? 0),
    0,
  );
  const boluBoxesPerLoyang = Math.max(
    1,
    Math.floor(config.boluBoxesPerLoyang || 8),
  );
  const boluLoyangPerRecipe = Math.max(
    1,
    Math.floor(config.boluLoyangPerRecipe || 2),
  );
  const boluTotalLoyang = boluTotalBoxes / boluBoxesPerLoyang;
  const boluTotalRecipes = boluTotalLoyang / boluLoyangPerRecipe;
  const boxesPerRecipe = boluBoxesPerLoyang * boluLoyangPerRecipe;
  const boluAllFlavorsWholeLoyang = BOLU_SUSU_SKUS.every(
    (sku) => Math.round(qtyBySku.get(sku) ?? 0) % boluBoxesPerLoyang === 0,
  );
  const boluIsRecipeBalanced =
    boluTotalBoxes === 0 ||
    (boluAllFlavorsWholeLoyang &&
      Math.round(boluTotalBoxes) % boxesPerRecipe === 0);

  const dsQty = qtyBySku.get("DS") ?? 0;
  const dsmQty = qtyBySku.get("DSM") ?? 0;
  const durianBoxesPerRecipe = Math.max(
    1,
    Math.floor(config.durianBoxesPerRecipe || 5),
  );
  const durianRegularEq = dsQty + dsmQty / 2;
  const durianTotalRecipes = durianRegularEq / durianBoxesPerRecipe;
  const durianTotalMini = Math.round(dsQty) * 2 + Math.round(dsmQty);
  const durianIsRecipeBalanced =
    durianTotalMini === 0 ||
    durianTotalMini % (durianBoxesPerRecipe * 2) === 0;

  return {
    soEq,
    spEq,
    aoEq,
    apEq,
    soBottomTotalGrams: soEq * config.soBottomGrams,
    soTopTotalGrams: soEq * config.soTopGrams,
    spBottomTotalGrams: spEq * config.spBottomGrams,
    spTopTotalGrams: spEq * config.spTopGrams,
    aoTotalGrams: aoEq * config.aoGrams,
    apTotalGrams: apEq * config.apGrams,
    totalAbonRegularEq,
    totalLoyang: totalAbonRegularEq / cap,
    boluTotalBoxes,
    boluTotalLoyang,
    boluTotalRecipes,
    boluIsRecipeBalanced,
    durianRegularEq,
    durianTotalRecipes,
    durianIsRecipeBalanced,
  };
}

/**
 * Menyusun pesan WhatsApp Order Dapur sesuai format operasional:
 * - Judul (`Orderan ke-1` / `Orderan ke-2` / dst)
 * - Daftar `SKU:qty` dikelompokkan per jenis produk
 * - Rincian `Perhitungan pemakaian abon` (`SO B`, `SO A`, `SP B`, `SP A`, `AO`, `AP`)
 * - `*Note:*...` & `Total X Loyang`
 */
export function formatKitchenOrderWhatsApp(params: {
  orderTitle: string;
  items: ReadonlyArray<{
    sku: string;
    name: string;
    categoryName: string | null;
    qty: number;
  }>;
  config?: KitchenOrderConfig;
}): string {
  const config = params.config ?? DEFAULT_KITCHEN_ORDER_CONFIG;
  const title = params.orderTitle.trim() || "Orderan ke-1";
  const positiveItems = params.items.filter(
    (it) => Number.isFinite(it.qty) && it.qty > 0,
  );

  const qtyByUpperSku = new Map<string, number>();
  for (const it of positiveItems) {
    const key = it.sku.trim().toUpperCase();
    qtyByUpperSku.set(key, (qtyByUpperSku.get(key) ?? 0) + Math.round(it.qty));
  }

  const sections: string[][] = [];

  for (const group of KNOWN_GROUPS) {
    const lines: string[] = [];
    for (const sku of group) {
      const q = qtyByUpperSku.get(sku) ?? 0;
      if (q > 0) lines.push(`${sku}:${q}`);
    }
    if (lines.length > 0) sections.push(lines);
  }

  // SKU tambahan di luar daftar standar dikelompokkan per kategori.
  const otherGroups = new Map<string, string[]>();
  for (const it of positiveItems) {
    const upper = it.sku.trim().toUpperCase();
    if (KNOWN_SKU_SET.has(upper)) continue;
    const cat = it.categoryName?.trim() || "Lainnya";
    const list = otherGroups.get(cat) ?? [];
    list.push(`${it.sku.trim()}:${Math.round(it.qty)}`);
    otherGroups.set(cat, list);
  }
  for (const lines of otherGroups.values()) {
    if (lines.length > 0) sections.push(lines);
  }

  const out: string[] = [title, ""];
  if (sections.length === 0) {
    out.push("- Belum ada item yang perlu diproduksi.");
    return out.join("\n");
  }

  for (const groupLines of sections) {
    out.push(...groupLines, "");
  }

  const summary = computeKitchenOrderSummary(
    positiveItems.map((it) => ({ sku: it.sku, qty: it.qty })),
    config,
  );

  if (summary.totalAbonRegularEq > 0) {
    const abonBlocks: string[][] = [];
    if (summary.soEq > 0) {
      abonBlocks.push([
        `SO B : ${fmtQtyId(summary.soEq)}x${fmtQtyId(config.soBottomGrams)}=${fmtQtyId(summary.soBottomTotalGrams)} gram`,
        `SO A : ${fmtQtyId(summary.soEq)}x${fmtQtyId(config.soTopGrams)}=${fmtQtyId(summary.soTopTotalGrams)} gram`,
      ]);
    }
    if (summary.spEq > 0) {
      abonBlocks.push([
        `SP B : ${fmtQtyId(summary.spEq)}x${fmtQtyId(config.spBottomGrams)}=${fmtQtyId(summary.spBottomTotalGrams)} gram`,
        `SP A : ${fmtQtyId(summary.spEq)}x${fmtQtyId(config.spTopGrams)}=${fmtQtyId(summary.spTopTotalGrams)} gram`,
      ]);
    }
    if (summary.aoEq > 0) {
      abonBlocks.push([
        `AO   : ${fmtQtyId(summary.aoEq)}x${fmtQtyId(config.aoGrams)}=${fmtQtyId(summary.aoTotalGrams)} gram`,
      ]);
    }
    if (summary.apEq > 0) {
      abonBlocks.push([
        `AP   : ${fmtQtyId(summary.apEq)}x${fmtQtyId(config.apGrams)}=${fmtQtyId(summary.apTotalGrams)} gram`,
      ]);
    }

    if (abonBlocks.length > 0) {
      out.push("Perhitungan pemakaian abon", "");
      for (const block of abonBlocks) {
        out.push(...block, "");
      }
    }

    if (config.noteText.trim()) {
      out.push(`*Note:*${config.noteText.trim()}`, "");
    }
    out.push(`Total ${formatLoyangCount(summary.totalLoyang)} Loyang`);
  }

  if (summary.boluTotalBoxes > 0) {
    out.push(
      `Bolu Susu: ${formatLoyangCount(summary.boluTotalRecipes)} Resep (${formatLoyangCount(summary.boluTotalLoyang)} Loyang)`,
    );
  }

  return out.join("\n").trimEnd();
}
