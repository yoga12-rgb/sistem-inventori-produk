import Link from "next/link";
import {
  ArrowLeftRight,
  ArrowRight,
  Boxes,
  Building2,
  ClipboardCheck,
  Factory,
  FileText,
  Grid3x3,
  Package,
  PackageMinus,
  Receipt,
  TriangleAlert,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { getCurrentUser } from "@/lib/auth";
import { formatDateTime, formatNumber, hoursBetween } from "@/lib/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export default async function DashboardPage() {
  const user = await getCurrentUser();
  const isAdmin = user?.profile?.role === "super_admin";

  // Stat ringkas — tetap jalan walau tabel masih kosong.
  const supabase = await createSupabaseServerClient();
  const myOutletId = user?.profile?.outlet_id ?? null;
  const scopedOutletId = !isAdmin ? myOutletId : null;
  const now = new Date();

  let expiringQ = supabase
    .from("stock_batches")
    .select(
      "id, remaining_qty, expires_at, location:locations!inner(id, code, name), product:products!inner(id, sku, name, unit, expiry_warning_hours, expiry_discount_percent)",
    )
    .gt("remaining_qty", 0)
    .eq("location.is_active", true)
    .eq("product.is_perishable", true)
    .eq("product.is_active", true)
    .not("expires_at", "is", null)
    .order("expires_at", { ascending: true });
  if (scopedOutletId) expiringQ = expiringQ.eq("location_id", scopedOutletId);

  let lowStockQ = supabase
    .from("v_stock_per_location")
    .select(
      "product_id, sku, product_name, unit, location_id, location_code, location_name, total_qty, min_stock",
    )
    .gt("min_stock", 0);
  if (scopedOutletId) lowStockQ = lowStockQ.eq("location_id", scopedOutletId);

  const [
    { count: outletCount },
    { count: productCount },
    { count: userCount },
    { count: activeBatchCount },
    { count: pendingInboxCount },
    { data: batches },
    { data: lowStockViewData },
    { data: minStockProductsData },
    { data: activeOutletsRaw },
  ] = await Promise.all([
    isAdmin
      ? supabase
          .from("locations")
          .select("*", { count: "exact", head: true })
          .eq("type", "outlet")
          .eq("is_active", true)
      : Promise.resolve({ count: 0 }),
    isAdmin
      ? supabase
          .from("products")
          .select("*", { count: "exact", head: true })
          .eq("is_active", true)
      : Promise.resolve({ count: 0 }),
    isAdmin
      ? supabase.from("profiles").select("*", { count: "exact", head: true })
      : Promise.resolve({ count: 0 }),
    scopedOutletId
      ? supabase
          .from("stock_batches")
          .select("*", { count: "exact", head: true })
          .eq("location_id", scopedOutletId)
          .gt("remaining_qty", 0)
      : supabase
          .from("stock_batches")
          .select("*", { count: "exact", head: true })
          .gt("remaining_qty", 0),
    scopedOutletId
      ? supabase
          .from("transfers")
          .select("*", { count: "exact", head: true })
          .eq("to_location_id", scopedOutletId)
          .in("status", ["pending", "in_transit"])
      : Promise.resolve({ count: 0 }),
    expiringQ.limit(500),
    lowStockQ.limit(5000),
    supabase
      .from("products")
      .select("id, sku, name, unit, min_stock")
      .eq("is_active", true)
      .gt("min_stock", 0)
      .order("name", { ascending: true }),
    !scopedOutletId
      ? supabase
          .from("locations")
          .select("id, code, name")
          .eq("type", "outlet")
          .eq("is_active", true)
          .order("code", { ascending: true })
      : supabase
          .from("locations")
          .select("id, code, name")
          .eq("id", scopedOutletId)
          .limit(1),
  ]);

  const pendingInbox = pendingInboxCount ?? 0;

  type ExpiringBatchSummary = {
    id: string;
    productName: string;
    unit: string;
    locationLabel: string;
    remainingQty: number;
    expiresAt: string;
    hoursLeft: number;
    discountPercent: number;
  };
  const expiringBatches: ExpiringBatchSummary[] = [];

  type BatchRow = {
    id: string;
    remaining_qty: number;
    expires_at: string;
    location:
      | { id: string; code: string; name: string }
      | { id: string; code: string; name: string }[]
      | null;
    product:
      | {
          id: string;
          sku: string;
          name: string;
          unit: string;
          expiry_warning_hours: number;
          expiry_discount_percent: number;
        }
      | {
          id: string;
          sku: string;
          name: string;
          unit: string;
          expiry_warning_hours: number;
          expiry_discount_percent: number;
        }[]
      | null;
  };

  for (const b of (batches ?? []) as unknown as BatchRow[]) {
    const product = Array.isArray(b.product) ? b.product[0] : b.product;
    const location = Array.isArray(b.location) ? b.location[0] : b.location;
    if (!product) continue;
    const hoursLeft = hoursBetween(now, b.expires_at);
    if (hoursLeft <= Number(product.expiry_warning_hours ?? 24)) {
      expiringBatches.push({
        id: b.id,
        productName: product.name,
        unit: product.unit,
        locationLabel: location
          ? `${location.code} - ${location.name}`
          : "-",
        remainingQty: Number(b.remaining_qty),
        expiresAt: b.expires_at,
        hoursLeft,
        discountPercent: Number(product.expiry_discount_percent ?? 0),
      });
    }
  }

  type LowStockAlert = {
    key: string;
    productName: string;
    unit: string;
    locationLabel: string;
    qty: number;
    minStock: number;
  };
  const lowStockItems: LowStockAlert[] = [];
  const stockViewRows = (lowStockViewData ?? []) as Array<{
    product_id: string;
    sku: string;
    product_name: string;
    unit: string;
    location_id: string;
    location_code: string;
    location_name: string;
    total_qty: number;
    min_stock: number;
  }>;
  const minProducts = (minStockProductsData ?? []) as Array<{
    id: string;
    sku: string;
    name: string;
    unit: string;
    min_stock: number;
  }>;

  if (scopedOutletId) {
    const qtyByPid = new Map<string, number>();
    const activeOutletRow = (activeOutletsRaw ?? [])[0] as
      | { id: string; code: string; name: string }
      | undefined;
    let outletLabel = activeOutletRow
      ? `${activeOutletRow.code} - ${activeOutletRow.name}`
      : "Outlet saya";
    for (const r of stockViewRows) {
      qtyByPid.set(r.product_id, Number(r.total_qty));
      outletLabel = `${r.location_code} - ${r.location_name}`;
    }
    for (const p of minProducts) {
      const qty = qtyByPid.get(p.id) ?? 0;
      if (qty <= Number(p.min_stock)) {
        lowStockItems.push({
          key: p.id,
          productName: p.name,
          unit: p.unit,
          locationLabel: outletLabel,
          qty,
          minStock: Number(p.min_stock),
        });
      }
    }
  } else {
    const qtyByCell = new Map<string, number>();
    const activeOutlets = (activeOutletsRaw ?? []) as Array<{
      id: string;
      code: string;
      name: string;
    }>;
    const minProductIds = new Set(minProducts.map((p) => p.id));
    const activeOutletIds = new Set(activeOutlets.map((o) => o.id));

    for (const r of stockViewRows) {
      if (!minProductIds.has(r.product_id) || !activeOutletIds.has(r.location_id)) {
        continue;
      }
      const qty = Number(r.total_qty);
      qtyByCell.set(`${r.product_id}:${r.location_id}`, qty);
      const minStock = Number(r.min_stock);
      if (qty <= minStock) {
        lowStockItems.push({
          key: `${r.product_id}-${r.location_id}`,
          productName: r.product_name,
          unit: r.unit,
          locationLabel: `${r.location_code} - ${r.location_name}`,
          qty,
          minStock,
        });
      }
    }

    for (const p of minProducts) {
      for (const outlet of activeOutlets) {
        const cellKey = `${p.id}:${outlet.id}`;
        if (qtyByCell.has(cellKey)) continue;
        lowStockItems.push({
          key: `${p.id}-${outlet.id}-empty`,
          productName: p.name,
          unit: p.unit,
          locationLabel: `${outlet.code} - ${outlet.name}`,
          qty: 0,
          minStock: Number(p.min_stock),
        });
      }
    }
  }

  lowStockItems.sort((a, b) => {
    const ratioA = a.qty / Math.max(a.minStock, 1);
    const ratioB = b.qty / Math.max(b.minStock, 1);
    if (ratioA !== ratioB) return ratioA - ratioB;
    return a.productName.localeCompare(b.productName, "id");
  });

  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs uppercase tracking-wider text-muted-foreground">
          Dashboard
        </p>
        <h1 className="text-2xl font-semibold sm:text-3xl">
          Halo, {user?.profile?.full_name ?? user?.email ?? "Pengguna"}
        </h1>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          href="/stok"
          icon={Boxes}
          label="Batch aktif"
          value={activeBatchCount ?? 0}
          cta="Lihat Stok"
        />
        {isAdmin ? (
          <>
            <StatCard
              href="/master/outlets"
              icon={Building2}
              label="Outlet aktif"
              value={outletCount ?? 0}
              cta="Kelola Outlet"
            />
            <StatCard
              href="/master/products"
              icon={Package}
              label="Produk aktif"
              value={productCount ?? 0}
              cta="Kelola Produk"
            />
            <StatCard
              href="/master/users"
              icon={Users}
              label="Akun pengguna"
              value={userCount ?? 0}
              cta="Kelola Pengguna"
            />
          </>
        ) : null}
      </div>

      {expiringBatches.length > 0 ? (
        <section className="rounded-xl border border-warning/40 bg-warning/10 p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-md bg-warning/20 text-warning-foreground dark:text-amber-300">
                <TriangleAlert className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">
                  {expiringBatches.length} batch hampir / sudah expired
                </h2>
                <p className="text-xs text-muted-foreground">
                  Prioritaskan penjualan (saran diskon) atau buang jika sudah
                  lewat batas simpan.
                </p>
              </div>
            </div>
            <Link
              href="/stok?alert=expiring"
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              Lihat semua
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {expiringBatches.slice(0, 6).map((b) => {
              const expired = b.hoursLeft <= 0;
              const label = expired
                ? "Sudah expired"
                : b.hoursLeft < 1
                  ? "< 1 jam lagi"
                  : `Sisa ${Math.ceil(b.hoursLeft)} jam`;
              return (
                <li
                  key={b.id}
                  className="flex items-center justify-between gap-3 rounded-lg border bg-card/90 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      {b.productName}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {b.locationLabel} · {formatNumber(b.remainingQty)}{" "}
                      {b.unit} · {formatDateTime(b.expiresAt)}
                    </div>
                  </div>
                  <div className="flex flex-shrink-0 flex-col items-end gap-1">
                    <Badge variant={expired ? "danger" : "warning"}>
                      {label}
                    </Badge>
                    {!expired && b.discountPercent > 0 ? (
                      <Badge variant="outline">
                        Diskon {Math.round(b.discountPercent)}%
                      </Badge>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {lowStockItems.length > 0 ? (
        <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-md bg-destructive/10 text-destructive dark:text-red-400">
                <PackageMinus className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">
                  {lowStockItems.length} stok di bawah batas minimum
                </h2>
                <p className="text-xs text-muted-foreground">
                  Segera jadwalkan produksi atau transfer ke outlet yang menipis.
                </p>
              </div>
            </div>
            <Link
              href="/stok?alert=low"
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              Lihat di Stok
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {lowStockItems.slice(0, 6).map((item) => (
              <li
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-lg border bg-background/60 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">
                    {item.productName}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {item.locationLabel}
                  </div>
                </div>
                <Badge
                  variant={item.qty === 0 ? "danger" : "warning"}
                  className="flex-shrink-0 tabular-nums"
                >
                  {formatNumber(item.qty)} / min {formatNumber(item.minStock)}{" "}
                  {item.unit}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {pendingInbox > 0 ? (
        <Link
          href="/transfer?box=incoming"
          className="group flex items-center gap-4 rounded-xl border border-warning/40 bg-warning/10 p-5 shadow-sm transition-colors hover:border-warning"
        >
          <span className="grid h-10 w-10 place-items-center rounded-md bg-warning/20 text-warning-foreground dark:text-amber-300">
            <ArrowLeftRight className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <div className="text-sm font-semibold">
              {pendingInbox} transfer menunggu konfirmasi
            </div>
            <div className="text-xs text-muted-foreground">
              Buka inbox untuk menerima atau menolak.
            </div>
          </div>
          <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
        </Link>
      ) : null}

      {isAdmin ? (
        <Link
          href="/produksi"
          className="group flex items-center gap-4 rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
        >
          <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
            <Factory className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <div className="text-sm font-semibold">Catat produksi baru</div>
            <div className="text-xs text-muted-foreground">
              Buat batch perishable di Central Pastry atau pemasukan stok
              non-perishable.
            </div>
          </div>
          <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
        </Link>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Link
            href="/penjualan"
            className="group flex items-center gap-4 rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
          >
            <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
              <Receipt className="h-5 w-5" />
            </span>
            <div className="flex-1">
              <div className="text-sm font-semibold">Catat penjualan</div>
              <div className="text-xs text-muted-foreground">
                Multi-item, FEFO + manual override.
              </div>
            </div>
            <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
          </Link>
          <Link
            href="/eod"
            className="group flex items-center gap-4 rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
          >
            <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
              <FileText className="h-5 w-5" />
            </span>
            <div className="flex-1">
              <div className="text-sm font-semibold">End of Day Report</div>
              <div className="text-xs text-muted-foreground">
                Bagikan rekap harian ke WhatsApp.
              </div>
            </div>
            <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
          </Link>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Link
          href="/opname"
          className="group flex items-center gap-4 rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
        >
          <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
            <ClipboardCheck className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <div className="text-sm font-semibold">Stock Opname</div>
            <div className="text-xs text-muted-foreground">
              Cocokkan stok fisik dengan stok sistem dan catat selisihnya.
            </div>
          </div>
          <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
        </Link>

        <Link
          href="/matrix"
          className="group flex items-center gap-4 rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
        >
          <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
            <Grid3x3 className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <div className="text-sm font-semibold">Matriks Stok</div>
            <div className="text-xs text-muted-foreground">
              Laporan harian stok awal, masuk, terjual, transfer, dan stok
              akhir.
            </div>
          </div>
          <ArrowRight className="h-4 w-4 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100" />
        </Link>
      </div>
    </div>
  );
}

function StatCard({
  href,
  icon: Icon,
  label,
  value,
  cta,
}: {
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: number;
  cta: string;
}) {
  return (
    <Link
      href={href}
      className="group rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">
            {label}
          </p>
          <p className="text-3xl font-semibold tabular-nums">{value}</p>
        </div>
        <span className="grid h-10 w-10 place-items-center rounded-md bg-primary/10 text-primary">
          <Icon className="h-5 w-5" />
        </span>
      </div>
      <div className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100">
        {cta}
        <ArrowRight className="h-4 w-4" />
      </div>
    </Link>
  );
}
