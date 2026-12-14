import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyJakartaDate,
  computeProductionPlan,
  filterProductionPlanCategories,
  filterProductionPlanProducts,
  formatProductionWhatsApp,
  getDefaultProductionSession,
  isProductionPlanCategory,
} from "../src/lib/production-forecast.ts";

const holidays = [
  { holiday_date: "2026-08-17", name: "Hari Kemerdekaan RI" },
];

const outlets = [
  { id: "out-a", code: "CPT", name: "Ciputat" },
  { id: "out-b", code: "CLD", name: "Ciledug" },
];

const products = [
  {
    id: "prod-1",
    sku: "RBG-01",
    name: "Roti Bakso Original",
    unit: "pcs",
    category_id: "cat-1",
    is_perishable: true,
    category: { id: "cat-1", name: "Roti", icon: null, color: "#f97316" },
  },
];

test("classifyJakartaDate separates weekday, weekend, and treats national holiday as weekend_or_holiday", () => {
  // 2026-08-17 is Monday (Kemerdekaan)
  const monHoliday = classifyJakartaDate("2026-08-17", holidays);
  assert.equal(monHoliday.dayType, "holiday");
  assert.equal(monHoliday.historyGroup, "weekend_or_holiday");
  assert.equal(monHoliday.holidayName, "Hari Kemerdekaan RI");

  // 2026-08-18 is Tuesday (normal weekday)
  const tue = classifyJakartaDate("2026-08-18", holidays);
  assert.equal(tue.dayType, "weekday");
  assert.equal(tue.historyGroup, "weekday");
  assert.equal(tue.holidayName, null);

  // 2026-08-14 is Friday -> classified as weekend (Fri-Sun rule)
  const fri = classifyJakartaDate("2026-08-14", holidays);
  assert.equal(fri.dayType, "weekend");
  assert.equal(fri.historyGroup, "weekend_or_holiday");

  // 2026-08-15 is Saturday -> weekend
  const sat = classifyJakartaDate("2026-08-15", holidays);
  assert.equal(sat.dayType, "weekend");
  assert.equal(sat.historyGroup, "weekend_or_holiday");
});

test("getDefaultProductionSession switches morning vs afternoon based on Asia/Jakarta hour", () => {
  // 08:30 WIB (01:30 UTC) -> today morning
  assert.deepEqual(
    getDefaultProductionSession(new Date("2026-08-18T01:30:00.000Z")),
    { date: "2026-08-18", shift: "morning" },
  );
  // 14:00 WIB (07:00 UTC) -> today afternoon
  assert.deepEqual(
    getDefaultProductionSession(new Date("2026-08-18T07:00:00.000Z")),
    { date: "2026-08-18", shift: "afternoon" },
  );
  // 22:00 WIB (15:00 UTC) -> tomorrow morning
  assert.deepEqual(
    getDefaultProductionSession(new Date("2026-08-18T15:00:00.000Z")),
    { date: "2026-08-19", shift: "morning" },
  );
});

