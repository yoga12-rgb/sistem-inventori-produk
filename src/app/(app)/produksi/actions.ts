"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/auth";
import { isValidJakartaDate, parseJakartaDateTimeToIso } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { KitchenOrderConfig } from "@/lib/production-kitchen-order";
import type {
  ProductionFormState,
  StockEntryFormState,
  EditProductionState,
  VoidProductionState,
} from "./state";

// ---------- Production batch (multi-item) ------------------------------

const productionItemSchema = z.object({
  product_id: z.string().uuid("Pilih produk"),
  quantity: z
    .number({ message: "Harus angka" })
    .int("Harus bilangan bulat")
    .positive("Minimal 1"),
  /** ISO datetime string atau null. Untuk non-perishable, dianggap null. */
  expires_at: z
    .string()
    .nullable()
    .refine((value) => value === null || isValidDateInput(value), {
      message: "Tanggal kedaluwarsa tidak valid",
    }),
});

const productionBatchSchema = z.object({
  location_id: z.string().uuid("Pilih lokasi"),
  produced_at: z
    .string()
    .min(1, "Wajib diisi")
    .refine(isValidDateInput, "Tanggal produksi tidak valid"),
  items: z.array(productionItemSchema).min(1, "Minimal satu item"),
}).superRefine((data, ctx) => {
  const producedIso = parseJakartaDateTimeToIso(data.produced_at);
  const producedMs = producedIso ? Date.parse(producedIso) : Number.NaN;
  const seen = new Set<string>();
  for (const [index, item] of data.items.entries()) {
    if (seen.has(item.product_id)) {
      ctx.addIssue({
        code: "custom",
        path: ["items", index, "product_id"],
        message: "Produk yang sama tidak boleh dipakai di dua baris.",
      });
      return;
    }
    seen.add(item.product_id);
    if (item.expires_at && Number.isFinite(producedMs)) {
      const expIso = parseJakartaDateTimeToIso(item.expires_at);
      if (expIso && Date.parse(expIso) <= producedMs) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "expires_at"],
          message: "Waktu kedaluwarsa harus setelah waktu produksi.",
        });
        return;
      }
    }
  }
});

function isValidDateInput(value: string): boolean {
  return parseJakartaDateTimeToIso(value) !== null;
}

function toIso(value: string): string {
  const iso = parseJakartaDateTimeToIso(value);
  if (!iso) {
    throw new Error("Format tanggal tidak valid.");
  }
  return iso;
}

