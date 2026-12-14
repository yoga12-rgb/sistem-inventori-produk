"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSuperAdmin } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const codeSchema = z
  .string()
  .trim()
  .min(2, "Minimal 2 karakter")
  .max(20, "Maksimal 20 karakter")
  .regex(/^[A-Za-z0-9_-]+$/, "Hanya huruf, angka, '-' dan '_'");

const outletSchema = z.object({
  id: z.string().uuid().optional(),
  code: codeSchema,
  name: z.string().trim().min(2, "Minimal 2 karakter"),
  type: z.enum(["central_kitchen", "outlet"]),
  is_active: z.boolean().default(true),
});

export type OutletFormState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Partial<Record<keyof z.infer<typeof outletSchema>, string>>;
};

export async function saveOutletAction(
  _prev: OutletFormState,
  formData: FormData,
): Promise<OutletFormState> {
  await requireSuperAdmin();

  const raw = {
    id: (formData.get("id") as string) || undefined,
    code: (formData.get("code") as string) ?? "",
    name: (formData.get("name") as string) ?? "",
    type: (formData.get("type") as string) ?? "outlet",
    is_active: formData.get("is_active") === "on",
  };

  const parsed = outletSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: OutletFormState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof z.infer<typeof outletSchema>;
      fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Periksa kembali isian.", fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const data = { ...parsed.data, code: parsed.data.code.toUpperCase() };

  if (data.id) {
    const { data: currentLoc, error: curErr } = await supabase
      .from("locations")
      .select("type, is_active")
      .eq("id", data.id)
      .maybeSingle();
    if (curErr || !currentLoc) {
      return { ok: false, message: curErr?.message ?? "Outlet tidak ditemukan." };
    }

    if (currentLoc.is_active && !data.is_active) {
      const depErr = await checkLocationDeactivateBlockers(supabase, data.id);
      if (depErr) return { ok: false, message: depErr };
    }

    if (currentLoc.type === "outlet" && data.type === "central_kitchen") {
      const { count: cashierCount, error: cashErr } = await supabase
        .from("profiles")
        .select("*", { count: "exact", head: true })
        .eq("outlet_id", data.id)
        .eq("role", "cashier")
        .eq("is_active", true);
      if (cashErr) return { ok: false, message: cashErr.message };
      if ((cashierCount ?? 0) > 0) {
        return {
          ok: false,
          message:
            "Tidak dapat mengubah outlet menjadi Central Pastry karena masih ada kasir aktif yang ditugaskan di lokasi ini.",
        };
      }
    }

    const { error } = await supabase
      .from("locations")
      .update({
        code: data.code,
        name: data.name,
        type: data.type,
        is_active: data.is_active,
      })
      .eq("id", data.id);

    if (error) {
      return errorToState(error.message);
    }
  } else {
    const { error } = await supabase.from("locations").insert({
      code: data.code,
      name: data.name,
      type: data.type,
      is_active: data.is_active,
    });

    if (error) {
      return errorToState(error.message);
    }
  }

  revalidatePath("/master/outlets");
  revalidatePath("/");
  revalidatePath("/", "layout");
  return { ok: true, message: data.id ? "Outlet diperbarui." : "Outlet dibuat." };
}

export async function toggleOutletActiveAction(
  _prev: OutletFormState,
  formData: FormData,
): Promise<OutletFormState> {
  await requireSuperAdmin();
  const id = formData.get("id") as string | null;
  const next = formData.get("next") === "true";
  if (!id || !z.string().uuid().safeParse(id).success) {
    return { ok: false, message: "ID outlet tidak valid." };
  }

  const supabase = await createSupabaseServerClient();
  if (!next) {
    const depErr = await checkLocationDeactivateBlockers(supabase, id);
    if (depErr) return { ok: false, message: depErr };
  }
  const { error } = await supabase
    .from("locations")
    .update({ is_active: next })
    .eq("id", id);

  if (error) return errorToState(error.message);
  revalidatePath("/master/outlets");
  revalidatePath("/", "layout");
  return { ok: true };
}

async function checkLocationDeactivateBlockers(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  locationId: string,
): Promise<string | null> {
  const [batchRes, transferRes, userRes] = await Promise.all([
    supabase
      .from("stock_batches")
      .select("*", { count: "exact", head: true })
      .eq("location_id", locationId)
      .gt("remaining_qty", 0),
    supabase
      .from("transfers")
      .select("*", { count: "exact", head: true })
      .or(`from_location_id.eq.${locationId},to_location_id.eq.${locationId}`)
      .in("status", ["pending", "in_transit"]),
    supabase
      .from("profiles")
      .select("*", { count: "exact", head: true })
      .eq("outlet_id", locationId)
      .eq("is_active", true),
  ]);

  if (batchRes.error) return batchRes.error.message;
  if (transferRes.error) return transferRes.error.message;
  if (userRes.error) return userRes.error.message;

  if ((batchRes.count ?? 0) > 0) {
    return "Lokasi masih memiliki stok aktif. Habiskan, buang, atau transfer stok sebelum menonaktifkan.";
  }
  if ((transferRes.count ?? 0) > 0) {
    return "Lokasi masih memiliki transfer pending/in-transit yang perlu diselesaikan terlebih dahulu.";
  }
  if ((userRes.count ?? 0) > 0) {
    return "Masih ada pengguna aktif yang ditugaskan di lokasi ini. Pindahkan atau nonaktifkan pengguna terlebih dahulu.";
  }
  return null;
}

function errorToState(message: string): OutletFormState {
  // Pesan unik dari Postgres untuk constraint code.
  if (
    message.includes("locations_code_key") ||
    message.includes("idx_locations_code_ci")
  ) {
    return {
      ok: false,
      message: "Kode outlet sudah dipakai.",
      fieldErrors: { code: "Kode sudah dipakai" },
    };
  }
  return { ok: false, message };
}
