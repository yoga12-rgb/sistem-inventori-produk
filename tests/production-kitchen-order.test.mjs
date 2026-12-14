import test from "node:test";
import assert from "node:assert/strict";
import {
  BOLU_SUSU_SKUS,
  DEFAULT_KITCHEN_ORDER_CONFIG,
  DURIAN_SOBEK_SKUS,
  computeKitchenOrderSummary,
  formatKitchenOrderWhatsApp,
  mergeKitchenOrderConfig,
  roundPlanQuantitiesForKitchen,
  roundQuantityForKitchen,
} from "../src/lib/production-kitchen-order.ts";

test("computeKitchenOrderSummary reproduces exact gram & loyang values from kitchen example", () => {
  const items = [
    { sku: "SO", qty: 36 },
    { sku: "SP", qty: 16 },
    { sku: "AO", qty: 10 },
    { sku: "AP", qty: 6 },
    { sku: "SOM", qty: 24 },
    { sku: "SPM", qty: 8 },
    { sku: "AOM", qty: 8 },
    { sku: "APM", qty: 8 },
    { sku: "BK", qty: 40 },
    { sku: "BC", qty: 32 },
    { sku: "BD", qty: 8 },
    { sku: "DS", qty: 10 },
    { sku: "DSM", qty: 10 },
  ];

  const summary = computeKitchenOrderSummary(items, DEFAULT_KITCHEN_ORDER_CONFIG);
  assert.equal(summary.soEq, 48);
  assert.equal(summary.soBottomTotalGrams, 4800);
  assert.equal(summary.soTopTotalGrams, 2400);

  assert.equal(summary.spEq, 20);
  assert.equal(summary.spBottomTotalGrams, 2000);
  assert.equal(summary.spTopTotalGrams, 1000);

  assert.equal(summary.aoEq, 14);
  assert.equal(summary.aoTotalGrams, 2450);

  assert.equal(summary.apEq, 10);
  assert.equal(summary.apTotalGrams, 1750);

  assert.equal(summary.totalAbonRegularEq, 92);
  assert.equal(summary.totalLoyang, 23);

  assert.equal(summary.boluTotalBoxes, 80);
  assert.equal(summary.boluTotalLoyang, 10);
  assert.equal(summary.boluTotalRecipes, 5);
  assert.equal(summary.boluIsRecipeBalanced, true);

  assert.equal(summary.durianRegularEq, 15);
  assert.equal(summary.durianTotalRecipes, 3);
  assert.equal(summary.durianIsRecipeBalanced, true);
});

test("formatKitchenOrderWhatsApp formats grouped SKUs, abon calculations, note, and Total Loyang", () => {
  const msg = formatKitchenOrderWhatsApp({
    orderTitle: "Orderan ke-1",
    items: [
      { sku: "SO", name: "Sapi Ori", categoryName: "Abon Gulung", qty: 36 },
      { sku: "SP", name: "Sapi Pedas", categoryName: "Abon Gulung", qty: 16 },
      { sku: "AO", name: "Ayam Ori", categoryName: "Abon Gulung", qty: 10 },
      { sku: "AP", name: "Ayam Pedas", categoryName: "Abon Gulung", qty: 6 },
      { sku: "SOM", name: "Sapi Ori Mini", categoryName: "Abon Gulung Mini", qty: 24 },
      { sku: "SPM", name: "Sapi Pedas Mini", categoryName: "Abon Gulung Mini", qty: 8 },
      { sku: "AOM", name: "Ayam Ori Mini", categoryName: "Abon Gulung Mini", qty: 8 },
      { sku: "APM", name: "Ayam Pedas Mini", categoryName: "Abon Gulung Mini", qty: 8 },
      { sku: "BK", name: "Bolu Susu Keju", categoryName: "Bolu Susu", qty: 40 },
      { sku: "BC", name: "Bolu Susu Coklat", categoryName: "Bolu Susu", qty: 32 },
      { sku: "BD", name: "Bolu Susu Durian", categoryName: "Bolu Susu", qty: 8 },
      { sku: "DS", name: "Roti Durian Sobek", categoryName: "Roti Durian Sobek", qty: 10 },
      { sku: "DSM", name: "Roti Durian Sobek Mini", categoryName: "Roti Durian Sobek", qty: 10 },
    ],
  });

  assert.ok(msg.startsWith("Orderan ke-1\n\nSO:36\nSP:16\nAO:10\nAP:6\n\nSOM:24\nSPM:8\nAOM:8\nAPM:8\n\nBK:40\nBC:32\nBD:8\n\nDS:10\nDSM:10"));
  assert.match(msg, /Perhitungan pemakaian abon/);
  assert.match(msg, /SO B : 48x100=4800 gram/);
  assert.match(msg, /SO A : 48x50=2400 gram/);
  assert.match(msg, /SP B : 20x100=2000 gram/);
  assert.match(msg, /SP A : 20x50=1000 gram/);
  assert.match(msg, /AO\s+: 14x175=2450 gram/);
  assert.match(msg, /AP\s+: 10x175=1750 gram/);
  assert.match(msg, /\*Note:\*Siapkan abon sesuai perhitungan diatas,agar pemakaian abon tidak berlebihan\./);
  assert.ok(!msg.includes("Durian Sobek:"));
  assert.ok(msg.endsWith("Total 23 Loyang\nBolu Susu: 5 Resep (10 Loyang)"));
});

