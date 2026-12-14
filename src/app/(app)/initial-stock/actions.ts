"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/auth";
import { parseJakartaDateTimeToIso } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// ---------- Schema ---------------------------------------------------------

const initialStockItemSchema = z.object({
  location_id: z.string().uuid("Pilih lokasi"),
  product_id: z.string().uuid("Pilih produk"),
  quantity: z
    .number({ message: "Harus angka" })
    .int("Harus bilangan bulat")
    .positive("Minimal 1"),
  produced_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  notes: z.string().trim().max(500).nullable(),
});

const initialStockFormSchema = z.object({
  items: z.array(initialStockItemSchema).min(1, "Minimal satu item"),
});

// ---------- State type -----------------------------------------------------

export type InitialStockState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Partial<Record<string, string>>;
  /** Jumlah item yang berhasil dicatat */
  successCount?: number;
  /** Error per item (index) */
  itemErrors?: { index: number; message: string }[];
};

// ---------- Server action --------------------------------------------------

export async function recordInitialStockAction(
  _prev: InitialStockState,
  formData: FormData,
): Promise<InitialStockState> {
  await requireSuperAdmin();

  let items: unknown = [];
  try {
    items = JSON.parse((formData.get("items") as string) || "[]");
  } catch {
    return {
      ok: false,
      message: "Data item tidak valid.",
      fieldErrors: { items: "Format tidak valid" },
    };
  }

  const parsed = initialStockFormSchema.safeParse({ items });
  if (!parsed.success) {
    const fieldErrors: InitialStockState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as string;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Periksa kembali isian.", fieldErrors };
  }

  const data = parsed.data;

  // Pre-validasi: cek semua lokasi & produk valid SEBELUM menulis apapun.
  // Ini mencegah partial failure — seluruh batch rollback di sisi klien
  // jika ada satu pun item yang tidak valid.
  const supabase = await createSupabaseServerClient();

  const { data: validLocations } = await supabase
    .from("locations")
    .select("id")
    .eq("is_active", true);

  const { data: validProducts } = await supabase
    .from("products")
    .select("id, is_perishable")
    .eq("is_active", true);

  const locationIds = new Set((validLocations ?? []).map((l) => l.id));
  const productMap = new Map(
    (validProducts ?? []).map((p) => [p.id, p.is_perishable]),
  );

  const itemErrors: { index: number; message: string }[] = [];
  const parsedDates: { produced_at: string | null; expires_at: string | null }[] =
    [];
  for (let i = 0; i < data.items.length; i++) {
    const item = data.items[i];
    const producedIso = item.produced_at
      ? parseJakartaDateTimeToIso(item.produced_at)
      : null;
    const expiresIso = item.expires_at
      ? parseJakartaDateTimeToIso(item.expires_at)
      : null;

    if (!locationIds.has(item.location_id)) {
      itemErrors.push({
        index: i,
        message: "Lokasi tidak valid atau tidak aktif",
      });
    } else if (!productMap.has(item.product_id)) {
      itemErrors.push({
        index: i,
        message: "Produk tidak valid atau tidak aktif",
      });
    } else if (productMap.get(item.product_id) && !item.produced_at) {
      itemErrors.push({
        index: i,
        message: "Tanggal produksi wajib untuk produk perishable",
      });
    } else if (item.produced_at && !producedIso) {
      itemErrors.push({
        index: i,
        message: "Tanggal produksi tidak valid",
      });
    } else if (item.expires_at && !expiresIso) {
      itemErrors.push({
        index: i,
        message: "Tanggal kedaluwarsa tidak valid",
      });
    } else if (
      productMap.get(item.product_id) &&
      producedIso &&
      expiresIso &&
      new Date(expiresIso).getTime() <= new Date(producedIso).getTime()
    ) {
      itemErrors.push({
        index: i,
        message: "Tanggal kedaluwarsa harus setelah tanggal produksi",
      });
    }
    parsedDates.push({ produced_at: producedIso, expires_at: expiresIso });
  }

  if (itemErrors.length > 0) {
    return {
      ok: false,
      message: `Validasi gagal: ${itemErrors.length} item tidak valid. Tidak ada data yang disimpan.`,
      itemErrors,
    };
  }

  // Semua item valid — tulis sekaligus.
  const itemsForRpc = data.items.map((item, i) => ({
    location_id: item.location_id,
    product_id: item.product_id,
    quantity: item.quantity,
    produced_at: parsedDates[i].produced_at,
    expires_at: parsedDates[i].expires_at,
    notes: item.notes,
  }));

  const { data: successCount, error: writeError } = await supabase.rpc(
    "fn_initial_stock_entry_batch",
    { p_items: itemsForRpc },
  );

  revalidatePath("/stok");
  revalidatePath("/initial-stock");
  revalidatePath("/matrix");
  revalidatePath("/eod");
  revalidatePath("/aktivitas");
  revalidatePath("/");

  if (writeError) {
    return {
      ok: false,
      message: `Gagal mencatat stok awal. Tidak ada data yang disimpan. ${writeError.message}`,
      successCount: 0,
    };
  }

  return {
    ok: true,
    message: `${successCount ?? data.items.length} item stok awal berhasil dicatat.`,
    successCount: successCount ?? data.items.length,
  };
}
