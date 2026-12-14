"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const opnameItemSchema = z.object({
  product_id: z.string().uuid("Produk tidak valid"),
  physical_qty: z
    .number({ message: "Stok fisik harus angka" })
    .int("Stok fisik harus bilangan bulat")
    .min(0, "Stok fisik minimal 0"),
  notes: z.string().trim().max(300).nullable().optional(),
});

const opnamePayloadSchema = z
  .object({
    location_id: z.string().uuid("Pilih lokasi"),
    notes: z.string().trim().max(500).nullable().optional(),
    items: z
      .array(opnameItemSchema)
      .min(1, "Isi stok fisik minimal satu produk"),
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.items.forEach((item, index) => {
      if (seen.has(item.product_id)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "product_id"],
          message: "Produk duplikat dalam satu opname",
        });
      }
      seen.add(item.product_id);
    });
  });

export type RecordOpnameResult = {
  ok: boolean;
  opnameId?: string;
  message: string;
};

export async function recordStockOpnameAction(input: {
  location_id: string;
  notes?: string | null;
  items: Array<{
    product_id: string;
    physical_qty: number;
    notes?: string | null;
  }>;
}): Promise<RecordOpnameResult> {
  const me = await requireUser();
  const parsed = opnamePayloadSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Isian stock opname tidak valid.",
    };
  }

  const data = parsed.data;
  if (
    me.profile?.role !== "super_admin" &&
    me.profile?.outlet_id !== data.location_id
  ) {
    return {
      ok: false,
      message: "Anda hanya bisa mencatat stock opname untuk outlet sendiri.",
    };
  }

  const supabase = await createSupabaseServerClient();
  const { data: opnameId, error } = await supabase.rpc(
    "fn_record_stock_opname",
    {
      p_location_id: data.location_id,
      p_items: data.items.map((item) => ({
        product_id: item.product_id,
        physical_qty: item.physical_qty,
        notes: item.notes?.trim() || null,
      })),
      p_notes: data.notes?.trim() || undefined,
    },
  );

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidatePath("/opname");
  revalidatePath("/stok");
  revalidatePath("/matrix");
  revalidatePath("/aktivitas");
  revalidatePath("/eod");
  revalidatePath("/");

  return {
    ok: true,
    opnameId: opnameId ?? undefined,
    message: `Stock opname untuk ${data.items.length} produk berhasil disimpan.`,
  };
}