test("roundQuantityForKitchen rounds Abon Gulung regular to multiples of 4 and mini to multiples of 8", () => {
  assert.equal(roundQuantityForKitchen("SO", 0, 4), 0);
  assert.equal(roundQuantityForKitchen("SO", 1, 4), 4);
  assert.equal(roundQuantityForKitchen("SP", 33, 4), 36);
  assert.equal(roundQuantityForKitchen("SOM", 1, 4), 8);
  assert.equal(roundQuantityForKitchen("APM", 9, 4), 16);
  // Non-abon products keep plain integer quantity
  assert.equal(roundQuantityForKitchen("BK", 11, 4), 11);
  assert.equal(roundQuantityForKitchen("DS", 10, 4), 10);
});

test("mergeKitchenOrderConfig sanitizes partial or invalid settings payloads", () => {
  const merged = mergeKitchenOrderConfig({
    aoGrams: 180,
    boxesPerLoyang: -5,
    boluBoxesPerLoyang: 8,
    boluLoyangPerRecipe: 0,
    durianBoxesPerRecipe: 6,
    soBottomGrams: "invalid",
    noteText: "  Custom note  ",
  });
  assert.equal(merged.aoGrams, 180);
  assert.equal(merged.boxesPerLoyang, 4);
  assert.equal(merged.boluBoxesPerLoyang, 8);
  assert.equal(merged.boluLoyangPerRecipe, 2);
  assert.equal(merged.durianBoxesPerRecipe, 6);
  assert.equal(merged.soBottomGrams, 100);
  assert.equal(merged.noteText, "Custom note");

  const defaultDurian = mergeKitchenOrderConfig({ durianBoxesPerRecipe: -1, noteText: "   " });
  assert.equal(defaultDurian.durianBoxesPerRecipe, 5);
  assert.equal(defaultDurian.noteText, "");
});

