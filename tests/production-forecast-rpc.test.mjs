import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

function loadDotEnv() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index);
    const value = trimmed.slice(index + 1);
    process.env[key] ??= value;
  }
}

async function must(label, promise) {
  const result = await promise;
  if (result.error) {
    throw new Error(`${label}: ${result.error.message}`);
  }
  return result.data;
}

async function mustFail(label, promise) {
  const result = await promise;
  assert.ok(result.error, `${label}: expected error, but succeeded`);
  return result.error;
}

test("Production forecast RPC, shift bucketing, and national_holidays RLS against local Supabase", async (t) => {
  loadDotEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anon || !service) {
    t.skip("Supabase env vars are not configured.");
    return;
  }
  if (!url.includes("127.0.0.1") && !url.includes("localhost")) {
    t.skip("Forecast integration test only runs against local Supabase.");
    return;
  }

  const admin = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const runId = `forecast-${Date.now()}`;
  const password = `Test-${Date.now()}-Pass!`;

  const locations = await must(
    "fetch locations",
    admin
      .from("locations")
      .select("id, code, type")
      .eq("is_active", true)
      .order("code", { ascending: true }),
  );
  const central = locations.find((l) => l.type === "central_kitchen");
  const outlets = locations.filter((l) => l.type === "outlet");
  assert.ok(central && outlets.length >= 2, "central + 2 outlets required");
  const outletA = outlets[0];
  const outletB = outlets[1];

  const createdUsers = [];
  const createdProductIds = [];
  const createdHolidayDates = [];

  async function createSignedInUser(tag, role, outletId) {
    const email = `${runId}-${tag}@example.test`;
    const created = await must(
      `create auth user ${tag}`,
      admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: `Test ${tag}` },
      }),
    );
    const userId = created.user.id;
    createdUsers.push(userId);
    await must(
      `insert profile ${tag}`,
      admin.from("profiles").insert({
        id: userId,
        full_name: `Test ${tag}`,
        role,
        outlet_id: outletId,
        is_active: true,
      }),
    );
    const client = createClient(url, anon, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    await must(
      `sign in ${tag}`,
      client.auth.signInWithPassword({ email, password }),
    );
    return { userId, client };
  }

  t.after(async () => {
    for (const d of createdHolidayDates) {
      await admin.from("national_holidays").delete().eq("holiday_date", d);
    }
    for (const pid of createdProductIds) {
      const { data: saleItemRows } = await admin
        .from("sale_items")
        .select("sale_id")
        .eq("product_id", pid);
      const saleIds = [...new Set((saleItemRows ?? []).map((r) => r.sale_id))];
      const { data: transferItemRows } = await admin
        .from("transfer_items")
        .select("transfer_id")
        .eq("product_id", pid);
      const transferIds = [
        ...new Set((transferItemRows ?? []).map((r) => r.transfer_id)),
      ];

      await admin.from("stock_movements").delete().eq("product_id", pid);
      if (transferIds.length > 0) {
        await admin.from("transfers").delete().in("id", transferIds);
      }
      if (saleIds.length > 0) {
        await admin.from("sales").delete().in("id", saleIds);
      }
      await admin.from("stock_batches").delete().eq("product_id", pid);
      await admin.from("products").delete().eq("id", pid);
    }
    for (const uid of createdUsers) {
      await admin.from("profiles").delete().eq("id", uid);
      await admin.auth.admin.deleteUser(uid);
    }
  });

  const adminUser = await createSignedInUser("admin", "super_admin", null);
  const cashierA = await createSignedInUser("cashier-a", "cashier", outletA.id);
  const anonClient = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Holidays pre-seeded + RLS enforcement
  const holidayList = await must(
    "cashier reads seeded national_holidays",
    cashierA.client
      .from("national_holidays")
      .select("holiday_date, name")
      .eq("holiday_date", "2026-08-17"),
  );
  assert.equal(holidayList.length, 1);

  await mustFail(
    "cashier cannot insert national_holidays",
    cashierA.client
      .from("national_holidays")
      .insert({ holiday_date: "2029-01-02", name: "Unauthorized" }),
  );

  createdHolidayDates.push("2029-01-02");
  await must(
    "super_admin can insert national_holidays",
    adminUser.client
      .from("national_holidays")
      .insert({ holiday_date: "2029-01-02", name: "Libur Khusus Test" }),
  );

  // 2. Security: anon & cashier cannot call fn_production_forecast_inputs
  await mustFail(
    "anon rejected on fn_production_forecast_inputs",
    anonClient.rpc("fn_production_forecast_inputs", {
      p_target_date: "2026-09-10",
      p_shift: "morning",
    }),
  );
  await mustFail(
    "cashier rejected on fn_production_forecast_inputs",
    cashierA.client.rpc("fn_production_forecast_inputs", {
      p_target_date: "2026-09-10",
      p_shift: "morning",
    }),
  );

  // 3. Create isolated test product & seed stock at outletA and central
  const prod = await must(
    "create isolated forecast test product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-PRD`,
        name: `${runId} Croissant`,
        unit: "pcs",
        is_perishable: true,
        default_shelf_life_hours: 48,
      })
      .select("id")
      .single(),
  );
  createdProductIds.push(prod.id);

  await must(
    "seed initial batches at outletA and central",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: prod.id,
          quantity: 50,
          produced_at: "2026-09-01T00:00:00.000Z",
          expires_at: "2026-09-15T00:00:00.000Z",
          notes: `${runId}:seedA`,
        },
        {
          location_id: central.id,
          product_id: prod.id,
          quantity: 20,
          produced_at: "2026-09-01T00:00:00.000Z",
          expires_at: "2026-09-15T00:00:00.000Z",
          notes: `${runId}:seedCP`,
        },
      ],
    }),
  );

  const centralBatch = await must(
    "fetch central batch",
    admin
      .from("stock_batches")
      .select("id")
      .eq("product_id", prod.id)
      .eq("location_id", central.id)
      .single(),
  );

  // Record 3 sales at outletA:
  // - Morning window: 2026-09-08 09:00 WIB (02:00Z) qty 7 -> belongs to morning on 2026-09-08
  // - Voided morning sale: 2026-09-08 11:00 WIB (04:00Z) qty 99 -> MUST be excluded!
  // - Afternoon window crossing midnight: 2026-09-08 16:00 WIB (09:00Z) qty 4
  //   + 2026-09-09 05:00 WIB (2026-09-08T22:00Z) qty 3 -> BOTH bucket into shift_date 2026-09-08 afternoon (total 7)!
  await must(
    "record valid morning sale",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2026-09-08T02:00:00.000Z",
      p_notes: `${runId}:morn`,
      p_items: [{ product_id: prod.id, quantity: 7 }],
    }),
  );
  const voidSaleId = await must(
    "record sale to be voided",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2026-09-08T04:00:00.000Z",
      p_notes: `${runId}:void`,
      p_items: [{ product_id: prod.id, quantity: 9 }],
    }),
  );
  await must(
    "void the morning sale",
    adminUser.client.rpc("fn_void_sale", {
      p_sale_id: voidSaleId,
      p_reason: "test void exclusion",
    }),
  );
  await must(
    "record afternoon 16:00 WIB sale",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2026-09-08T09:00:00.000Z",
      p_notes: `${runId}:aft1`,
      p_items: [{ product_id: prod.id, quantity: 4 }],
    }),
  );
  await must(
    "record late-night 05:00 WIB next-day sale",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2026-09-08T22:00:00.000Z",
      p_notes: `${runId}:aft2`,
      p_items: [{ product_id: prod.id, quantity: 3 }],
    }),
  );

  // Create pending transfer from central -> outletB for qty 6 (in_transit check)
  await must(
    "create pending transfer central -> outletB",
    adminUser.client.rpc("fn_create_transfer", {
      p_from_location_id: central.id,
      p_to_location_id: outletB.id,
      p_mode: "two_way",
      p_notes: `${runId}:otw`,
      p_items: [{ source_batch_id: centralBatch.id, quantity: 6 }],
    }),
  );

  // Also test morning inputs on targetDate 2026-09-10
  const morningInputs = await must(
    "fetch morning forecast inputs",
    adminUser.client.rpc("fn_production_forecast_inputs", {
      p_target_date: "2026-09-10",
      p_shift: "morning",
      p_lookback_days: 30,
    }),
  );

  const mornSalesForProd = morningInputs.sales_by_day.filter(
    (r) => r.product_id === prod.id,
  );
  assert.equal(mornSalesForProd.length, 1);
  assert.equal(mornSalesForProd[0].shift_date, "2026-09-08");
  assert.equal(Number(mornSalesForProd[0].qty), 7); // voided sale (9) excluded!

  // Check outletA stock = 50 - 7 - 4 - 3 = 36 (voided 9 restored), central = 20 - 6 = 14
  const stockA = morningInputs.outlet_stock.find(
    (r) => r.product_id === prod.id && r.location_id === outletA.id,
  );
  const stockCP = morningInputs.outlet_stock.find(
    (r) => r.product_id === prod.id && r.location_id === central.id,
  );
  assert.equal(Number(stockA?.qty), 36);
  assert.equal(Number(stockCP?.qty), 14);

  const otwB = morningInputs.in_transit.find(
    (r) => r.product_id === prod.id && r.to_location_id === outletB.id,
  );
  assert.equal(Number(otwB?.qty), 6);

  // Verify Sep-Nov 2026 baselines are returned for both weekday & weekend_or_holiday
  assert.ok(Array.isArray(morningInputs.baselines));
  assert.ok(
    morningInputs.baselines.length >= 300,
    `expected >= 300 baseline rows, got ${morningInputs.baselines.length}`,
  );
  const groupsPresent = new Set(morningInputs.baselines.map((b) => b.history_group));
  assert.ok(groupsPresent.has("weekday") && groupsPresent.has("weekend_or_holiday"));

  await mustFail(
    "cashier cannot write production_forecast_baselines",
    cashierA.client.from("production_forecast_baselines").insert({
      location_id: outletA.id,
      product_id: prod.id,
      history_group: "weekday",
      daily_avg: 99,
      sample_days: 1,
    }),
  );

  // Check afternoon inputs on targetDate 2026-09-09 (should sum 16:00 + 05:00 WIB under 2026-09-08 = 7)
  const aftInputs = await must(
    "fetch afternoon forecast inputs",
    adminUser.client.rpc("fn_production_forecast_inputs", {
      p_target_date: "2026-09-09",
      p_shift: "afternoon",
      p_lookback_days: 30,
    }),
  );
  const aftSalesForProd = aftInputs.sales_by_day.filter(
    (r) => r.product_id === prod.id,
  );
  assert.equal(aftSalesForProd.length, 1);
  assert.equal(aftSalesForProd[0].shift_date, "2026-09-08");
  assert.equal(Number(aftSalesForProd[0].qty), 7);

  // Verify expired batches are excluded from forecast outlet_stock at targetDate 2026-09-16 (after 2026-09-15T00:00Z expiry)
  const postExpiryInputs = await must(
    "fetch forecast inputs after batch expiry",
    adminUser.client.rpc("fn_production_forecast_inputs", {
      p_target_date: "2026-09-16",
      p_shift: "morning",
      p_lookback_days: 30,
    }),
  );
  const expiredStockA = postExpiryInputs.outlet_stock.find(
    (r) => r.product_id === prod.id && r.location_id === outletA.id,
  );
  assert.equal(expiredStockA, undefined, "expired batch must not count toward forecast outlet_stock");

  // Verify on today's active session, a batch that expired 1h ago (after session start 07:00 WIB) AND in_transit from an expired batch are excluded
  const jakartaToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const activeExpiredProd = await must(
    "create active-session expired forecast product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-ACTEXP`,
        name: `${runId} ActiveExpired`,
        unit: "pcs",
        is_perishable: true,
        default_shelf_life_hours: 24,
      })
      .select("id")
      .single(),
  );
  createdProductIds.push(activeExpiredProd.id);

  await must(
    "seed batch expired 30m ago at outletA and central",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: activeExpiredProd.id,
          quantity: 12,
          produced_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
          expires_at: new Date(Date.now() - 1800_000).toISOString(),
          notes: `${runId}:just-expired-A`,
        },
        {
          location_id: central.id,
          product_id: activeExpiredProd.id,
          quantity: 8,
          produced_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
          expires_at: new Date(Date.now() - 1800_000).toISOString(),
          notes: `${runId}:just-expired-CP`,
        },
      ],
    }),
  );
  const expCpBatch = await must(
    "fetch just-expired CP batch",
    admin
      .from("stock_batches")
      .select("id")
      .eq("product_id", activeExpiredProd.id)
      .eq("location_id", central.id)
      .single(),
  );
  await must(
    "create pending transfer from just-expired CP batch",
    adminUser.client.rpc("fn_create_transfer", {
      p_from_location_id: central.id,
      p_to_location_id: outletA.id,
      p_mode: "two_way",
      p_notes: `${runId}:exp-otw`,
      p_items: [{ source_batch_id: expCpBatch.id, quantity: 4 }],
    }),
  );

  const todayInputs = await must(
    "fetch forecast inputs for today",
    adminUser.client.rpc("fn_production_forecast_inputs", {
      p_target_date: jakartaToday,
      p_shift: "morning",
      p_lookback_days: 30,
    }),
  );
  assert.equal(
    todayInputs.outlet_stock.find(
      (r) => r.product_id === activeExpiredProd.id && r.location_id === outletA.id,
    ),
    undefined,
    "currently-expired batch on today's session must not count as outlet_stock",
  );
  assert.equal(
    todayInputs.in_transit.find(
      (r) => r.product_id === activeExpiredProd.id && r.to_location_id === outletA.id,
    ),
    undefined,
    "expired in_transit batch on today's session must not count as in_transit",
  );
});
