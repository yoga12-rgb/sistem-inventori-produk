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

async function mustAffectZeroOrFail(label, promise) {
  const result = await promise;
  if (result.error) return;
  assert.ok(
    Array.isArray(result.data) && result.data.length === 0,
    `${label}: expected RLS error or 0 affected rows, got ${JSON.stringify(result.data)}`,
  );
}

test("P0 security & integrity regressions against local Supabase", async (t) => {
  loadDotEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anon || !service) {
    t.skip("Supabase env vars are not configured.");
    return;
  }
  if (!url.includes("127.0.0.1") && !url.includes("localhost")) {
    t.skip("Security regression test only runs against local Supabase.");
    return;
  }

  const admin = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const runId = `p0-sec-${Date.now()}`;
  const password = `Test-${Date.now()}-Pass!`;

  const [locations, products] = await Promise.all([
    must(
      "fetch locations",
      admin
        .from("locations")
        .select("id, code, type")
        .eq("is_active", true)
        .order("code", { ascending: true }),
    ),
    must(
      "fetch products",
      admin
        .from("products")
        .select("id, sku, is_perishable")
        .eq("is_active", true)
        .eq("is_perishable", true)
        .order("sku", { ascending: true })
        .limit(2),
    ),
  ]);

  const central = locations.find((l) => l.type === "central_kitchen");
  const outlets = locations.filter((l) => l.type === "outlet");
  assert.ok(central, "central kitchen required in seed");
  assert.ok(outlets.length >= 2, "at least two outlets required in seed");
  assert.ok(products.length >= 2, "at least two perishable products required");

  const outletA = outlets[0];
  const outletB = outlets[1];
  const productA = products[0];
  const productB = products[1];

  const createdUsers = [];
  t.after(async () => {
    for (const userId of createdUsers) {
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
    }
  });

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

  const adminUser = await createSignedInUser("admin", "super_admin", null);
  const cashierA = await createSignedInUser("cashier-a", "cashier", outletA.id);
  const cashierB = await createSignedInUser("cashier-b", "cashier", outletB.id);
  const deactivatedCashier = await createSignedInUser(
    "deactivated",
    "cashier",
    outletA.id,
  );
  const anonClient = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const nowMs = Date.now();
  const producedAt = new Date(nowMs - 3600_000).toISOString();
  const expiresAt = new Date(nowMs + 5 * 86400_000).toISOString();

  // Seed initial batches via admin RPC
  await must(
    "seed test batches",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: productA.id,
          quantity: 20,
          produced_at: producedAt,
          expires_at: expiresAt,
          notes: `${runId}:outletA`,
        },
        {
          location_id: central.id,
          product_id: productB.id,
          quantity: 10,
          produced_at: producedAt,
          expires_at: expiresAt,
          notes: `${runId}:central`,
        },
      ],
    }),
  );

  const outletABatch = await must(
    "fetch outletA batch",
    admin
      .from("stock_batches")
      .select("id, remaining_qty")
      .eq("notes", `${runId}:outletA`)
      .single(),
  );
  const centralBatch = await must(
    "fetch central batch",
    admin
      .from("stock_batches")
      .select("id, remaining_qty")
      .eq("notes", `${runId}:central`)
      .single(),
  );

  // Create a pending transfer from outletA -> outletB for authorization tests
  const cashierATransferId = await must(
    "cashierA create transfer",
    cashierA.client.rpc("fn_create_transfer", {
      p_from_location_id: outletA.id,
      p_to_location_id: outletB.id,
      p_mode: "two_way",
      p_notes: `${runId}:a-to-b`,
      p_items: [{ source_batch_id: outletABatch.id, quantity: 3 }],
    }),
  );

  // 1. Internal RPC lockdown
  await mustFail(
    "anon calling _tx_restore_source",
    anonClient.rpc("_tx_restore_source", {
      p_transfer_id: cashierATransferId,
      p_label: "hack",
      p_user: cashierA.userId,
    }),
  );
  await mustFail(
    "cashier calling _tx_restore_source",
    cashierA.client.rpc("_tx_restore_source", {
      p_transfer_id: cashierATransferId,
      p_label: "hack",
      p_user: cashierA.userId,
    }),
  );
  await mustFail(
    "cashier calling fn_deduct_stock_fifo directly",
    cashierA.client.rpc("fn_deduct_stock_fifo", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_quantity: 1,
      p_movement_type: "sale_void",
    }),
  );

  // 2. Deactivated user isolation
  await must(
    "deactivate cashier profile",
    admin
      .from("profiles")
      .update({ is_active: false })
      .eq("id", deactivatedCashier.userId),
  );

  await mustFail(
    "deactivated fn_create_transfer",
    deactivatedCashier.client.rpc("fn_create_transfer", {
      p_from_location_id: outletA.id,
      p_to_location_id: outletB.id,
      p_mode: "two_way",
      p_notes: "deactivated",
      p_items: [{ source_batch_id: outletABatch.id, quantity: 1 }],
    }),
  );
  await mustFail(
    "deactivated fn_ship_transfer",
    deactivatedCashier.client.rpc("fn_ship_transfer", {
      p_transfer_id: cashierATransferId,
    }),
  );
  await mustFail(
    "deactivated fn_confirm_transfer",
    deactivatedCashier.client.rpc("fn_confirm_transfer", {
      p_transfer_id: cashierATransferId,
      p_items: null,
    }),
  );
  await mustFail(
    "deactivated fn_cancel_transfer",
    deactivatedCashier.client.rpc("fn_cancel_transfer", {
      p_transfer_id: cashierATransferId,
    }),
  );
  await mustFail(
    "deactivated fn_reject_transfer",
    deactivatedCashier.client.rpc("fn_reject_transfer", {
      p_transfer_id: cashierATransferId,
      p_reason: "hack",
    }),
  );
  await mustFail(
    "deactivated fn_update_transfer_items",
    deactivatedCashier.client.rpc("fn_update_transfer_items", {
      p_transfer_id: cashierATransferId,
      p_items: [{ source_batch_id: outletABatch.id, quantity: 1 }],
    }),
  );
  await mustFail(
    "deactivated fn_record_sale",
    deactivatedCashier.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: new Date().toISOString(),
      p_notes: "deactivated",
      p_items: [{ product_id: productA.id, quantity: 1, override_batch_id: null }],
    }),
  );
  await mustFail(
    "deactivated fn_record_disposal",
    deactivatedCashier.client.rpc("fn_record_disposal", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_quantity: 1,
      p_movement_type: "damage_out",
    }),
  );

  const { data: viewRows, error: viewErr } = await deactivatedCashier.client
    .from("v_stock_per_location")
    .select("product_id");
  assert.equal(viewErr, null);
  assert.equal(
    viewRows.length,
    0,
    "deactivated user must see 0 rows in v_stock_per_location",
  );

  // 3. Cashier direct table write & admin RPC lockdown
  await mustFail(
    "cashier direct insert stock_batches",
    cashierA.client.from("stock_batches").insert({
      product_id: productA.id,
      location_id: outletA.id,
      initial_qty: 99,
      remaining_qty: 99,
      created_by: cashierA.userId,
    }),
  );
  await mustAffectZeroOrFail(
    "cashier direct update stock_batches",
    cashierA.client
      .from("stock_batches")
      .update({ remaining_qty: 999 })
      .eq("id", outletABatch.id)
      .select("id"),
  );
  const batchAfterDirectUpdate = await must(
    "verify stock_batch unchanged",
    admin
      .from("stock_batches")
      .select("remaining_qty")
      .eq("id", outletABatch.id)
      .single(),
  );
  assert.equal(batchAfterDirectUpdate.remaining_qty, 17);
  await mustFail(
    "cashier direct insert stock_movements",
    cashierA.client.from("stock_movements").insert({
      batch_id: outletABatch.id,
      product_id: productA.id,
      location_id: outletA.id,
      movement_type: "adjustment_in",
      quantity: 10,
      created_by: cashierA.userId,
    }),
  );
  await mustAffectZeroOrFail(
    "cashier direct update transfers",
    cashierB.client
      .from("transfers")
      .update({ status: "received" })
      .eq("id", cashierATransferId)
      .select("id"),
  );
  await mustAffectZeroOrFail(
    "cashier direct update transfer_items",
    cashierB.client
      .from("transfer_items")
      .update({ quantity: 5000 })
      .eq("transfer_id", cashierATransferId)
      .select("id"),
  );
  await mustFail(
    "cashier calling fn_record_stock_entry",
    cashierA.client.rpc("fn_record_stock_entry", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_quantity: 1,
    }),
  );
  await mustFail(
    "cashier calling fn_update_production_qty",
    cashierA.client.rpc("fn_update_production_qty", {
      p_batch_id: outletABatch.id,
      p_new_qty: 50,
    }),
  );
  await mustFail(
    "cashier calling fn_void_production",
    cashierA.client.rpc("fn_void_production", {
      p_batch_id: outletABatch.id,
    }),
  );
  await mustFail(
    "cashier calling fn_initial_stock_entry_batch",
    cashierA.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: productA.id,
          quantity: 5,
          produced_at: producedAt,
          expires_at: expiresAt,
        },
      ],
    }),
  );

  // 4. Legitimate cashier flows still work + cannot reset sales.voided_at directly
  await must(
    "cashierA update pending transfer items",
    cashierA.client.rpc("fn_update_transfer_items", {
      p_transfer_id: cashierATransferId,
      p_items: [{ source_batch_id: outletABatch.id, quantity: 2 }],
    }),
  );
  await must(
    "cashierA ship transfer",
    cashierA.client.rpc("fn_ship_transfer", {
      p_transfer_id: cashierATransferId,
    }),
  );
  await must(
    "cashierB reject transfer",
    cashierB.client.rpc("fn_reject_transfer", {
      p_transfer_id: cashierATransferId,
      p_reason: "legit reject",
    }),
  );

  const saleTodayId = await must(
    "cashierA record sale",
    cashierA.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: new Date().toISOString(),
      p_notes: `${runId}:legit-sale`,
      p_items: [
        { product_id: productA.id, quantity: 2, override_batch_id: outletABatch.id },
      ],
    }),
  );
  await must(
    "cashierA void own same-day sale",
    cashierA.client.rpc("fn_void_sale", {
      p_sale_id: saleTodayId,
      p_reason: "cashier void",
    }),
  );
  await mustFail(
    "deactivated cashier fn_void_sale",
    deactivatedCashier.client.rpc("fn_void_sale", {
      p_sale_id: saleTodayId,
      p_reason: "deactivated void",
    }),
  );
  await mustAffectZeroOrFail(
    "cashier direct reset sales.voided_at",
    cashierA.client
      .from("sales")
      .update({ voided_at: null, voided_by: null })
      .eq("id", saleTodayId)
      .select("id"),
  );
  const saleAfterDirectReset = await must(
    "verify sale still voided",
    admin.from("sales").select("voided_at").eq("id", saleTodayId).single(),
  );
  assert.ok(saleAfterDirectReset.voided_at, "sale voided_at must remain set");
  await must(
    "cashierA record disposal",
    cashierA.client.rpc("fn_record_disposal", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_quantity: 1,
      p_movement_type: "damage_out",
      p_batch_id: outletABatch.id,
      p_notes: `${runId}:disposal`,
    }),
  );

  // 5. transfer_loss double-deduction fix in fn_inventory_matrix + drilldown
  const jakartaToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const jakartaTomorrow = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + 86400 * 1000));

  const matrixBeforeRows = await must(
    "matrix before transfer_loss",
    adminUser.client.rpc("fn_inventory_matrix", {
      p_date: jakartaToday,
      p_location_id: central.id,
    }),
  );
  const beforeCentralRow = matrixBeforeRows.find(
    (r) => r.product_id === productB.id && r.location_id === central.id,
  );
  const closingBefore = Number(beforeCentralRow?.closing ?? 0);

  const lossTransferId = await must(
    "admin create central->outletB transfer",
    adminUser.client.rpc("fn_create_transfer", {
      p_from_location_id: central.id,
      p_to_location_id: outletB.id,
      p_mode: "two_way",
      p_notes: `${runId}:loss-test`,
      p_items: [{ source_batch_id: centralBatch.id, quantity: 6 }],
    }),
  );
  const lossItem = await must(
    "fetch loss transfer item",
    admin
      .from("transfer_items")
      .select("id")
      .eq("transfer_id", lossTransferId)
      .single(),
  );
  await must(
    "cashierB confirm partial receive (4 of 6)",
    cashierB.client.rpc("fn_confirm_transfer", {
      p_transfer_id: lossTransferId,
      p_items: [
        {
          item_id: lossItem.id,
          received_qty: 4,
          loss_reason: "damaged in transit",
        },
      ],
    }),
  );

  const matrixAfterRows = await must(
    "matrix after transfer_loss",
    adminUser.client.rpc("fn_inventory_matrix", {
      p_date: jakartaToday,
      p_location_id: central.id,
    }),
  );
  const afterCentralRow = matrixAfterRows.find(
    (r) => r.product_id === productB.id && r.location_id === central.id,
  );
  assert.ok(afterCentralRow, "central row must exist in matrix");
  assert.equal(
    Number(afterCentralRow.closing),
    closingBefore - 6,
    "closing must deduct transfer_out (6), NOT transfer_out + transfer_loss (8)",
  );

  const matrixNextDayRows = await must(
    "matrix tomorrow opening",
    adminUser.client.rpc("fn_inventory_matrix", {
      p_date: jakartaTomorrow,
      p_location_id: central.id,
    }),
  );
  const nextDayCentralRow = matrixNextDayRows.find(
    (r) => r.product_id === productB.id && r.location_id === central.id,
  );
  assert.equal(
    Number(nextDayCentralRow?.opening ?? 0),
    closingBefore - 6,
    "next day opening must equal previous day closing (no transfer_loss double deduction)",
  );

  const lossCellRows = await must(
    "matrix cell transfer_loss drilldown",
    adminUser.client.rpc("fn_inventory_matrix_cell", {
      p_product_id: productB.id,
      p_location_id: central.id,
      p_date: jakartaToday,
      p_kind: "transfer_loss",
    }),
  );
  assert.ok(
    lossCellRows.some(
      (m) => m.reference_id === lossTransferId && Number(m.quantity) === 2,
    ),
    "fn_inventory_matrix_cell('transfer_loss') must return the 2-unit loss movement",
  );

  // 6. Cross-day fn_void_sale accuracy in fn_eod_report
  // Pick a historical pair of days (2025-01-10 and 2025-01-11 Jakarta) isolated from today's test data
  const day1Date = "2025-01-10";
  const day2Date = "2025-01-11";
  const day1SaleId = await must(
    "record day1 sale",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2025-01-10T05:00:00.000Z",
      p_notes: `${runId}:day1`,
      p_items: [
        { product_id: productA.id, quantity: 5, override_batch_id: outletABatch.id },
      ],
    }),
  );
  await must(
    "record day2 sale",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: "2025-01-11T05:00:00.000Z",
      p_notes: `${runId}:day2`,
      p_items: [
        { product_id: productA.id, quantity: 3, override_batch_id: outletABatch.id },
      ],
    }),
  );

  const eodDay2Before = await must(
    "eod day2 before void",
    adminUser.client.rpc("fn_eod_report", {
      p_location_id: outletA.id,
      p_date: day2Date,
    }),
  );
  const day2SoldBefore =
    eodDay2Before.sold.find((s) => s.product_id === productA.id)?.quantity ?? 0;

  await must(
    "admin void day1 sale cross-day",
    adminUser.client.rpc("fn_void_sale", {
      p_sale_id: day1SaleId,
      p_reason: "cross-day void",
    }),
  );

  const [eodDay1After, eodDay2After, soldCellToday] = await Promise.all([
    must(
      "eod day1 after void",
      adminUser.client.rpc("fn_eod_report", {
        p_location_id: outletA.id,
        p_date: day1Date,
      }),
    ),
    must(
      "eod day2 after void",
      adminUser.client.rpc("fn_eod_report", {
        p_location_id: outletA.id,
        p_date: day2Date,
      }),
    ),
    must(
      "matrix cell sold includes sale_void today",
      adminUser.client.rpc("fn_inventory_matrix_cell", {
        p_product_id: productA.id,
        p_location_id: outletA.id,
        p_date: jakartaToday,
        p_kind: "sold",
      }),
    ),
  ]);

  const day1SoldAfter =
    eodDay1After.sold.find((s) => s.product_id === productA.id)?.quantity ?? 0;
  const day2SoldAfter =
    eodDay2After.sold.find((s) => s.product_id === productA.id)?.quantity ?? 0;

  assert.equal(day1SoldAfter, 0, "day1 EOD must exclude voided day1 sale");
  assert.equal(
    day2SoldAfter,
    day2SoldBefore,
    "day2 EOD must remain unaffected by cross-day void of day1 sale",
  );
  assert.ok(
    soldCellToday.some(
      (m) => m.movement_type === "sale_void" && m.reference_id === day1SaleId,
    ),
    "fn_inventory_matrix_cell('sold') must include sale_void rows",
  );

  // 7. Audit hardening: matrix 'in' excludes sale_void/transfer_in, and fn_void_production blocks pending transfers
  const inCellToday = await must(
    "matrix cell 'in' drilldown excludes sale_void",
    adminUser.client.rpc("fn_inventory_matrix_cell", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_date: jakartaToday,
      p_kind: "in",
    }),
  );
  assert.ok(
    !inCellToday.some(
      (m) => m.movement_type === "sale_void" || m.movement_type === "transfer_in",
    ),
    "fn_inventory_matrix_cell('in') must not include sale_void or transfer_in",
  );

  const pendingBatchId = await must(
    "create production batch for pending transfer void guard",
    adminUser.client.rpc("fn_record_production", {
      p_product_id: productA.id,
      p_location_id: central.id,
      p_quantity: 10,
      p_notes: `${runId}:void-guard`,
    }),
  );
  const guardTransferId = await must(
    "create pending transfer locking production batch",
    adminUser.client.rpc("fn_create_transfer", {
      p_from_location_id: central.id,
      p_to_location_id: outletA.id,
      p_mode: "two_way",
      p_notes: `${runId}:guard-tr`,
      p_items: [{ source_batch_id: pendingBatchId, quantity: 4 }],
    }),
  );
  await mustFail(
    "fn_void_production rejects batch with pending transfer",
    adminUser.client.rpc("fn_void_production", {
      p_batch_id: pendingBatchId,
      p_reason: "should fail while transfer pending",
    }),
  );
  await must(
    "cancel pending transfer before voiding batch",
    adminUser.client.rpc("fn_cancel_transfer", {
      p_transfer_id: guardTransferId,
    }),
  );

  // 8. Audit Round 2 regressions
  // 8a. Cashier cannot create one_way transfer
  await mustFail(
    "cashier cannot create one_way transfer",
    cashierA.client.rpc("fn_create_transfer", {
      p_from_location_id: outletA.id,
      p_to_location_id: outletB.id,
      p_mode: "one_way",
      p_notes: `${runId}:oneway-denied`,
      p_items: [{ source_batch_id: outletABatch.id, quantity: 1 }],
    }),
  );

  // 8b. Cashier cannot read app_settings or production_forecast_baselines
  const { data: settingsRows } = await cashierA.client
    .from("app_settings")
    .select("key");
  assert.equal((settingsRows ?? []).length, 0, "cashier must not read app_settings");
  const { data: baselineRows } = await cashierA.client
    .from("production_forecast_baselines")
    .select("product_id");
  assert.equal((baselineRows ?? []).length, 0, "cashier must not read production_forecast_baselines");

  // 8c. fn_initial_stock_entry_batch rejects expires_at <= produced_at
  await mustFail(
    "fn_initial_stock_entry_batch rejects expires_at <= produced_at",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: productA.id,
          quantity: 5,
          produced_at: producedAt,
          expires_at: producedAt,
        },
      ],
    }),
  );

  // 8d. Cashier backdate on fn_record_sale, fn_record_disposal, fn_record_stock_opname is forced to today (now())
  const oldDate = "2024-02-01T05:00:00.000Z";
  const backdateSaleId = await must(
    "cashierA sale with old p_occurred_at",
    cashierA.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: oldDate,
      p_notes: `${runId}:backdate-sale`,
      p_items: [{ product_id: productA.id, quantity: 1, override_batch_id: outletABatch.id }],
    }),
  );
  const backdateSaleRow = await must(
    "fetch cashier sale occurred_at",
    admin.from("sales").select("occurred_at").eq("id", backdateSaleId).single(),
  );
  assert.ok(
    !backdateSaleRow.occurred_at.startsWith("2024-"),
    "cashier p_occurred_at backdating on sale must be forced to now()",
  );

  await must(
    "cashierA disposal with old p_occurred_at",
    cashierA.client.rpc("fn_record_disposal", {
      p_product_id: productA.id,
      p_location_id: outletA.id,
      p_quantity: 1,
      p_movement_type: "damage_out",
      p_batch_id: outletABatch.id,
      p_notes: `${runId}:backdate-disp`,
      p_occurred_at: oldDate,
    }),
  );
  const dispMov = await must(
    "fetch cashier disposal occurred_at",
    admin
      .from("stock_movements")
      .select("occurred_at")
      .eq("notes", `${runId}:backdate-disp`)
      .single(),
  );
  assert.ok(
    !dispMov.occurred_at.startsWith("2024-"),
    "cashier p_occurred_at backdating on disposal must be forced to now()",
  );

  // 8e. True FEFO + block/skip expired batches in fn_deduct_stock_fifo / fn_record_sale
  const fefoProd = await must(
    "create isolated FEFO product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-FEFO`.toUpperCase(),
        name: `${runId} FEFO Test`,
        unit: "pcs",
        is_perishable: true,
        default_shelf_life_hours: 48,
        sort_order: 50,
      })
      .select("id")
      .single(),
  );
  await must(
    "seed expired, later-exp, and sooner-exp batches",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: fefoProd.id,
          quantity: 5,
          produced_at: new Date(nowMs - 72 * 3600_000).toISOString(),
          expires_at: new Date(nowMs - 10 * 3600_000).toISOString(),
          notes: `${runId}:fefo-expired`,
        },
        {
          location_id: outletA.id,
          product_id: fefoProd.id,
          quantity: 5,
          produced_at: new Date(nowMs - 48 * 3600_000).toISOString(),
          expires_at: new Date(nowMs + 72 * 3600_000).toISOString(),
          notes: `${runId}:fefo-later`,
        },
        {
          location_id: outletA.id,
          product_id: fefoProd.id,
          quantity: 5,
          produced_at: new Date(nowMs - 12 * 3600_000).toISOString(),
          expires_at: new Date(nowMs + 12 * 3600_000).toISOString(),
          notes: `${runId}:fefo-sooner`,
        },
      ],
    }),
  );
  const fefoBatches = await must(
    "fetch fefo test batches",
    admin
      .from("stock_batches")
      .select("id, notes, remaining_qty")
      .eq("product_id", fefoProd.id),
  );
  const expiredB = fefoBatches.find((b) => b.notes.endsWith("fefo-expired"));
  const laterB = fefoBatches.find((b) => b.notes.endsWith("fefo-later"));
  const soonerB = fefoBatches.find((b) => b.notes.endsWith("fefo-sooner"));

  // Manual override on expired batch must fail
  await mustFail(
    "fn_record_sale rejects manual expired batch",
    cashierA.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: new Date().toISOString(),
      p_notes: `${runId}:sell-expired`,
      p_items: [{ product_id: fefoProd.id, quantity: 1, override_batch_id: expiredB.id }],
    }),
  );

  // Automatic FEFO sale of 3 must deduct from fefo-sooner (earliest expires_at) even though produced newer, skipping expired
  await must(
    "fn_record_sale FEFO takes soonest expires_at",
    cashierA.client.rpc("fn_record_sale", {
      p_location_id: outletA.id,
      p_occurred_at: new Date().toISOString(),
      p_notes: `${runId}:sell-fefo`,
      p_items: [{ product_id: fefoProd.id, quantity: 3, override_batch_id: null }],
    }),
  );
  const afterFefo = await must(
    "verify batch balances after FEFO sale",
    admin
      .from("stock_batches")
      .select("id, remaining_qty")
      .in("id", [expiredB.id, laterB.id, soonerB.id]),
  );
  const balMap = new Map(afterFefo.map((b) => [b.id, Number(b.remaining_qty)]));
  assert.equal(balMap.get(expiredB.id), 5, "expired batch must not be deducted");
  assert.equal(balMap.get(soonerB.id), 2, "soonest-expiring batch must be deducted first");
  assert.equal(balMap.get(laterB.id), 5, "later-expiring batch must wait until sooner is exhausted");

  // 8f. Phantom stock prevention: void sale on voided production batch keeps Matrix & EOD closing at 0
  const phantomBatchId = await must(
    "create batch for phantom-stock check",
    adminUser.client.rpc("fn_record_production", {
      p_product_id: fefoProd.id,
      p_location_id: central.id,
      p_quantity: 10,
      p_notes: `${runId}:phantom-prod`,
    }),
  );
  const phantomSaleId = await must(
    "sell 3 from batch before voiding production",
    adminUser.client.rpc("fn_record_sale", {
      p_location_id: central.id,
      p_occurred_at: new Date().toISOString(),
      p_notes: `${runId}:phantom-sale`,
      p_items: [{ product_id: fefoProd.id, quantity: 3, override_batch_id: phantomBatchId }],
    }),
  );
  await must(
    "void production batch remaining 7",
    adminUser.client.rpc("fn_void_production", {
      p_batch_id: phantomBatchId,
      p_reason: "phantom test void",
    }),
  );
  await must(
    "void the 3-unit sale after production void",
    adminUser.client.rpc("fn_void_sale", {
      p_sale_id: phantomSaleId,
      p_reason: "phantom test sale void",
    }),
  );
  const phantomMatrix = await must(
    "check matrix closing on central for fefoProd",
    adminUser.client.rpc("fn_inventory_matrix", {
      p_date: jakartaToday,
      p_location_id: central.id,
    }),
  );
  const phantomRow = phantomMatrix.find((r) => r.product_id === fefoProd.id);
  assert.equal(
    Number(phantomRow?.closing ?? 0),
    0,
    "fn_void_sale on production_void batch must leave net Matrix closing at 0 (no phantom stock)",
  );

  // 8g. Clean up isolated fefoProd at end of test
  await admin.from("stock_movements").delete().eq("product_id", fefoProd.id);
  await admin.from("sale_items").delete().eq("product_id", fefoProd.id);
  await admin.from("stock_batches").delete().eq("product_id", fefoProd.id);
  await admin.from("products").delete().eq("id", fefoProd.id);
});