test("roundPlanQuantitiesForKitchen enforces Bolu Susu loyang (8 box) and recipe multiples (2 loyang = 16 box) across flavors", () => {
  assert.deepEqual([...BOLU_SUSU_SKUS], ["BK", "BC", "BD"]);

  // 1) Sudah genap resep lintas rasa (5 + 4 + 1 = 10 loyang = 5 resep)
  const evenRes = roundPlanQuantitiesForKitchen([
    { id: "bk", sku: "BK", rawQty: 38 },
    { id: "bc", sku: "BC", rawQty: 30 },
    { id: "bd", sku: "BD", rawQty: 6 },
    { id: "so", sku: "SO", rawQty: 33 },
    { id: "som", sku: "SOM", rawQty: 9 },
    { id: "ds", sku: "DS", rawQty: 9.2 },
  ]);
  assert.equal(evenRes.get("bk"), 40);
  assert.equal(evenRes.get("bc"), 32);
  assert.equal(evenRes.get("bd"), 8);
  assert.equal(evenRes.get("so"), 36);
  assert.equal(evenRes.get("som"), 16);
  assert.equal(evenRes.get("ds"), 10);

  // 2) Kebutuhan sangat kecil 1 rasa (3 box) -> naik minimal 1 resep (16 box)
  const tinySingle = roundPlanQuantitiesForKitchen([
    { id: "bk", sku: "BK", rawQty: 3 },
    { id: "bc", sku: "BC", rawQty: 0 },
    { id: "bd", sku: "BD", rawQty: 0 },
  ]);
  assert.equal(tinySingle.get("bk"), 16);
  assert.equal(tinySingle.get("bc"), 0);
  assert.equal(tinySingle.get("bd"), 0);

  // 3) Kebutuhan kecil 2 rasa (2 + 1) -> masing-masing 1 loyang (8 + 8 = 16 box = 1 resep)
  const tinyTwo = roundPlanQuantitiesForKitchen([
    { id: "bk", sku: "BK", rawQty: 2 },
    { id: "bc", sku: "BC", rawQty: 1 },
    { id: "bd", sku: "BD", rawQty: 0 },
  ]);
  assert.equal(tinyTwo.get("bk"), 8);
  assert.equal(tinyTwo.get("bc"), 8);
  assert.equal(tinyTwo.get("bd"), 0);

  // 4) Total loyang ganjil (BK=12 -> 2 loyang, BC=7 -> 1 loyang => 3 loyang) -> +1 loyang ke BK (rawQty terbesar) => BK=24, BC=8
  const oddTotal = roundPlanQuantitiesForKitchen([
    { id: "bk", sku: "BK", rawQty: 12 },
    { id: "bc", sku: "BC", rawQty: 7 },
    { id: "bd", sku: "BD", rawQty: 0 },
  ]);
  assert.equal(oddTotal.get("bk"), 24);
  assert.equal(oddTotal.get("bc"), 8);
  assert.equal(oddTotal.get("bd"), 0);

  // 5) Semua Bolu Susu 0 -> tetap 0
  const allZero = roundPlanQuantitiesForKitchen([
    { id: "bk", sku: "BK", rawQty: 0 },
    { id: "bc", sku: "BC", rawQty: 0 },
    { id: "bd", sku: "BD", rawQty: 0 },
  ]);
  assert.equal(allZero.get("bk"), 0);
  assert.equal(allZero.get("bc"), 0);
  assert.equal(allZero.get("bd"), 0);
});

test("computeKitchenOrderSummary flags unbalanced manual Bolu Susu edits and formatKitchenOrderWhatsApp outputs Bolu-only summary", () => {
  const unbalanced = computeKitchenOrderSummary([
    { sku: "BK", qty: 16 },
    { sku: "BC", qty: 8 },
  ]);
  assert.equal(unbalanced.boluTotalBoxes, 24);
  assert.equal(unbalanced.boluTotalLoyang, 3);
  assert.equal(unbalanced.boluTotalRecipes, 1.5);
  assert.equal(unbalanced.boluIsRecipeBalanced, false);

  const msg = formatKitchenOrderWhatsApp({
    orderTitle: "Orderan ke-2",
    items: [
      { sku: "BK", name: "Bolu Susu Keju", categoryName: "Bolu Susu", qty: 8 },
      { sku: "BC", name: "Bolu Susu Coklat", categoryName: "Bolu Susu", qty: 8 },
    ],
  });
  assert.equal(msg, "Orderan ke-2\n\nBK:8\nBC:8\n\nBolu Susu: 1 Resep (2 Loyang)");
});

