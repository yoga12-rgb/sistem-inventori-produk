"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  ArrowRight,
  Layers,
  Minus,
  Plus,
  Receipt,
  Search,
  ShoppingCart,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CategoryBadge } from "@/components/ui/category-badge";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useMasterData } from "@/components/master-data-provider";
import { publicEnv } from "@/lib/env";
import type {
  MasterCategory,
  MasterLocation,
  MasterProduct,
} from "@/lib/master-data";
import { formatDate, formatNumber, hoursBetween } from "@/lib/format";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { createSaleAction } from "./actions";
import {
  BatchPickerDialog,
  type BatchOption,
  type SplitDraft,
} from "./batch-picker-dialog";
import {
  SaleHistoryPanel,
  type SaleHistoryRow,
} from "./sale-history-panel";

/**
 * Tipe-tipe ini di-alias dari master data agar kode lama yang import
 * `PosProduct` / `PosOutlet` / `PosCategory` tidak perlu diubah.
 */
export type PosProduct = MasterProduct;
export type PosOutlet = MasterLocation;
export type PosCategory = MasterCategory;

type Batch = {
  id: string;
  product_id: string;
  produced_at: string;
  expires_at: string | null;
  remaining_qty: number;
};

type FilterTab = "all" | "perishable" | "non_perishable" | "expiring";

type CartItem = {
  uid: string;
  product_id: string;
  /**
   * Distribusi qty ke batch. 1 elemen dengan batch_id=null = mode FEFO,
   * sistem yang pecah otomatis. >0 elemen dengan batch_id terisi = mode
   * manual: kasir set qty per batch (boleh > 1 batch).
   */
  splits: Split[];
};

type Split = {
  batch_id: string | null;
  quantity: number;
};

type ProductMeta = {
  product: PosProduct;
  totalStock: number;
  expiredStock: number;
  batches: Batch[];
  nearestExpiringBatch: Batch | null;
  hasExpiredBatch: boolean;
};

const TAB_LABEL: Record<FilterTab, string> = {
  all: "Semua",
  perishable: "Perishable",
  non_perishable: "Non-perishable",
  expiring: "Hampir expired",
};

const FILTER_KEY = "pos-board:filters";

type PersistedFilters = {
  outletId?: string;
  tab?: FilterTab;
  showOutOfStock?: boolean;
  categoryFilter?: string;
};

function readPersistedFilters(): PersistedFilters {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(FILTER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedFilters(filters: PersistedFilters): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FILTER_KEY, JSON.stringify(filters));
  } catch {
    /* ignore */
  }
}