test("computeProductionPlan computes WMA, applies weekend/holiday grouping, booster, buffer, stock+OTW, CP stock, and overrides", () => {
  // Target: Monday 2026-08-17 (National Holiday)
  // out-a has 2 matching weekend_or_holiday dates (2026-08-15 qty=20, 2026-08-08 qty=10)
  // AND 1 weekday date (Thursday 2026-08-13 qty=100) which MUST NOT pollute weekend/holiday group!
  // out-b has NO weekend_or_holiday dates, only 1 weekday operating date (2026-08-13 qty=10) -> fallbackUsed = true
  const inputs = {
    holidays,
    active_sale_dates: [
      { shift_date: "2026-08-15", location_id: "out-a" }, // weight 0.8^(2/7)
      { shift_date: "2026-08-08", location_id: "out-a" }, // weight 0.8^(9/7)
      { shift_date: "2026-08-13", location_id: "out-a" }, // weekday (Thu), ignored for out-a
      { shift_date: "2026-08-13", location_id: "out-b" }, // fallback for out-b
    ],
    sales_by_day: [
      { shift_date: "2026-08-15", location_id: "out-a", product_id: "prod-1", qty: 20 },
      { shift_date: "2026-08-08", location_id: "out-a", product_id: "prod-1", qty: 10 },
      { shift_date: "2026-08-13", location_id: "out-a", product_id: "prod-1", qty: 100 },
      { shift_date: "2026-08-13", location_id: "out-b", product_id: "prod-1", qty: 10 },
    ],
    outlet_stock: [
      { location_id: "out-a", product_id: "prod-1", qty: 5 },
      { location_id: "out-b", product_id: "prod-1", qty: 2 },
      { location_id: "cp-1", product_id: "prod-1", qty: 3 },
    ],
    in_transit: [
      { to_location_id: "out-a", product_id: "prod-1", qty: 4 },
    ],
  };

  const w1 = Math.pow(0.8, 2 / 7);
  const w2 = Math.pow(0.8, 9 / 7);
  const expectedBaseA = (20 * w1 + 10 * w2) / (w1 + w2); // ~15.556
  // holiday booster 10%, buffer 15%: Math.ceil(expectedBaseA * 1.1 * 1.15)
  const expectedDemandA = Math.ceil(expectedBaseA * 1.1 * 1.15); // Math.ceil(~19.678) = 20
  const expectedRecA = Math.max(0, expectedDemandA - 5 - 4); // 20 - 5 - 4 = 11

  // out-b: base=10, holiday booster 10% + buffer 15% => Math.ceil(10 * 1.1 * 1.15 = 12.65) = 13
  // out-b stock=2, otw=0 => rec = 11
  const plan = computeProductionPlan({
    targetDate: "2026-08-17",
    shift: "morning",
    outlets,
    centralKitchenIds: ["cp-1"],
    products,
    inputs,
    bufferPct: 15,
    holidayBoosterPct: 10,
    subtractCpStock: true,
  });

  assert.equal(plan.outletMetaById["out-a"].sampleCount, 2);
  assert.equal(plan.outletMetaById["out-a"].fallbackUsed, false);
  assert.equal(plan.outletMetaById["out-b"].sampleCount, 1);
  assert.equal(plan.outletMetaById["out-b"].fallbackUsed, true);

  const row = plan.rows[0];
  assert.equal(row.allocations["out-a"].targetDemand, expectedDemandA);
  assert.equal(row.allocations["out-a"].recommendedQty, expectedRecA);
  assert.equal(row.allocations["out-b"].targetDemand, 13);
  assert.equal(row.allocations["out-b"].recommendedQty, 11);
  assert.equal(row.totalOutletNeed, expectedRecA + 11);
  assert.equal(row.cpStock, 3);
  assert.equal(row.recommendedProductionQty, expectedRecA + 11 - 3);

  // Manual override on out-b to 20, subtractCpStock=false
  const planOverride = computeProductionPlan({
    targetDate: "2026-08-17",
    shift: "morning",
    outlets,
    centralKitchenIds: ["cp-1"],
    products,
    inputs,
    bufferPct: 15,
    holidayBoosterPct: 10,
    subtractCpStock: false,
    manualOverrides: { "prod-1:out-b": 20 },
  });
  assert.equal(planOverride.rows[0].allocations["out-b"].isOverridden, true);
  assert.equal(planOverride.rows[0].allocations["out-b"].finalQty, 20);
  assert.equal(planOverride.rows[0].recommendedProductionQty, expectedRecA + 20);

  const wa = formatProductionWhatsApp(plan, {
    outlets,
    bufferPct: 15,
    holidayBoosterPct: 10,
    subtractCpStock: true,
  });
  assert.match(wa, /RENCANA PRODUKSI CENTRAL PASTRY/);
  assert.match(wa, /Hari Libur Nasional \(Hari Kemerdekaan RI\)/);
  assert.match(wa, /Roti Bakso Original/);
  assert.match(wa, /CPT - Ciputat/);
});

test("computeProductionPlan counts zero-sale operating days in denominator", () => {
  // Outlet operated on both 2026-08-17 and 2026-08-10 (both Mondays, non-holiday here)
  // Product sold 10 on 2026-08-17 and 0 on 2026-08-10
  const inputs = {
    holidays: [],
    active_sale_dates: [
      { shift_date: "2026-08-17", location_id: "out-a" },
      { shift_date: "2026-08-10", location_id: "out-a" },
    ],
    sales_by_day: [
      { shift_date: "2026-08-17", location_id: "out-a", product_id: "prod-1", qty: 10 },
    ],
    outlet_stock: [],
    in_transit: [],
  };

  const plan = computeProductionPlan({
    targetDate: "2026-08-24",
    shift: "morning",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products,
    inputs,
    bufferPct: 0,
    holidayBoosterPct: 0,
    subtractCpStock: false,
  });

  const alloc = plan.rows[0].allocations["out-a"];
  // Because 2026-08-17 is closer than 2026-08-10, weighted average > 5 and < 10
  assert.ok(alloc.baseForecast > 5 && alloc.baseForecast < 6, `got ${alloc.baseForecast}`);
  assert.equal(alloc.targetDemand, 6);
});

