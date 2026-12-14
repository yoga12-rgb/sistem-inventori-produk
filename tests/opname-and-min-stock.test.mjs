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

test("Stock Opname RPC, RLS, and min_stock constraints against local Supabase", async (t) => {
  loadDotEnv();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anon || !service) {
    t.skip("Supabase env vars are not configured.");
    return;
  }
  if (!url.includes("127.0.0.1") && !url.includes("localhost")) {
    t.skip("Opname integration test only runs against local Supabase.");
    return;
  }

  const admin = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const runId = `opname-test-${Date.now()}`;
  const password = `Test-${Date.now()}-Pass!`;

  const [locations, existingProducts] = await Promise.all([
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
        .select("id, sku, min_stock")
        .eq("is_active", true)
        .order("sku", { ascending: true })
        .limit(3),
    ),
  ]);

  const outlets = locations.filter((l) => l.type === "outlet");
  assert.ok(outlets.length >= 2, "at least two outlets required in seed");
  assert.ok(existingProducts.length >= 3, "at least three products required");

  const outletA = outlets[0];
  const outletB = outlets[1];

  const createdUsers = [];
  const createdOpnameIds = [];
  const createdProductIds = [];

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
    for (const opnameId of createdOpnameIds) {
      await admin
        .from("stock_movements")
        .delete()
        .eq("reference_type", "stock_opname")
        .eq("reference_id", opnameId);
      await admin.from("stock_opnames").delete().eq("id", opnameId);
    }
    for (const pid of createdProductIds) {
      await admin.from("stock_movements").delete().eq("product_id", pid);
      await admin.from("stock_batches").delete().eq("product_id", pid);
      await admin.from("products").delete().eq("id", pid);
    }
    for (const userId of createdUsers) {
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
    }
  });

  const adminUser = await createSignedInUser("admin", "super_admin", null);
  const cashierA = await createSignedInUser("cashier-a", "cashier", outletA.id);
  const inactiveCashier = await createSignedInUser(
    "inactive",
    "cashier",
    outletA.id,
  );
  const anonClient = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Test products.min_stock constraint & view column
  await mustFail(
    "negative min_stock rejected by constraint",
    admin.from("products").insert({
      sku: `${runId}-NEG`,
      name: `${runId} Negative`,
      unit: "pcs",
      is_perishable: false,
      min_stock: -1,
    }),
  );

  // Create 3 isolated test products so seed stock is never mutated
  const pPlus = await must(
    "create pPlus product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-PLUS`,
        name: `${runId} Surplus Product`,
        unit: "pcs",
        is_perishable: true,
        default_shelf_life_hours: 48,
        min_stock: 15,
      })
      .select("id, min_stock")
      .single(),
  );
  createdProductIds.push(pPlus.id);
  assert.equal(pPlus.min_stock, 15);

  const pMinus = await must(
    "create pMinus product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-MINUS`,
        name: `${runId} Shortage Product`,
        unit: "pcs",
        is_perishable: false,
        min_stock: 5,
      })
      .select("id, min_stock")
      .single(),
  );
  createdProductIds.push(pMinus.id);

  const pZero = await must(
    "create pZero product",
    admin
      .from("products")
      .insert({
        sku: `${runId}-ZERO`,
        name: `${runId} Match Product`,
        unit: "pcs",
        is_perishable: false,
        min_stock: 0,
      })
      .select("id, min_stock")
      .single(),
  );
  createdProductIds.push(pZero.id);

  // Seed opening quantities at outletA: pPlus=5, pMinus=10, pZero=4
  const occurredSeed = "2026-06-10T01:00:00.000Z";
  await must(
    "seed opname test batches",
    adminUser.client.rpc("fn_initial_stock_entry_batch", {
      p_items: [
        {
          location_id: outletA.id,
          product_id: pPlus.id,
          quantity: 5,
          produced_at: occurredSeed,
          notes: `${runId}:seed-plus`,
        },
        {
          location_id: outletA.id,
          product_id: pMinus.id,
          quantity: 10,
          produced_at: occurredSeed,
          notes: `${runId}:seed-minus`,
        },
        {
          location_id: outletA.id,
          product_id: pZero.id,
          quantity: 4,
          produced_at: occurredSeed,
          notes: `${runId}:seed-zero`,
        },
      ],
    }),
  );

  // Verify v_stock_per_location surfaces min_stock
  const viewRows = await must(
    "query v_stock_per_location min_stock",
    cashierA.client
      .from("v_stock_per_location")
      .select("product_id, total_qty, min_stock")
      .eq("location_id", outletA.id)
      .in("product_id", [pPlus.id, pMinus.id, pZero.id]),
  );
  const viewByPid = new Map(viewRows.map((r) => [r.product_id, r]));
  assert.equal(viewByPid.get(pPlus.id)?.min_stock, 15);
  assert.equal(Number(viewByPid.get(pPlus.id)?.total_qty), 5);

  // 2. Authorization & input validation failures
  await mustFail(
    "anon cannot call fn_record_stock_opname",
    anonClient.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [{ product_id: pPlus.id, physical_qty: 6 }],
    }),
  );

  await must(
    "deactivate inactive cashier",
    admin
      .from("profiles")
      .update({ is_active: false })
      .eq("id", inactiveCashier.userId),
  );
  await mustFail(
    "inactive user rejected",
    inactiveCashier.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [{ product_id: pPlus.id, physical_qty: 6 }],
    }),
  );

  await mustFail(
    "cashier cannot opname foreign outletB",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletB.id,
      p_items: [{ product_id: pPlus.id, physical_qty: 6 }],
    }),
  );

  await mustFail(
    "direct insert to stock_opnames blocked by RLS",
    cashierA.client.from("stock_opnames").insert({ location_id: outletA.id }),
  );

  await mustFail(
    "duplicate product_id rejected",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [
        { product_id: pPlus.id, physical_qty: 6 },
        { product_id: pPlus.id, physical_qty: 7 },
      ],
    }),
  );

  await mustFail(
    "negative physical_qty rejected",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [{ product_id: pPlus.id, physical_qty: -1 }],
    }),
  );

  await mustFail(
    "non-integer physical_qty rejected",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [{ product_id: pPlus.id, physical_qty: 5.5 }],
    }),
  );

  await mustFail(
    "empty p_items array rejected",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_items: [],
    }),
  );

  // 3. Valid atomic stock opname by cashierA on outletA:
  // pPlus: 5 -> 8 (+3 adjustment_in)
  // pMinus: 10 -> 6 (-4 adjustment_out FIFO)
  // pZero: 4 -> 4 (0 variance, no movement)
  const occurredOpname = "2026-06-11T04:00:00.000Z";
  const opnameId = await must(
    "cashierA records stock opname on own outlet",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_notes: "Opname malam test",
      p_occurred_at: occurredOpname,
      p_items: [
        { product_id: pPlus.id, physical_qty: 8, notes: "Temuan ekstra" },
        { product_id: pMinus.id, physical_qty: 6, notes: "Selisih hitung" },
        { product_id: pZero.id, physical_qty: 4 },
      ],
    }),
  );
  assert.ok(opnameId, "opnameId should be returned");
  createdOpnameIds.push(opnameId);

  // Verify stock_opname_items stored exact system_qty, physical_qty, variance
  const opItems = await must(
    "fetch stock_opname_items as cashierA",
    cashierA.client
      .from("stock_opname_items")
      .select("product_id, system_qty, physical_qty, variance, notes")
      .eq("opname_id", opnameId),
  );
  assert.equal(opItems.length, 3);
  const byPid = new Map(opItems.map((i) => [i.product_id, i]));
  assert.deepEqual(
    {
      s: byPid.get(pPlus.id).system_qty,
      p: byPid.get(pPlus.id).physical_qty,
      v: byPid.get(pPlus.id).variance,
    },
    { s: 5, p: 8, v: 3 },
  );
  assert.deepEqual(
    {
      s: byPid.get(pMinus.id).system_qty,
      p: byPid.get(pMinus.id).physical_qty,
      v: byPid.get(pMinus.id).variance,
    },
    { s: 10, p: 6, v: -4 },
  );
  assert.deepEqual(
    {
      s: byPid.get(pZero.id).system_qty,
      p: byPid.get(pZero.id).physical_qty,
      v: byPid.get(pZero.id).variance,
    },
    { s: 4, p: 4, v: 0 },
  );

  // Verify stock_movements (only surplus & shortage emit movements)
  const opMovs = await must(
    "fetch opname stock_movements",
    admin
      .from("stock_movements")
      .select("product_id, movement_type, quantity, reference_type")
      .eq("reference_type", "stock_opname")
      .eq("reference_id", opnameId),
  );
  assert.equal(opMovs.length, 2);
  const movByPid = new Map(opMovs.map((m) => [m.product_id, m]));
  assert.equal(movByPid.get(pPlus.id)?.movement_type, "adjustment_in");
  assert.equal(Number(movByPid.get(pPlus.id)?.quantity), 3);
  assert.equal(movByPid.get(pMinus.id)?.movement_type, "adjustment_out");
  assert.equal(Number(movByPid.get(pMinus.id)?.quantity), 4);
  assert.equal(movByPid.get(pZero.id), undefined);

  // Verify resulting stock totals match physical counts
  const postViewRows = await must(
    "verify post-opname v_stock_per_location",
    cashierA.client
      .from("v_stock_per_location")
      .select("product_id, total_qty")
      .eq("location_id", outletA.id)
      .in("product_id", [pPlus.id, pMinus.id, pZero.id]),
  );
  const postByPid = new Map(postViewRows.map((r) => [r.product_id, Number(r.total_qty)]));
  assert.equal(postByPid.get(pPlus.id), 8);
  assert.equal(postByPid.get(pMinus.id), 6);
  assert.equal(postByPid.get(pZero.id), 4);

  // Decimal-formatted integer string "5.0" must be accepted by fn_record_stock_opname
  const opnameDecimalId = await must(
    "opname accepts decimal-formatted integer string",
    cashierA.client.rpc("fn_record_stock_opname", {
      p_location_id: outletA.id,
      p_notes: "Decimal integer check",
      p_items: [{ product_id: pZero.id, physical_qty: "5.0" }],
    }),
  );
  createdOpnameIds.push(opnameDecimalId);
});