export function PosBoard({
  allowedOutletIds,
  defaultOutletId,
  history,
  currentUserId,
  isAdmin,
  myOutletId,
}: {
  allowedOutletIds: string[];
  defaultOutletId: string;
  history: SaleHistoryRow[];
  currentUserId: string | null;
  isAdmin: boolean;
  myOutletId: string | null;
}) {
  // Master data dari provider (di-fetch sekali di layout, tidak hit DB
  // setiap navigasi). `outlets` di sini = subset locations type='outlet'
  // yang memang allowed untuk user ini.
  const master = useMasterData();
  const allowedSet = useMemo(
    () => new Set(allowedOutletIds),
    [allowedOutletIds],
  );
  const outlets = useMemo(
    () => master.locations.filter((l) => allowedSet.has(l.id)),
    [master.locations, allowedSet],
  );
  const products = master.products;
  const categories = master.categories;

  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const toast = useToast();

  // Track jika sudah mounted client-side. Saat first paint (SSR), default
  // values tampil. Setelah mount, kita switch ke saved values via setState.
  // Pendekatan ini mencegah hydration mismatch sambil tetap restore filter.
  const [outletId, setOutletIdState] = useState<string>(defaultOutletId);
  const [batchesByProduct, setBatchesByProduct] = useState<
    Record<string, Batch[]>
  >({});
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [tab, setTabState] = useState<FilterTab>("all");
  const [showOutOfStock, setShowOutOfStockState] = useState(false);
  const [categoryFilter, setCategoryFilterState] = useState<string>("all");

  // Restore saved filter values dari localStorage sekali saat mount.
  useEffect(() => {
    const saved = readPersistedFilters();
    if (
      saved.outletId &&
      outlets.some((o) => o.id === saved.outletId)
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOutletIdState(saved.outletId);
    }
    const validTabs: FilterTab[] = [
      "all",
      "perishable",
      "non_perishable",
      "expiring",
    ];
    if (saved.tab && validTabs.includes(saved.tab)) {
      setTabState(saved.tab);
    }
    if (typeof saved.showOutOfStock === "boolean") {
      setShowOutOfStockState(saved.showOutOfStock);
    }
    if (typeof saved.categoryFilter === "string") {
      if (
        saved.categoryFilter === "all" ||
        saved.categoryFilter === "none" ||
        categories.some((c) => c.id === saved.categoryFilter)
      ) {
        setCategoryFilterState(saved.categoryFilter);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Setter wrappers — write ke localStorage SEGERA setiap user mengubah
  // filter (bukan via useEffect deps). Tidak ada race condition.
  const setOutletId = useCallback((value: string) => {
    setOutletIdState(value);
    const current = readPersistedFilters();
    writePersistedFilters({ ...current, outletId: value });
  }, []);
  const setTab = useCallback((value: FilterTab) => {
    setTabState(value);
    const current = readPersistedFilters();
    writePersistedFilters({ ...current, tab: value });
  }, []);
  const setShowOutOfStock = useCallback((value: boolean) => {
    setShowOutOfStockState(value);
    const current = readPersistedFilters();
    writePersistedFilters({ ...current, showOutOfStock: value });
  }, []);
  const setCategoryFilter = useCallback((value: string) => {
    setCategoryFilterState(value);
    const current = readPersistedFilters();
    writePersistedFilters({ ...current, categoryFilter: value });
  }, []);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cartSheetOpen, setCartSheetOpen] = useState(false);

  // Counter eksternal — di-bump tiap event yang mengubah daftar sales,
  // supaya tab Riwayat tahu harus refetch (tanpa menunggu realtime).
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  type PageTab = "kasir" | "riwayat";
  const [pageTab, setPageTab] = useState<PageTab>("kasir");
  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem("penjualan-tab");
    if (saved === "kasir" || saved === "riwayat") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPageTab(saved);
    }
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem("penjualan-tab", pageTab);
  }, [pageTab]);

  const [pickerProductId, setPickerProductId] = useState<string | null>(null);
  const [pickerCartUid, setPickerCartUid] = useState<string | null>(null);

  const idPrefix = useId();
  const counterRef = useRef(0);
  const newCartUid = useCallback(
    () => `${idPrefix}-${counterRef.current++}`,
    [idPrefix],
  );

  const searchInputRef = useRef<HTMLInputElement>(null);
  const batchRequestIdRef = useRef(0);
  const submitInFlightRef = useRef(false);

  const refetchBatches = useCallback(async () => {
    if (!outletId) return;
    const reqId = ++batchRequestIdRef.current;
    const { data, error } = await supabase
      .from("stock_batches")
      .select("id, product_id, produced_at, expires_at, remaining_qty")
      .eq("location_id", outletId)
      .gt("remaining_qty", 0)
      .order("expires_at", { ascending: true, nullsFirst: false })
      .order("produced_at", { ascending: true });
    if (reqId !== batchRequestIdRef.current) return;
    if (error) {
      setBatchError(error.message);
      setBatchesByProduct({});
      return;
    }
    const grouped: Record<string, Batch[]> = {};
    for (const b of (data ?? []) as Batch[]) {
      (grouped[b.product_id] ??= []).push(b);
    }
    setBatchesByProduct(grouped);
  }, [supabase, outletId]);

  // Fetch batch saat outlet berubah.
  useEffect(() => {
    if (!outletId) return;
    let active = true;
    /* eslint-disable react-hooks/set-state-in-effect */
    setBatchesByProduct({});
    setBatchLoading(true);
    setBatchError(null);
    void refetchBatches().finally(() => {
      if (!active) return;
      setBatchLoading(false);
    });
    /* eslint-enable react-hooks/set-state-in-effect */
    return () => {
      active = false;
    };
  }, [refetchBatches, outletId]);

  // Realtime: re-fetch saat ada perubahan stok di outlet ini (debounced).
  useEffect(() => {
    if (!outletId) return;
    if (!publicEnv.supabaseRealtimeEnabled) return;
    let timer: number | null = null;
    const scheduleRefetch = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void refetchBatches(), 350);
    };
    const channel = supabase
      .channel(`pos-stock-${outletId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "stock_batches",
          filter: `location_id=eq.${outletId}`,
        },
        scheduleRefetch,
      )
      .subscribe();
    return () => {
      if (timer != null) window.clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [supabase, outletId, refetchBatches]);

  // Restore/reset draft keranjang per outlet dari sessionStorage.
  const draftOutletRef = useRef<string | null>(null);
  useEffect(() => {
    if (!outletId) return;
    draftOutletRef.current = null;
    const timer = window.setTimeout(() => {
      try {
        const raw = window.sessionStorage.getItem(`pos-cart-draft:${outletId}`);
        if (raw) {
          const parsed = JSON.parse(raw) as {
            cart?: CartItem[];
            notes?: string;
          };
          const validPids = new Set(products.map((p) => p.id));
          const sanitizedCart = Array.isArray(parsed?.cart)
            ? parsed.cart
                .filter((c) => validPids.has(c.product_id))
                .map((c) => ({
                  ...c,
                  uid: newCartUid(),
                }))
            : [];
          setCart(sanitizedCart);
          setNotes(typeof parsed?.notes === "string" ? parsed.notes : "");
        } else {
          setCart([]);
          setNotes("");
        }
      } catch {
        setCart([]);
        setNotes("");
      }
      draftOutletRef.current = outletId;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [outletId, products, newCartUid]);

  useEffect(() => {
    if (!outletId || draftOutletRef.current !== outletId) return;
    try {
      const key = `pos-cart-draft:${outletId}`;
      if (cart.length === 0 && !notes.trim()) {
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, JSON.stringify({ cart, notes }));
      }
    } catch {
      /* ignore */
    }
  }, [outletId, cart, notes]);

  const productMeta = useMemo<Map<string, ProductMeta>>(() => {
    const map = new Map<string, ProductMeta>();
    const now = new Date();
    for (const p of products) {
      const rawBatches = batchesByProduct[p.id] ?? [];
      const batches: Batch[] = [];
      let totalStock = 0;
      let expiredStock = 0;
      let hasExpiredBatch = false;

      for (const b of rawBatches) {
        const qty = Number(b.remaining_qty);
        const isExpired =
          p.is_perishable &&
          Boolean(b.expires_at) &&
          hoursBetween(now, b.expires_at as string) <= 0;
        if (isExpired) {
          hasExpiredBatch = true;
          expiredStock += qty;
        } else {
          batches.push(b);
          totalStock += qty;
        }
      }

      const nearestExpiringBatch = p.is_perishable
        ? batches
            .filter(
              (b): b is Batch & { expires_at: string } =>
                Boolean(b.expires_at) &&
                hoursBetween(now, b.expires_at as string) <=
                  p.expiry_warning_hours,
            )
            .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at))[0] ??
          null
        : null;
      map.set(p.id, {
        product: p,
        totalStock,
        expiredStock,
        batches,
        nearestExpiringBatch,
        hasExpiredBatch,
      });
    }
    return map;
  }, [products, batchesByProduct]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      const meta = productMeta.get(p.id)!;
      if (!showOutOfStock && meta.totalStock <= 0) return false;
      if (tab === "perishable" && !p.is_perishable) return false;
      if (tab === "non_perishable" && p.is_perishable) return false;
      if (tab === "expiring" && !meta.nearestExpiringBatch) return false;
      if (categoryFilter !== "all") {
        if (categoryFilter === "none") {
          if (p.category_id != null) return false;
        } else if (p.category_id !== categoryFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${p.sku} ${p.name} ${p.category?.name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, productMeta, search, tab, showOutOfStock, categoryFilter]);

  // Hitung jumlah produk per kategori (yang punya stok) untuk badge angka di chip.
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0, none: 0 };
    for (const p of products) {
      const meta = productMeta.get(p.id);
      if (!meta) continue;
      if (!showOutOfStock && meta.totalStock <= 0) continue;
      counts.all = (counts.all ?? 0) + 1;
      const key = p.category_id ?? "none";
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [products, productMeta, showOutOfStock]);

  const expiringCount = useMemo(
    () =>
      products.reduce(
        (n, p) => n + (productMeta.get(p.id)?.nearestExpiringBatch ? 1 : 0),
        0,
      ),
    [products, productMeta],
  );

  const expiredProductCount = useMemo(
    () =>
      products.reduce((count, product) => {
        if (!product.is_perishable) return count;
        const hasExpiredBatch = (batchesByProduct[product.id] ?? []).some(
          (batch) =>
            batch.expires_at &&
            hoursBetween(new Date(), batch.expires_at) <= 0,
        );
        return count + (hasExpiredBatch ? 1 : 0);
      }, 0),
    [batchesByProduct, products],
  );

  const cartByProduct = useMemo(() => {
    const map = new Map<string, CartItem>();
    for (const ci of cart) map.set(ci.product_id, ci);
    return map;
  }, [cart]);

  const cartTotalQty = cart.reduce(
    (sum, c) => sum + c.splits.reduce((a, s) => a + s.quantity, 0),
    0,
  );

  const cartErrors = useMemo(() => {
    const errs: string[] = [];
    for (const ci of cart) {
      const meta = productMeta.get(ci.product_id);
      if (!meta) {
        errs.push("Ada produk nonaktif di keranjang — hapus terlebih dahulu");
        continue;
      }
      const totalQty = ci.splits.reduce((s, x) => s + x.quantity, 0);
      if (totalQty <= 0) {
        errs.push(`${meta.product.name}: qty kosong`);
        continue;
      }
      const isManual =
        ci.splits.length > 0 && ci.splits.every((s) => s.batch_id !== null);
      if (isManual) {
        for (const s of ci.splits) {
          const b = meta.batches.find((x) => x.id === s.batch_id);
          if (!b) {
            errs.push(
              `${meta.product.name}: batch tidak tersedia atau sudah expired`,
            );
          } else if (s.quantity > Number(b.remaining_qty)) {
            errs.push(
              `${meta.product.name}: batch ${b.id.slice(0, 6)} hanya ${formatNumber(b.remaining_qty)} ${meta.product.unit}`,
            );
          }
        }
      } else if (totalQty > meta.totalStock) {
        errs.push(
          `${meta.product.name}: stok hanya ${formatNumber(meta.totalStock)} ${meta.product.unit}`,
        );
      }
    }
    return errs;
  }, [cart, productMeta]);

  const canSubmit = cart.length > 0 && cartErrors.length === 0 && !submitting;

  const addToCart = useCallback(
    (product: PosProduct) => {
      const meta = productMeta.get(product.id);
      if (!meta || meta.totalStock <= 0) return;
      setCart((prev) => {
        const existing = prev.find((c) => c.product_id === product.id);
        if (existing) {
          const isManual =
            existing.splits.length > 0 &&
            existing.splits.every((s) => s.batch_id !== null);
          // Mode manual: jangan auto +1 (kasir kontrol penuh via picker).
          if (isManual) return prev;
          // Mode FEFO: tambah qty +1 sampai mentok stok.
          const currentQty = existing.splits.reduce(
            (s, x) => s + x.quantity,
            0,
          );
          const next = Math.min(currentQty + 1, meta.totalStock);
          return prev.map((c) =>
            c.product_id === product.id
              ? { ...c, splits: [{ batch_id: null, quantity: next }] }
              : c,
          );
        }
        return [
          ...prev,
          {
            uid: newCartUid(),
            product_id: product.id,
            splits: [{ batch_id: null, quantity: 1 }],
          },
        ];
      });
    },
    [productMeta, newCartUid],
  );

  const setFifoQty = useCallback((uid: string, qty: number) => {
    setCart((prev) =>
      prev.map((c) =>
        c.uid === uid
          ? {
              ...c,
              splits: [
                {
                  batch_id: null,
                  quantity: Math.max(1, Math.floor(qty || 1)),
                },
              ],
            }
          : c,
      ),
    );
  }, []);

  const incrementFifoQty = useCallback(
    (uid: string, delta: number) =>
      setCart((prev) =>
        prev.map((c) => {
          if (c.uid !== uid) return c;
          const current = c.splits.reduce((s, x) => s + x.quantity, 0);
          const next = Math.max(1, current + delta);
          return {
            ...c,
            splits: [{ batch_id: null, quantity: next }],
          };
        }),
      ),
    [],
  );

  const setSplits = useCallback((uid: string, splits: SplitDraft[]) => {
    setCart((prev) =>
      prev.map((c) =>
        c.uid === uid
          ? {
              ...c,
              splits: splits.map((s) => ({
                batch_id: s.batch_id,
                quantity: s.quantity,
              })),
            }
          : c,
      ),
    );
  }, []);

  const removeItem = useCallback(
    (uid: string) => setCart((prev) => prev.filter((c) => c.uid !== uid)),
    [],
  );

  const clearCart = useCallback(() => {
    setCart([]);
    setNotes("");
    if (outletId && typeof window !== "undefined") {
      try {
        window.sessionStorage.removeItem(`pos-cart-draft:${outletId}`);
      } catch {
        /* ignore */
      }
    }
  }, [outletId]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.set("location_id", outletId);
      fd.set("occurred_at", new Date().toISOString());
      fd.set("notes", notes);
      fd.set(
        "items",
        JSON.stringify(
          // Setiap split = 1 sale_item (boleh banyak per produk).
          cart.flatMap((c) =>
            c.splits
              .filter((s) => s.quantity > 0)
              .map((s) => ({
                product_id: c.product_id,
                quantity: s.quantity,
                override_batch_id: s.batch_id,
              })),
          ),
        ),
      );
      const result = await createSaleAction({ ok: false }, fd);
      if (result.ok) {
        toast.success("Transaksi tercatat", "Stok sudah dipotong otomatis.");
        clearCart();
        setCartSheetOpen(false);
        // Refetch manual karena realtime di-disable di dev lokal.
        // Di production, realtime channel juga akan memicu refetch (idempotent).
        void refetchBatches();
        setHistoryRefreshKey((k) => k + 1);
      } else {
        toast.error(
          "Gagal mencatat",
          result.message ?? "Periksa kembali isian.",
        );
      }
    } catch {
      toast.error(
        "Gagal mencatat",
        "Koneksi bermasalah saat menyimpan transaksi.",
      );
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  }, [canSubmit, outletId, notes, cart, toast, clearCart, refetchBatches]);

  // Keyboard shortcuts: "/" focus search, Ctrl/Cmd+Enter submit (hanya saat tab Kasir).
  useEffect(() => {
    if (pageTab !== "kasir") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const inField =
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable);
      if (!inField && e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSubmit) {
        e.preventDefault();
        void handleSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSubmit, handleSubmit, pageTab]);

  const pickerProduct = pickerProductId
    ? productMeta.get(pickerProductId)
    : null;
  const pickerCartItem = pickerCartUid
    ? cart.find((c) => c.uid === pickerCartUid) ?? null
    : null;


  return (
    <Tabs
      value={pageTab}
      onValueChange={(v) => setPageTab(v as PageTab)}
      className="flex h-[calc(100dvh-10.5rem)] min-h-[18rem] flex-col gap-3 lg:h-[calc(100dvh-8rem)]"
    >
      <div className="sticky top-0 z-30 flex-shrink-0 bg-background pb-1">
        <TabsList className="h-10">
          <TabsTrigger value="kasir">
            <Sparkles className="h-4 w-4" />
            Kasir
          </TabsTrigger>
          <TabsTrigger value="riwayat">
            <Receipt className="h-4 w-4" />
            Riwayat
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="kasir" className="mt-0 min-h-0 flex-1">
        <div className="grid h-full min-h-0 gap-3 md:grid-cols-[minmax(0,1fr)_280px] lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-h-0 flex-col gap-3">
            <div className="flex flex-shrink-0 flex-wrap items-end gap-3">
          <div className="min-w-52 flex-1">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Cari produk
              </span>
              <div className="relative">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  ref={searchInputRef}
                  type="search"
                  placeholder="Cari nama atau SKU…"
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                  className="pl-9"
                />
              </div>
            </label>
          </div>

          {outlets.length > 1 ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Outlet
              </span>
              <Select
                value={outletId}
                onChange={(e) => setOutletId(e.currentTarget.value)}
                className="min-w-52"
              >
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} — {o.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
            </div>

            <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
          {(Object.keys(TAB_LABEL) as FilterTab[]).map((t) => {
            const active = tab === t;
            const badge =
              t === "expiring" && expiringCount > 0 ? expiringCount : null;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={cn(
                  "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                )}
              >
                {TAB_LABEL[t]}
                {badge != null ? (
                  <span className="rounded-full bg-warning/20 px-1.5 text-[10px] font-semibold text-warning-foreground">
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}

          <div className="ml-auto">
            <Switch
              checked={showOutOfStock}
              onChange={(e) => setShowOutOfStock(e.currentTarget.checked)}
              label="Stok habis"
              className="text-xs text-muted-foreground"
            />
          </div>
            </div>

            {/* Baris chip kategori (1 baris horizontal swipeable di tablet) */}
            {categories.length > 0 || (categoryCounts.none ?? 0) > 0 ? (
              <div className="no-scrollbar flex flex-shrink-0 flex-nowrap items-center gap-2 overflow-x-auto pb-1">
            <CategoryChip
              active={categoryFilter === "all"}
              onClick={() => setCategoryFilter("all")}
              label="Semua kategori"
              count={categoryCounts.all}
            />
            {categories.map((c) => (
              <CategoryChip
                key={c.id}
                active={categoryFilter === c.id}
                onClick={() => setCategoryFilter(c.id)}
                label={c.name}
                icon={c.icon}
                color={c.color}
                count={categoryCounts[c.id] ?? 0}
              />
            ))}
            {(categoryCounts.none ?? 0) > 0 ? (
              <CategoryChip
                active={categoryFilter === "none"}
                onClick={() => setCategoryFilter("none")}
                label="Tanpa kategori"
                count={categoryCounts.none}
              />
            ) : null}
              </div>
            ) : null}

            {expiredProductCount > 0 ? (
              <div className="flex flex-shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <div>
                    <p className="font-medium">
                      {expiredProductCount} produk aktif di outlet ini sudah
                      melewati masa expired.
                    </p>
                    <p className="mt-0.5 text-xs text-destructive/80">
                      Produk expired tidak dapat dijual dan perlu dicatat sebagai
                      expired di halaman Stok.
                    </p>
                  </div>
                </div>
                <Link
                  href="/stok?alert=expiring"
                  className="inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-md border border-destructive/40 bg-background/80 px-3 py-1.5 text-xs font-semibold text-destructive transition-colors hover:bg-background"
                >
                  Buang di Stok
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            ) : null}

            {batchError ? (
              <p className="flex-shrink-0 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {batchError}
              </p>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {batchLoading && Object.keys(batchesByProduct).length === 0 ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {Array.from({ length: 10 }).map((_, i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-lg border bg-muted/30"
                />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-12 text-center text-sm text-muted-foreground">
              Tidak ada produk yang cocok dengan filter ini.
            </div>
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {filteredProducts.map((p) => {
                const meta = productMeta.get(p.id)!;
                const cartItem = cartByProduct.get(p.id);
                return (
                  <li key={p.id}>
                    <ProductCard
                      product={p}
                      meta={meta}
                      inCartQty={
                        cartItem
                          ? cartItem.splits.reduce((s, x) => s + x.quantity, 0)
                          : 0
                      }
                      onTap={() => addToCart(p)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
            </div>
          </div>

          <aside className="hidden min-h-0 md:block">
            <div className="sticky top-0 h-full min-h-0">
              <CartPanel
                outlets={outlets}
                outletId={outletId}
                onOutletChange={setOutletId}
                cart={cart}
                productMeta={productMeta}
                errors={cartErrors}
                notes={notes}
                onNotesChange={setNotes}
                onSetFifoQty={setFifoQty}
                onIncrementFifo={incrementFifoQty}
                onRemove={removeItem}
                onClear={clearCart}
                onPickBatch={(uid, productId) => {
                  setPickerCartUid(uid);
                  setPickerProductId(productId);
                }}
                onSubmit={handleSubmit}
                canSubmit={canSubmit}
                submitting={submitting}
              />
            </div>
          </aside>
        </div>
      </TabsContent>

      <TabsContent
        value="riwayat"
        className="mt-0 min-h-0 flex-1 overflow-hidden"
      >
        <SaleHistoryPanel
          initialSales={history}
          active={pageTab === "riwayat"}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          myOutletId={myOutletId}
          onVoided={() => void refetchBatches()}
          refreshKey={historyRefreshKey}
        />
      </TabsContent>

      {/* Floating cart bottom (mobile / narrow portrait) — hanya saat tab Kasir aktif. */}
      {pageTab === "kasir" ? (
        <div className="fixed inset-x-0 bottom-16 z-30 px-4 md:hidden">
          {cart.length > 0 ? (
            <button
              type="button"
              onClick={() => setCartSheetOpen(true)}
              className="flex w-full items-center justify-between rounded-full border border-primary/40 bg-primary px-4 py-3 text-sm font-medium text-primary-foreground shadow-lg"
            >
              <span className="inline-flex items-center gap-2">
                <ShoppingCart className="h-4 w-4" />
                {cart.length} item · {formatNumber(cartTotalQty)} qty
              </span>
              <span className="text-xs opacity-80">Buka</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <Sheet
        open={cartSheetOpen}
        onOpenChange={setCartSheetOpen}
        side="bottom"
        title="Keranjang"
        description={`${cart.length} produk · ${formatNumber(cartTotalQty)} qty`}
      >
        <div className="p-4">
          <CartPanel
            outlets={outlets}
            outletId={outletId}
            onOutletChange={setOutletId}
            cart={cart}
            productMeta={productMeta}
            errors={cartErrors}
            notes={notes}
            onNotesChange={setNotes}
            onSetFifoQty={setFifoQty}
            onIncrementFifo={incrementFifoQty}
            onRemove={removeItem}
            onClear={clearCart}
            onPickBatch={(uid, productId) => {
              setPickerCartUid(uid);
              setPickerProductId(productId);
            }}
            onSubmit={handleSubmit}
            canSubmit={canSubmit}
            submitting={submitting}
            embedded
          />
        </div>
      </Sheet>

      {pickerProduct && pickerCartItem ? (
        <BatchPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setPickerProductId(null);
              setPickerCartUid(null);
            }
          }}
          productName={pickerProduct.product.name}
          unit={pickerProduct.product.unit}
          isPerishable={pickerProduct.product.is_perishable}
          expiryWarningHours={pickerProduct.product.expiry_warning_hours}
          batches={pickerProduct.batches as BatchOption[]}
          current={pickerCartItem.splits as SplitDraft[]}
          onSave={(splits) => {
            const uid = pickerCartUid;
            if (!uid) return;
            setSplits(uid, splits);
          }}
        />
      ) : null}
    </Tabs>
  );
}


// =========================================================================
// CategoryChip
// =========================================================================
function CategoryChip({
  active,
  onClick,
  label,
  icon,
  color,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon?: string | null;
  color?: string | null;
  count: number;
}) {
  // Saat aktif, tampilkan tint + dot warna kategori dengan teks kontras tinggi.
  const activeStyle =
    active && color
      ? {
          borderColor: `color-mix(in srgb, ${color} 55%, var(--border))`,
          backgroundColor: `color-mix(in srgb, ${color} 18%, var(--card))`,
        }
      : undefined;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-9 flex-shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
        active
          ? color
            ? "text-foreground"
            : "border-primary/40 bg-primary/10 text-primary"
          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
      )}
      style={activeStyle}
    >
      {color ? (
        <span
          aria-hidden
          className="h-2 w-2 flex-shrink-0 rounded-full ring-1 ring-black/20 dark:ring-white/30"
          style={{ backgroundColor: color }}
        />
      ) : null}
      {icon ? <span>{icon}</span> : null}
      <span>{label}</span>
      <span
        className={cn(
          "rounded-full px-1.5 text-[10px] tabular-nums",
          active ? "bg-foreground/10" : "bg-muted",
        )}
      >
        {count}
      </span>
    </button>
  );
}
function ProductCard({
  product,
  meta,
  inCartQty,
  onTap,
}: {
  product: PosProduct;
  meta: ProductMeta;
  inCartQty: number;
  onTap: () => void;
}) {
  const oos = meta.totalStock <= 0;
  const expiringSoon = meta.nearestExpiringBatch != null;
  const hoursToExp =
    expiringSoon && meta.nearestExpiringBatch?.expires_at
      ? hoursBetween(new Date(), meta.nearestExpiringBatch.expires_at)
      : null;
  const expired = meta.hasExpiredBatch && meta.totalStock <= 0;

  return (
    <button
      type="button"
      onClick={onTap}
      disabled={oos}
      className={cn(
        "relative flex h-full min-h-24 w-full flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-left transition-[transform,colors,border-color]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        oos
          ? "cursor-not-allowed opacity-50"
          : "hover:border-primary/40 hover:bg-accent/30 active:scale-[0.98] active:bg-accent/40",
        inCartQty > 0 && "border-primary/50",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="line-clamp-2 text-sm font-semibold leading-tight">
            {product.name}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-muted-foreground">
              {product.sku}
            </span>
            {product.category ? (
              <CategoryBadge
                name={product.category.name}
                color={product.category.color}
                icon={product.category.icon}
                size="xs"
              />
            ) : null}
          </div>
        </div>
        {inCartQty > 0 ? (
            <span className="grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground tabular-nums">
            {inCartQty}
          </span>
        ) : null}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-1.5 text-[11px]">
        {oos ? (
          <Badge variant="muted">Stok habis</Badge>
        ) : (
          <Badge variant="outline" className="tabular-nums">
            {formatNumber(meta.totalStock)} {product.unit}
          </Badge>
        )}
        {product.is_perishable ? (
          <Badge variant="warning">Perishable</Badge>
        ) : null}
        {meta.hasExpiredBatch ? (
          <Badge variant="danger" className="gap-1">
            <AlertTriangle className="h-3 w-3" />
            {expired
              ? `Expired (${formatNumber(meta.expiredStock)} ${product.unit})`
              : `Ada batch expired (${formatNumber(meta.expiredStock)})`}
          </Badge>
        ) : null}
        {expiringSoon && hoursToExp != null && hoursToExp > 0 ? (
          <Badge variant="warning" className="gap-1">
            <AlertTriangle className="h-3 w-3" />
            {hoursToExp < 24
              ? `${Math.round(hoursToExp)}j lagi`
              : `${Math.round(hoursToExp / 24)}h lagi`}
            {product.expiry_discount_percent > 0
              ? ` · −${Math.round(product.expiry_discount_percent)}%`
              : ""}
          </Badge>
        ) : null}
      </div>
    </button>
  );
}

// =========================================================================
// CartPanel
// =========================================================================
function CartPanel({
  outlets,
  outletId,
  onOutletChange,
  cart,
  productMeta,
  errors,
  notes,
  onNotesChange,
  onSetFifoQty,
  onIncrementFifo,
  onRemove,
  onClear,
  onPickBatch,
  onSubmit,
  canSubmit,
  submitting,
  embedded,
}: {
  outlets: PosOutlet[];
  outletId: string;
  onOutletChange: (id: string) => void;
  cart: CartItem[];
  productMeta: Map<string, ProductMeta>;
  errors: string[];
  notes: string;
  onNotesChange: (v: string) => void;
  onSetFifoQty: (uid: string, qty: number) => void;
  onIncrementFifo: (uid: string, delta: number) => void;
  onRemove: (uid: string) => void;
  onClear: () => void;
  onPickBatch: (uid: string, productId: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  submitting: boolean;
  embedded?: boolean;
}) {
  const [draftQty, setDraftQty] = useState<Record<string, string>>({});
  const totalQty = cart.reduce(
    (s, c) => s + c.splits.reduce((a, x) => a + x.quantity, 0),
    0,
  );
  const outlet = outlets.find((o) => o.id === outletId);

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-3",
        embedded ? "h-full" : "h-full rounded-xl border bg-card p-3",
      )}
    >
      <header className="flex flex-shrink-0 items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
          <ShoppingCart className="h-4 w-4" />
          Keranjang
          <span className="text-xs font-normal text-muted-foreground">
            ({cart.length} produk · {formatNumber(totalQty)} qty)
          </span>
        </h2>
        {cart.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            aria-label="Bersihkan keranjang"
          >
            <Trash2 className="h-4 w-4" />
            Kosongkan
          </Button>
        ) : null}
      </header>

      {outlets.length > 1 ? (
        <label className="flex flex-shrink-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            Outlet penjualan
          </span>
          <Select
            value={outletId}
            onChange={(e) => onOutletChange(e.currentTarget.value)}
          >
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.code} — {o.name}
              </option>
            ))}
          </Select>
        </label>
      ) : outlet ? (
        <div className="flex-shrink-0 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Outlet:{" "}
          <span className="font-medium text-foreground">{outlet.name}</span>
        </div>
      ) : null}

      <div
        className={cn(
          "min-h-0 flex-1 space-y-2 overflow-y-auto pr-1",
          !embedded && "min-h-[120px]",
        )}
      >
        {cart.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-10 text-center text-sm text-muted-foreground">
            Tap produk di kiri untuk menambah ke keranjang.
          </div>
        ) : (
          cart.map((ci) => {
            const meta = productMeta.get(ci.product_id);
            if (!meta) {
              return (
                <div
                  key={ci.uid}
                  className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
                >
                  <div>
                    <div className="font-medium">Produk tidak aktif</div>
                    <div>Hapus item ini agar transaksi bisa dilanjutkan.</div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Hapus dari keranjang"
                    onClick={() => onRemove(ci.uid)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              );
            }
            const totalLineQty = ci.splits.reduce((s, x) => s + x.quantity, 0);
            const isManual =
              ci.splits.length > 0 &&
              ci.splits.every((s) => s.batch_id !== null);
            return (
              <div
                key={ci.uid}
                className="rounded-lg border bg-background/40 p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium leading-tight">
                      {meta.product.name}
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground">
                      {meta.product.sku}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Hapus dari keranjang"
                    onClick={() => onRemove(ci.uid)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>

                {isManual ? (
                  <div className="mt-2 space-y-1.5 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                    {ci.splits.map((s) => {
                      const b = meta.batches.find((x) => x.id === s.batch_id);
                      const over = b
                        ? s.quantity > Number(b.remaining_qty)
                        : true;
                      return (
                        <div
                          key={s.batch_id ?? "fifo"}
                          className={cn(
                            "flex items-center justify-between gap-2",
                            over && "text-destructive",
                          )}
                        >
                          <span>
                            Batch tgl{" "}
                            {b ? formatDate(b.produced_at) : "—"}
                            {b && meta.product.is_perishable && b.expires_at
                              ? ` · exp ${formatDate(b.expires_at)}`
                              : ""}
                          </span>
                          <span className="font-medium tabular-nums">
                            {formatNumber(s.quantity)} {meta.product.unit}
                          </span>
                        </div>
                      );
                    })}
                    <div className="mt-1 flex items-center justify-between border-t pt-1.5 text-foreground">
                      <span className="font-medium">Total</span>
                      <span className="font-medium tabular-nums">
                        {formatNumber(totalLineQty)} {meta.product.unit}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="inline-flex items-center rounded-md border">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftQty((prev) => {
                            if (!(ci.uid in prev)) return prev;
                            const next = { ...prev };
                            delete next[ci.uid];
                            return next;
                          });
                          onIncrementFifo(ci.uid, -1);
                        }}
                        disabled={totalLineQty <= 1}
                        className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                        aria-label="Kurangi"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        step="1"
                        inputMode="numeric"
                        value={
                          ci.uid in draftQty
                            ? draftQty[ci.uid]
                            : String(totalLineQty)
                        }
                        onChange={(e) => {
                          const raw = e.currentTarget.value;
                          setDraftQty((prev) => ({ ...prev, [ci.uid]: raw }));
                          const parsed = Math.floor(Number(raw));
                          if (raw.trim() !== "" && Number.isFinite(parsed) && parsed >= 1) {
                            onSetFifoQty(ci.uid, parsed);
                          }
                        }}
                        onBlur={(e) => {
                          const raw = e.currentTarget.value;
                          setDraftQty((prev) => {
                            const next = { ...prev };
                            delete next[ci.uid];
                            return next;
                          });
                          const parsed = Math.floor(Number(raw));
                          if (!Number.isFinite(parsed) || parsed < 1) {
                            onSetFifoQty(ci.uid, 1);
                          } else {
                            onSetFifoQty(ci.uid, parsed);
                          }
                        }}
                        className="h-11 w-12 border-x bg-transparent text-center text-base tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setDraftQty((prev) => {
                            if (!(ci.uid in prev)) return prev;
                            const next = { ...prev };
                            delete next[ci.uid];
                            return next;
                          });
                          onIncrementFifo(ci.uid, +1);
                        }}
                        disabled={totalLineQty >= meta.totalStock}
                        className="grid h-11 w-11 place-items-center active:bg-accent disabled:opacity-40"
                        aria-label="Tambah"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {meta.product.unit} · maks{" "}
                      {formatNumber(meta.totalStock)}
                    </span>
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onPickBatch(ci.uid, ci.product_id)}
                    className={cn(
                      "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                      isManual
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    {isManual
                      ? `${ci.splits.length} batch dipilih`
                      : "FEFO otomatis"}
                  </button>
                  {meta.nearestExpiringBatch ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning/20 px-2 py-0.5 text-[11px] font-medium text-warning-foreground">
                      <AlertTriangle className="h-3 w-3 text-warning" />
                      Exp {formatDate(meta.nearestExpiringBatch.expires_at!)}
                      {meta.product.expiry_discount_percent > 0
                        ? ` · −${Math.round(meta.product.expiry_discount_percent)}%`
                        : ""}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {errors.length > 0 ? (
        <ul className="flex-shrink-0 space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
          {errors.map((e, i) => (
            <li key={i}>• {e}</li>
          ))}
        </ul>
      ) : null}

      <label className="flex flex-shrink-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          Catatan transaksi (opsional)
        </span>
        <Textarea
          value={notes}
          onChange={(e) => onNotesChange(e.currentTarget.value)}
          rows={2}
          maxLength={500}
          placeholder="mis. tamu VIP, event…"
        />
      </label>

      <Button
        type="button"
        size="lg"
        onClick={onSubmit}
        disabled={!canSubmit}
        className="w-full flex-shrink-0"
      >
        {submitting
          ? "Menyimpan…"
          : cart.length === 0
            ? "Catat penjualan"
            : `Catat penjualan (${formatNumber(totalQty)} qty)`}
      </Button>
      <p className="flex-shrink-0 text-center text-[11px] text-muted-foreground">
        Tip: tekan{" "}
        <kbd className="rounded border bg-muted px-1 py-0.5">/</kbd> untuk
        cari ·{" "}
        <kbd className="rounded border bg-muted px-1 py-0.5">Ctrl</kbd>+
        <kbd className="rounded border bg-muted px-1 py-0.5">Enter</kbd>{" "}
        untuk submit
      </p>
    </div>
  );
}