test("computeProductionPlan blends Sep-Nov baseline with live sessions over first 4 matching days", () => {
  // Target: Tuesday 2026-12-15 (weekday).
  // Baseline daily_avg = 20. With morningSharePct = 60, morning baseline = 12, afternoon = 8.
  const baselines = [
    {
      location_id: "out-a",
      product_id: "prod-1",
      history_group: "weekday",
      daily_avg: 20,
      sample_days: 52,
    },
  ];

  // 1) 0 live sessions -> 100% baseline
  const plan0 = computeProductionPlan({
    targetDate: "2026-12-15",
    shift: "morning",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products,
    inputs: {
      holidays: [],
      active_sale_dates: [],
      sales_by_day: [],
      outlet_stock: [],
      in_transit: [],
      baselines,
    },
    bufferPct: 0,
    holidayBoosterPct: 0,
    morningSharePct: 60,
    subtractCpStock: false,
  });
  assert.equal(plan0.outletMetaById["out-a"].hasBaseline, true);
  assert.equal(plan0.rows[0].allocations["out-a"].forecastSource, "baseline");
  assert.equal(plan0.rows[0].allocations["out-a"].baseForecast, 12);

  // Afternoon gets remaining 40% = 8
  const plan0Aft = computeProductionPlan({
    targetDate: "2026-12-15",
    shift: "afternoon",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products,
    inputs: {
      holidays: [],
      active_sale_dates: [],
      sales_by_day: [],
      outlet_stock: [],
      in_transit: [],
      baselines,
    },
    bufferPct: 0,
    holidayBoosterPct: 0,
    morningSharePct: 60,
    subtractCpStock: false,
  });
  assert.equal(plan0Aft.rows[0].allocations["out-a"].baseForecast, 8);

  // 2) 2 live weekday sessions with qty=20 -> 50% live (20) + 50% baseline (12) = 16
  const plan2 = computeProductionPlan({
    targetDate: "2026-12-15",
    shift: "morning",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products,
    inputs: {
      holidays: [],
      active_sale_dates: [
        { shift_date: "2026-12-14", location_id: "out-a" },
        { shift_date: "2026-12-10", location_id: "out-a" },
      ],
      sales_by_day: [
        { shift_date: "2026-12-14", location_id: "out-a", product_id: "prod-1", qty: 20 },
        { shift_date: "2026-12-10", location_id: "out-a", product_id: "prod-1", qty: 20 },
      ],
      outlet_stock: [],
      in_transit: [],
      baselines,
    },
    bufferPct: 0,
    holidayBoosterPct: 0,
    morningSharePct: 60,
    subtractCpStock: false,
  });
  assert.equal(plan2.rows[0].allocations["out-a"].forecastSource, "blended");
  assert.equal(plan2.rows[0].allocations["out-a"].baseForecast, 16);

  // 3) 4 live weekday sessions with qty=20 -> 100% live (20)
  const plan4 = computeProductionPlan({
    targetDate: "2026-12-15",
    shift: "morning",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products,
    inputs: {
      holidays: [],
      active_sale_dates: [
        { shift_date: "2026-12-14", location_id: "out-a" },
        { shift_date: "2026-12-10", location_id: "out-a" },
        { shift_date: "2026-12-09", location_id: "out-a" },
        { shift_date: "2026-12-08", location_id: "out-a" },
      ],
      sales_by_day: [
        { shift_date: "2026-12-14", location_id: "out-a", product_id: "prod-1", qty: 20 },
        { shift_date: "2026-12-10", location_id: "out-a", product_id: "prod-1", qty: 20 },
        { shift_date: "2026-12-09", location_id: "out-a", product_id: "prod-1", qty: 20 },
        { shift_date: "2026-12-08", location_id: "out-a", product_id: "prod-1", qty: 20 },
      ],
      outlet_stock: [],
      in_transit: [],
      baselines,
    },
    bufferPct: 0,
    holidayBoosterPct: 0,
    morningSharePct: 60,
    subtractCpStock: false,
  });
  assert.equal(plan4.rows[0].allocations["out-a"].forecastSource, "live");
  assert.equal(plan4.rows[0].allocations["out-a"].baseForecast, 20);
});