test("roundPlanQuantitiesForKitchen enforces Roti Durian Sobek 1 recipe = 5 DS or 10 DSM (mixable)", () => {
  assert.deepEqual([...DURIAN_SOBEK_SKUS], ["DS", "DSM"]);

  // 1) Pas 1 resep campuran (3 DS + 4 DSM = 10 mini-unit = 5 eq)
  const exactMix = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 3 },
    { id: "dsm", sku: "DSM", rawQty: 4 },
  ]);
  assert.equal(exactMix.get("ds"), 3);
  assert.equal(exactMix.get("dsm"), 4);

  // 2) Kurang 1 mini-unit (3 DS + 3 DSM = 9) -> DSM +1 menjadi 4
  const plusOneMini = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 3 },
    { id: "dsm", sku: "DSM", rawQty: 3 },
  ]);
  assert.equal(plusOneMini.get("ds"), 3);
  assert.equal(plusOneMini.get("dsm"), 4);

  // 3) Kurang genap dominan DS (2 DS + 2 DSM = 6 mini, kurang 4 -> DS +2)
  const domRegular = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 2 },
    { id: "dsm", sku: "DSM", rawQty: 2 },
  ]);
  assert.equal(domRegular.get("ds"), 4);
  assert.equal(domRegular.get("dsm"), 2);

  // 4) Dominan DSM (1 DS + 5 DSM = 7 mini, kurang 3 -> 1 mini + 1 pasang ke DSM => DS=1, DSM=8)
  const domMini = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 1 },
    { id: "dsm", sku: "DSM", rawQty: 5 },
  ]);
  assert.equal(domMini.get("ds"), 1);
  assert.equal(domMini.get("dsm"), 8);

  // 5) Hanya DS (3 -> 5, 6 -> 10)
  const dsOnly1 = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 3 },
    { id: "dsm", sku: "DSM", rawQty: 0 },
  ]);
  assert.equal(dsOnly1.get("ds"), 5);
  assert.equal(dsOnly1.get("dsm"), 0);

  const dsOnly2 = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 6 },
    { id: "dsm", sku: "DSM", rawQty: 0 },
  ]);
  assert.equal(dsOnly2.get("ds"), 10);
  assert.equal(dsOnly2.get("dsm"), 0);

  // 6) Hanya DSM (4 -> 10)
  const dsmOnly = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 0 },
    { id: "dsm", sku: "DSM", rawQty: 4 },
  ]);
  assert.equal(dsmOnly.get("ds"), 0);
  assert.equal(dsmOnly.get("dsm"), 10);

  // 7) Semua 0 -> tetap 0
  const zeroDurian = roundPlanQuantitiesForKitchen([
    { id: "ds", sku: "DS", rawQty: 0 },
    { id: "dsm", sku: "DSM", rawQty: 0 },
  ]);
  assert.equal(zeroDurian.get("ds"), 0);
  assert.equal(zeroDurian.get("dsm"), 0);
});

test("computeKitchenOrderSummary flags unbalanced manual Durian Sobek edits and WA excludes Durian Sobek recipe line", () => {
  const unbalanced = computeKitchenOrderSummary([
    { sku: "DS", qty: 2 },
    { sku: "DSM", qty: 3 },
  ]);
  assert.equal(unbalanced.durianRegularEq, 3.5);
  assert.equal(unbalanced.durianTotalRecipes, 0.7);
  assert.equal(unbalanced.durianIsRecipeBalanced, false);

  const msg = formatKitchenOrderWhatsApp({
    orderTitle: "Orderan ke-1",
    items: [
      { sku: "DS", name: "Roti Durian Sobek", categoryName: "Roti Durian Sobek", qty: 3 },
      { sku: "DSM", name: "Roti Durian Sobek Mini", categoryName: "Roti Durian Sobek", qty: 4 },
    ],
  });
  assert.equal(msg, "Orderan ke-1\n\nDS:3\nDSM:4");
});

test("computeKitchenOrderSummary rejects Bolu Susu splits whose total is a recipe multiple but flavors are not whole loyang (8 box)", () => {
  const fractionalLoyang = computeKitchenOrderSummary([
    { sku: "BK", qty: 10 },
    { sku: "BC", qty: 6 },
    { sku: "BD", qty: 0 },
  ]);
  assert.equal(fractionalLoyang.boluTotalBoxes, 16);
  assert.equal(fractionalLoyang.boluTotalLoyang, 2);
  assert.equal(fractionalLoyang.boluTotalRecipes, 1);
  assert.equal(fractionalLoyang.boluIsRecipeBalanced, false);
});
