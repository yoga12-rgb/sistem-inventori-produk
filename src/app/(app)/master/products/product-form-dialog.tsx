"use client";

import { useState, useTransition } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { useMasterData } from "@/components/master-data-provider";
import { saveProductAction, type ProductFormState } from "./actions";

type Product = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category_id: string | null;
  category?: { id: string; name: string } | null;
  is_perishable: boolean;
  default_shelf_life_hours: number | null;
  expiry_warning_hours: number;
  expiry_discount_percent: number;
  min_stock: number;
  sort_order: number;
  is_active: boolean;
};

const initialState: ProductFormState = { ok: false };

export function ProductFormDialog({
  product,
  variant,
  size,
  children,
}: {
  product?: Product;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  children: React.ReactNode;
}) {
  // Kategori dari master data provider (hanya yang is_active=true).
  const { categories } = useMasterData();
  const [open, setOpen] = useState(false);
  const [perishable, setPerishable] = useState<boolean>(
    product?.is_perishable ?? true,
  );
  const [state, setState] = useState<ProductFormState>(initialState);
  const [pending, startTransition] = useTransition();

  const handleOpen = () => {
    setState(initialState);
    setPerishable(product?.is_perishable ?? true);
    setOpen(true);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      try {
        const nextState = await saveProductAction(state, fd);
        setState(nextState);
        if (nextState.ok) {
          form.reset();
          setOpen(false);
        }
      } catch {
        setState({ ok: false, message: "Koneksi bermasalah saat menyimpan." });
      }
    });
  };

  return (
    <>
      <Button variant={variant} size={size} onClick={handleOpen}>
        {children}
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={product ? "Ubah Produk" : "Tambah Produk"}
        description="Tiap varian = produk independen dengan SKU sendiri."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {product ? <input type="hidden" name="id" value={product.id} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              label="SKU"
              htmlFor="sku"
              required
              error={state.fieldErrors?.sku}
              hint="Contoh: SAPI-ORI"
            >
              <Input
                id="sku"
                name="sku"
                defaultValue={product?.sku}
                autoComplete="off"
                required
                maxLength={40}
              />
            </FormField>

            <FormField
              label="Satuan"
              htmlFor="unit"
              required
              error={state.fieldErrors?.unit}
              hint="pcs, box, kg, …"
            >
              <Input
                id="unit"
                name="unit"
                defaultValue={product?.unit ?? "box"}
                required
                maxLength={16}
              />
            </FormField>
          </div>

          <FormField
            label="Nama produk"
            htmlFor="name"
            required
            error={state.fieldErrors?.name}
          >
            <Input
              id="name"
              name="name"
              defaultValue={product?.name}
              required
              maxLength={120}
            />
          </FormField>

          <FormField
            label="Kategori"
            htmlFor="category_id"
            error={state.fieldErrors?.category_id}
            hint="Opsional. Kelola di Master Data → Kategori."
          >
            <Select
              id="category_id"
              name="category_id"
              defaultValue={product?.category_id ?? ""}
            >
              <option value="">— Tanpa kategori —</option>
              {product?.category &&
              !categories.some((c) => c.id === product.category?.id) ? (
                <option value={product.category.id}>
                  {product.category.name} (Nonaktif)
                </option>
              ) : null}
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField
            label="Stok minimum"
            htmlFor="min_stock"
            error={state.fieldErrors?.min_stock}
            hint="0 = nonaktif. Peringatan muncul jika stok <= batas ini."
          >
            <Input
              id="min_stock"
              name="min_stock"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              defaultValue={product?.min_stock ?? 0}
            />
          </FormField>

          <FormField
            label="Urutan tampil"
            htmlFor="sort_order"
            error={state.fieldErrors?.sort_order}
            hint="Angka lebih kecil tampil lebih atas (mengikuti urutan Google Sheets)."
          >
            <Input
              id="sort_order"
              name="sort_order"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              defaultValue={product?.sort_order ?? 999}
            />
          </FormField>

          <div className="rounded-lg border bg-background/50 p-4 space-y-4">
            <Switch
              name="is_perishable"
              checked={perishable}
              onChange={(e) => setPerishable(e.currentTarget.checked)}
              label="Perishable (punya masa ketahanan)"
            />

            <div
              className={`grid gap-4 sm:grid-cols-3 transition-opacity ${
                perishable ? "" : "pointer-events-none opacity-50"
              }`}
            >
              <FormField
                label="Shelf life (jam)"
                htmlFor="default_shelf_life_hours"
                error={state.fieldErrors?.default_shelf_life_hours}
                hint="Default per varian"
              >
                <Input
                  id="default_shelf_life_hours"
                  name="default_shelf_life_hours"
                  type="number"
                  min={1}
                  inputMode="numeric"
                  defaultValue={product?.default_shelf_life_hours ?? ""}
                  disabled={!perishable}
                />
              </FormField>
              <FormField
                label="Warning (jam)"
                htmlFor="expiry_warning_hours"
                error={state.fieldErrors?.expiry_warning_hours}
                hint="Notif sebelum expired"
              >
                <Input
                  id="expiry_warning_hours"
                  name="expiry_warning_hours"
                  type="number"
                  min={0}
                  inputMode="numeric"
                  defaultValue={product?.expiry_warning_hours ?? 24}
                  disabled={!perishable}
                />
              </FormField>
              <FormField
                label="Saran diskon %"
                htmlFor="expiry_discount_percent"
                error={state.fieldErrors?.expiry_discount_percent}
              >
                <Input
                  id="expiry_discount_percent"
                  name="expiry_discount_percent"
                  type="number"
                  step="0.5"
                  min={0}
                  max={100}
                  inputMode="decimal"
                  defaultValue={product?.expiry_discount_percent ?? 0}
                  disabled={!perishable}
                />
              </FormField>
            </div>
          </div>

          <Switch
            name="is_active"
            defaultChecked={product ? product.is_active : true}
            label="Aktif"
          />

          {state.message && !state.ok ? (
            <p className="text-sm text-destructive">{state.message}</p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Menyimpan…" : "Simpan"}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