test("filterProductionPlanCategories & filterProductionPlanProducts keep only Abon Gulung, Roti Durian Sobek, and Bolu Susu", () => {
  const categories = [
    { id: "c-ag", code: "ag", name: "Abon Gulung" },
    { id: "c-agm", code: "agm", name: "Abon Gulung Mini" },
    { id: "c-bs", code: "bs", name: "Bolu Susu" },
    { id: "c-rt", code: "rt", name: "Roti Durian Sobek" },
    { id: "c-at100", code: "at100", name: "Abon Toples 100grm" },
    { id: "c-at200", code: "at200", name: "Abon Toples 200grm" },
    { id: "c-si", code: "si", name: "Sambal Iris" },
    { id: "c-box", code: "box", name: "Box" },
    { id: "c-custom-ag", code: "custom", name: "Abon Gulung Spesial" },
  ];

  assert.equal(isProductionPlanCategory({ code: "ag", name: "Abon Gulung" }), true);
  assert.equal(isProductionPlanCategory({ code: "agm", name: "Abon Gulung Mini" }), true);
  assert.equal(isProductionPlanCategory({ code: "bs", name: "Bolu Susu" }), true);
  assert.equal(isProductionPlanCategory({ code: "rt", name: "Roti Durian Sobek" }), true);
  assert.equal(isProductionPlanCategory({ code: "custom", name: "Abon Gulung Spesial" }), true);
  assert.equal(isProductionPlanCategory({ code: "at100", name: "Abon Toples 100grm" }), false);
  assert.equal(isProductionPlanCategory({ code: "box", name: "Box" }), false);
  assert.equal(isProductionPlanCategory(null), false);

  const filteredCats = filterProductionPlanCategories(categories);
  assert.deepEqual(
    filteredCats.map((c) => c.code),
    ["ag", "agm", "bs", "rt", "custom"],
  );

  const allProducts = [
    { id: "p-so", sku: "SO", category_id: "c-ag", category: { name: "Abon Gulung" } },
    { id: "p-som", sku: "SOM", category_id: "c-agm", category: { name: "Abon Gulung Mini" } },
    { id: "p-bk", sku: "BK", category_id: "c-bs", category: { name: "Bolu Susu" } },
    { id: "p-ds", sku: "DS", category_id: "c-rt", category: { name: "Roti Durian Sobek" } },
    { id: "p-aso", sku: "ASO100", category_id: "c-at100", category: { name: "Abon Toples 100grm" } },
    { id: "p-sis", sku: "SIS", category_id: "c-si", category: { name: "Sambal Iris" } },
    { id: "p-bag", sku: "B-AG", category_id: "c-box", category: { name: "Box" } },
    { id: "p-uncat", sku: "OTHER", category_id: null, category: null },
  ];

  const filteredProducts = filterProductionPlanProducts(allProducts, categories);
  assert.deepEqual(
    filteredProducts.map((p) => p.sku),
    ["SO", "SOM", "BK", "DS"],
  );
});

test("computeProductionPlan falls back across day groups for unbaselined products even when outlet has baselines for other SKUs", () => {
  const newProd = {
    id: "prod-new",
    sku: "NEW-1",
    name: "Produk Baru",
    unit: "box",
    category_id: "cat-1",
    is_perishable: true,
    category: { id: "cat-1", name: "Roti", icon: null, color: "#f97316" },
  };
  const plan = computeProductionPlan({
    targetDate: "2026-12-19", // Saturday (weekend)
    shift: "morning",
    outlets: [outlets[0]],
    centralKitchenIds: [],
    products: [newProd],
    inputs: {
      holidays: [],
      // Outlet memiliki baseline SKU lain (`prod-1`), tetapi `prod-new` baru dijual di weekday
      baselines: [
        {
          location_id: "out-a",
          product_id: "prod-1",
          history_group: "weekend_or_holiday",
          daily_avg: 10,
          sample_days: 30,
        },
      ],
      active_sale_dates: [{ shift_date: "2026-12-16", location_id: "out-a" }],
      sales_by_day: [
        { shift_date: "2026-12-16", location_id: "out-a", product_id: "prod-new", qty: 6 },
      ],
      outlet_stock: [],
      in_transit: [],
    },
    bufferPct: 0,
    holidayBoosterPct: 0,
    morningSharePct: 50,
    subtractCpStock: false,
  });
  assert.ok(Math.abs(plan.rows[0].allocations["out-a"].baseForecast - 6) < 1e-9);
  assert.equal(plan.rows[0].allocations["out-a"].forecastSource, "live");
});