export async function recordProductionBatchAction(
  _prev: ProductionFormState,
  formData: FormData,
): Promise<ProductionFormState> {
  await requireSuperAdmin();

  let items: unknown = [];
  try {
    items = JSON.parse((formData.get("items") as string) || "[]");
  } catch {
    return {
      ok: false,
      message: "Item produksi tidak valid.",
      fieldErrors: { items: "Format tidak valid" },
    };
  }

  const raw = {
    location_id: (formData.get("location_id") as string) ?? "",
    produced_at: (formData.get("produced_at") as string) ?? "",
    items,
  };

  const parsed = productionBatchSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: ProductionFormState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof z.input<typeof productionBatchSchema>;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Periksa kembali isian.", fieldErrors };
  }
  const data = parsed.data;

  // Konversi item.expires_at ke ISO + sanitize untuk RPC.
  const itemsForRpc = data.items.map((it) => ({
    product_id: it.product_id,
    quantity: it.quantity,
    expires_at: it.expires_at ? toIso(it.expires_at) : null,
  }));

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("fn_record_production_batch", {
    p_location_id: data.location_id,
    p_produced_at: toIso(data.produced_at),
    p_items: itemsForRpc,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/produksi");
  revalidatePath("/stok");
  return {
    ok: true,
    message: `${data.items.length} batch produksi tercatat.`,
  };
}

// ---------- Stock entry (non-perishable, single-item tetap) ------------

const stockEntrySchema = z.object({
  product_id: z.string().uuid("Pilih produk"),
  location_id: z.string().uuid("Pilih lokasi"),
  quantity: z
    .number({ message: "Harus angka" })
    .int("Harus bilangan bulat")
    .positive("Minimal 1"),
  entered_at: z
    .string()
    .min(1, "Wajib diisi")
    .refine(isValidDateInput, "Tanggal masuk tidak valid"),
  notes: z.string().trim().max(500).nullable(),
});

function num(value: FormDataEntryValue | null): number | null {
  if (value == null) return null;
  const t = String(value).trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export async function recordStockEntryAction(
  _prev: StockEntryFormState,
  formData: FormData,
): Promise<StockEntryFormState> {
  await requireSuperAdmin();

  const raw = {
    product_id: (formData.get("product_id") as string) ?? "",
    location_id: (formData.get("location_id") as string) ?? "",
    quantity: num(formData.get("quantity")) ?? Number.NaN,
    entered_at: (formData.get("entered_at") as string) ?? "",
    notes: ((formData.get("notes") as string) ?? "").trim() || null,
  };

  const parsed = stockEntrySchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: StockEntryFormState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof z.input<typeof stockEntrySchema>;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Periksa kembali isian.", fieldErrors };
  }
  const data = parsed.data;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("fn_record_stock_entry", {
    p_product_id: data.product_id,
    p_location_id: data.location_id,
    p_quantity: data.quantity,
    p_entered_at: toIso(data.entered_at),
    p_notes: data.notes ?? undefined,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/produksi");
  revalidatePath("/stok");
  return { ok: true, message: "Stok masuk tercatat." };
}

// ---------- Edit production qty ----------------------------------------

const editProductionSchema = z.object({
  batch_id: z.string().uuid(),
  new_qty: z
    .number({ message: "Harus angka" })
    .int("Harus bilangan bulat")
    .positive("Minimal 1"),
  reason: z.string().max(500).nullable(),
});

export async function editProductionQtyAction(
  _prev: EditProductionState,
  formData: FormData,
): Promise<EditProductionState> {
  await requireSuperAdmin();

  const raw = {
    batch_id: (formData.get("batch_id") as string) ?? "",
    new_qty: num(formData.get("new_qty")) ?? Number.NaN,
    reason: ((formData.get("reason") as string) ?? "").trim() || null,
  };

  const parsed = editProductionSchema.safeParse(raw);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message ?? "Periksa kembali isian.";
    return { ok: false, message: msg };
  }
  const data = parsed.data;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("fn_update_production_qty", {
    p_batch_id: data.batch_id,
    p_new_qty: data.new_qty,
    p_reason: data.reason ?? undefined,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/produksi");
  revalidatePath("/stok");
  return { ok: true, message: "Qty produksi berhasil diubah." };
}

// ---------- Void / hapus production ------------------------------------

export async function voidProductionAction(
  _prev: VoidProductionState,
  formData: FormData,
): Promise<VoidProductionState> {
  await requireSuperAdmin();

  const batch_id = (formData.get("batch_id") as string) ?? "";
  const reason = ((formData.get("reason") as string) ?? "").trim() || null;

  if (!z.string().uuid().safeParse(batch_id).success) {
    return { ok: false, message: "Batch ID tidak valid." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("fn_void_production", {
    p_batch_id: batch_id,
    p_reason: reason ?? undefined,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/produksi");
  revalidatePath("/stok");
  return { ok: true, message: "Produksi berhasil dihapus." };
}

// ---------- Master Hari Libur Nasional (untuk Rencana Produksi) --------

const holidaySchema = z.object({
  holiday_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal harus YYYY-MM-DD")
    .refine((v) => isValidJakartaDate(v), "Tanggal tidak valid"),
  name: z
    .string()
    .trim()
    .min(2, "Nama hari libur minimal 2 karakter")
    .max(120, "Nama hari libur maksimal 120 karakter"),
});

export type HolidayActionResult = {
  ok: boolean;
  message: string;
};

export async function saveNationalHolidayAction(input: {
  holiday_date: string;
  name: string;
}): Promise<HolidayActionResult> {
  await requireSuperAdmin();

  const parsed = holidaySchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Data hari libur tidak valid.",
    };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("national_holidays").upsert(
    {
      holiday_date: parsed.data.holiday_date,
      name: parsed.data.name,
    },
    { onConflict: "holiday_date" },
  );

  if (error) return { ok: false, message: error.message };
  revalidatePath("/produksi");
  return {
    ok: true,
    message: `Hari libur ${parsed.data.holiday_date} disimpan.`,
  };
}

export async function deleteNationalHolidayAction(
  holidayDate: string,
): Promise<HolidayActionResult> {
  await requireSuperAdmin();

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(holidayDate) ||
    !isValidJakartaDate(holidayDate)
  ) {
    return { ok: false, message: "Tanggal hari libur tidak valid." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase
    .from("national_holidays")
    .delete()
    .eq("holiday_date", holidayDate);

  if (error) return { ok: false, message: error.message };
  revalidatePath("/produksi");
  return { ok: true, message: `Hari libur ${holidayDate} dihapus.` };
}

// ---------- Konfigurasi Resep & Loyang Dapur ---------------------------

const kitchenConfigSchema = z.object({
  soBottomGrams: z.number().finite().min(0).max(10000),
  soTopGrams: z.number().finite().min(0).max(10000),
  spBottomGrams: z.number().finite().min(0).max(10000),
  spTopGrams: z.number().finite().min(0).max(10000),
  aoGrams: z.number().finite().min(0).max(10000),
  apGrams: z.number().finite().min(0).max(10000),
  boxesPerLoyang: z.number().int().min(1).max(100),
  boluBoxesPerLoyang: z.number().int().min(1).max(100),
  boluLoyangPerRecipe: z.number().int().min(1).max(20),
  durianBoxesPerRecipe: z.number().int().min(1).max(50),
  morningSharePct: z.number().int().min(10).max(90),
  noteText: z.string().trim().max(300),
});

export async function saveKitchenOrderConfigAction(
  input: KitchenOrderConfig,
): Promise<{ ok: boolean; message: string }> {
  const me = await requireSuperAdmin();

  const parsed = kitchenConfigSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Pengaturan resep tidak valid.",
    };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("app_settings").upsert(
    {
      key: "production_kitchen_order",
      value: parsed.data,
      updated_by: me.id,
    },
    { onConflict: "key" },
  );

  if (error) return { ok: false, message: error.message };
  revalidatePath("/produksi");
  return { ok: true, message: "Pengaturan resep & loyang berhasil disimpan." };
}
