import { ClipboardCheck } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { requireUser } from "@/lib/auth";
import { getMasterData } from "@/lib/master-data";
import { OpnameBoard } from "./opname-board";

export const metadata = { title: "Stock Opname — Sistem Inventaris" };

export default async function StockOpnamePage() {
  const me = await requireUser();
  const { locations, products } = await getMasterData();

  if (locations.length === 0 || products.length === 0) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="Data master belum siap"
        description="Pastikan minimal ada satu lokasi dan satu produk aktif sebelum melakukan stock opname."
      />
    );
  }

  const defaultLocationId = me.profile?.outlet_id ?? locations[0].id;
  const role =
    me.profile?.role === "super_admin" ? "super_admin" : "cashier";

  return (
    <div className="space-y-6">
      <OpnameBoard role={role} defaultLocationId={defaultLocationId} />
    </div>
  );
}
