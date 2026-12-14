"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  ArrowLeftRight,
  Boxes,
  Building2,
  ChevronDown,
  ClipboardCheck,
  Database,
  Factory,
  FileText,
  FolderTree,
  Grid3x3,
  Info,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import {
  PageActionSlotOutlet,
  PageActionSlotProvider,
} from "@/components/page-action-slot";
import { TopbarPageInfo } from "@/components/topbar-page-info";
import { ThemeToggle } from "@/components/theme-toggle";
import { OfflineBanner } from "@/components/offline-banner";
import { TransferNotifier } from "@/components/transfer-notifier";
import { useTransferInbox } from "@/components/transfer-inbox";
import { useMasterData } from "@/components/master-data-provider";
import { cn } from "@/lib/utils";

type Role = "super_admin" | "cashier" | null;

type NavItem = {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles?: Role[];
  bottomBar?: boolean;
};

type NavGroup = {
  id: string;
  label: string;
  collapsible?: boolean;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    id: "operasional",
    label: "Operasional",
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard, bottomBar: true },
      { href: "/penjualan", label: "Penjualan", icon: Receipt, bottomBar: true },
      { href: "/stok", label: "Stok", icon: Boxes, bottomBar: true },
      { href: "/opname", label: "Stock Opname", icon: ClipboardCheck },
      {
        href: "/transfer",
        label: "Transfer",
        icon: ArrowLeftRight,
        bottomBar: true,
      },
      {
        href: "/produksi",
        label: "Produksi",
        icon: Factory,
        roles: ["super_admin"],
      },
    ],
  },
  {
    id: "laporan",
    label: "Laporan & Pantauan",
    items: [
      { href: "/matrix", label: "Matriks Stok", icon: Grid3x3 },
      { href: "/eod", label: "Laporan WA", icon: FileText },
      {
        href: "/aktivitas",
        label: "Aktivitas",
        icon: Activity,
        roles: ["super_admin"],
      },
    ],
  },
  {
    id: "master",
    label: "Master Data",
    collapsible: true,
    items: [
      {
        href: "/master/products",
        label: "Produk",
        icon: Package,
        roles: ["super_admin"],
      },
      {
        href: "/master/categories",
        label: "Kategori",
        icon: FolderTree,
        roles: ["super_admin"],
      },
      {
        href: "/master/outlets",
        label: "Outlet",
        icon: Building2,
        roles: ["super_admin"],
      },
      {
        href: "/initial-stock",
        label: "Stok Awal",
        icon: Database,
        roles: ["super_admin"],
      },
      {
        href: "/master/users",
        label: "Pengguna",
        icon: Users,
        roles: ["super_admin"],
      },
    ],
  },
];

const FOOTER_NAV: NavItem[] = [
  { href: "/tentang", label: "Tentang", icon: Info },
];

function matchesActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function visibleItem(item: NavItem, role: Role): boolean {
  return !item.roles || (role !== null && item.roles.includes(role));
}

function visibleGroups(role: Role): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((i) => visibleItem(i, role)),
  })).filter((group) => group.items.length > 0);
}

function visibleFooterNav(role: Role): NavItem[] {
  return FOOTER_NAV.filter((i) => visibleItem(i, role));
}

export function AppShell({
  user,
  children,
  initialSidebarCollapsed = false,
}: {
  user: {
    id: string;
    email: string | null;
    fullName: string;
    role: Role;
    outletId: string | null;
  };
  children: React.ReactNode;
  initialSidebarCollapsed?: boolean;
}) {
  const pathname = usePathname();
  const master = useMasterData();
  const inbox = useTransferInbox();
  const activeOutlet = user.outletId
    ? (master.locationById.get(user.outletId) ?? null)
    : null;
  const [menuOpen, setMenuOpen] = useState(false);

  // Toggle sidebar (desktop). State: expanded (default) ↔ collapsed (rail).
  // Saat collapsed, hover ikon menampilkan tooltip kecil — bukan expand penuh.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    initialSidebarCollapsed,
  );

  const persistSidebarCollapsed = useCallback((collapsed: boolean) => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.sidebarCollapsed = collapsed
        ? "true"
        : "false";
      document.cookie = `sidebar:collapsed=${collapsed ? "1" : "0"}; Path=/; Max-Age=31536000; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem("sidebar:collapsed", collapsed ? "1" : "0");
      } catch {
        /* ignore */
      }
    }
  }, []);

  const initialCollapsedRef = useRef(initialSidebarCollapsed);

  useLayoutEffect(() => {
    let frame: number | null = null;
    try {
      const stored = window.localStorage.getItem("sidebar:collapsed") === "1";
      if (stored !== initialCollapsedRef.current) {
        frame = window.requestAnimationFrame(() =>
          setSidebarCollapsed(stored),
        );
      }
      persistSidebarCollapsed(stored);
    } catch {
      persistSidebarCollapsed(initialCollapsedRef.current);
    }
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [persistSidebarCollapsed]);

  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  useEffect(() => {
    sidebarCollapsedRef.current = sidebarCollapsed;
  }, [sidebarCollapsed]);

  const toggleSidebar = useCallback(() => {
    const next = !sidebarCollapsedRef.current;
    sidebarCollapsedRef.current = next;
    setSidebarCollapsed(next);
    persistSidebarCollapsed(next);
  }, [persistSidebarCollapsed]);

  // Saat collapsed, sidebar tetap rail. `sidebarExpanded` = invers untuk
  // dipakai render header & footer.
  const sidebarExpanded = !sidebarCollapsed;

  // Tutup drawer mobile saat perangkat diputar ke desktop (>= lg / 1024px)
  // agar backdrop & body scroll lock tidak tertinggal.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMenuOpen(false);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // Keyboard shortcut: Ctrl/Cmd+B toggle sidebar (desktop saja).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        const t = e.target as HTMLElement | null;
        const inField =
          t &&
          (t.tagName === "INPUT" ||
            t.tagName === "TEXTAREA" ||
            t.isContentEditable);
        if (inField) return;
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  const navGroups = useMemo(() => visibleGroups(user.role), [user.role]);
  const footerNavItems = useMemo(
    () => visibleFooterNav(user.role),
    [user.role],
  );

  const bottomBarNav = useMemo(
    () =>
      navGroups
        .flatMap((g) => g.items)
        .filter((i) => i.bottomBar)
        .slice(0, 4),
    [navGroups],
  );

  const roleLabel =
    user.role === "super_admin"
      ? "Super Admin"
      : user.role === "cashier"
        ? "Kasir"
        : "Tanpa profil";

  return (
    <PageActionSlotProvider>
      <div className="flex min-h-dvh">
        {user.outletId ? (
          <TransferNotifier myOutletId={user.outletId} myUserId={user.id} />
        ) : null}

        {/* ===== Sidebar (desktop only) ===== */}
        {/*
        Pola "icon-rail collapse":
        - Default `w-64` (expanded, label penuh).
        - Saat `sidebarCollapsed`, lebar rail jadi `w-14` (icon-only).
          Hover ikon menampilkan tooltip floating dengan label, bukan
          expand sidebar.
      */}
        <aside
          suppressHydrationWarning
          className={cn(
            "app-sidebar sticky top-0 hidden h-dvh flex-shrink-0 flex-col border-r bg-card transition-[width] duration-200 ease-out lg:flex",
            sidebarCollapsed ? "w-14 overflow-visible" : "w-64 overflow-hidden",
          )}
        >
          <div
            className={cn(
              "app-sidebar-header flex h-16 items-center gap-2 border-b",
              sidebarExpanded ? "justify-between px-4" : "justify-center px-2",
            )}
          >
            {sidebarExpanded ? (
              <Link
                href="/"
                className="flex items-center gap-2 font-semibold tracking-tight"
              >
                <span className="grid h-8 w-8 place-items-center rounded-md bg-primary text-primary-foreground">
                  <Package className="h-4 w-4" />
                </span>
                <span className="app-sidebar-expanded-label">Inventaris</span>
              </Link>
            ) : (
              <Link href="/" aria-label="Inventaris">
                <span className="grid h-8 w-8 place-items-center rounded-md bg-primary text-primary-foreground">
                  <Package className="h-4 w-4" />
                </span>
              </Link>
            )}
            {sidebarExpanded ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleSidebar}
                aria-label="Sembunyikan sidebar"
                title="Sembunyikan sidebar (Ctrl+B)"
                className="app-sidebar-expanded-only flex-shrink-0"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            ) : null}
          </div>

          {!sidebarExpanded ? (
            <div className="flex justify-center border-b py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleSidebar}
                aria-label="Buka sidebar"
                title="Buka sidebar (Ctrl+B)"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </Button>
            </div>
          ) : null}

          <nav
            className={cn(
              "flex-1 overflow-y-auto",
              sidebarExpanded
                ? "p-3"
                : "px-2 py-2 [&::-webkit-scrollbar]:hidden [scrollbar-width:none]",
            )}
          >
            <SidebarTree
              groups={navGroups}
              pathname={pathname}
              collapsed={sidebarCollapsed}
            />
          </nav>

          <div
            className={cn("border-t", sidebarExpanded ? "p-3" : "px-2 py-3")}
          >
            {sidebarExpanded ? (
              <>
                {footerNavItems.length > 0 ? (
                  <ul className="mb-2 space-y-0.5">
                    {footerNavItems.map((item) => (
                      <li key={item.href}>
                        <SidebarLeafLink
                          item={item}
                          active={matchesActive(pathname, item.href)}
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div
                  className={cn(
                    footerNavItems.length > 0 && "border-t pt-2.5",
                  )}
                >
                  <div className="app-sidebar-expanded-only mb-2 px-2">
                    <div className="text-sm font-medium leading-tight">
                      {user.fullName}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {roleLabel}
                    </div>
                  </div>
                  <form
                    action="/logout"
                    method="POST"
                    className="app-sidebar-expanded-only"
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      type="submit"
                      className="w-full justify-center"
                    >
                      <LogOut className="h-4 w-4" />
                      Keluar
                    </Button>
                  </form>
                </div>
              </>
            ) : (
              <>
                {footerNavItems.length > 0 ? (
                  <ul className="mb-2 space-y-1">
                    {footerNavItems.map((item) => (
                      <li key={item.href}>
                        <SidebarLeafLink
                          item={item}
                          active={matchesActive(pathname, item.href)}
                          collapsed
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
                <form
                  action="/logout"
                  method="POST"
                  className="flex justify-center"
                >
                  <Button
                    variant="outline"
                    size="icon"
                    type="submit"
                    title="Keluar"
                    aria-label="Keluar"
                  >
                    <LogOut className="h-4 w-4" />
                  </Button>
                </form>
              </>
            )}
          </div>
        </aside>

        {/* ===== Main column ===== */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Single responsive top bar — judul halaman + ⓘ kiri, slot aksi + theme toggle kanan. */}
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b bg-card/95 px-4 backdrop-blur lg:h-16 lg:gap-3 lg:bg-card/80 lg:px-6">
            <TopbarPageInfo className="flex-1" />
            <div className="flex flex-shrink-0 items-center gap-1.5 lg:gap-2">
              {user.role === "cashier" && inbox.incoming > 0 ? (
                <Link
                  href="/transfer?box=incoming"
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-destructive px-2.5 py-1 text-xs font-semibold text-destructive-foreground shadow-sm transition-opacity hover:opacity-90"
                  title="Ada transfer masuk menunggu konfirmasi"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  <span>{inbox.incoming} masuk</span>
                </Link>
              ) : null}
              {activeOutlet ? (
                <span
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-full border bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground"
                  title={`${activeOutlet.code} — ${activeOutlet.name}`}
                >
                  <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="font-mono font-semibold">
                    {activeOutlet.code}
                  </span>
                  <span className="hidden text-muted-foreground sm:inline">
                    · {activeOutlet.name}
                  </span>
                </span>
              ) : user.role === "super_admin" ? (
                <span className="hidden min-h-8 items-center rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary sm:inline-flex">
                  Super Admin
                </span>
              ) : null}
              <PageActionSlotOutlet />
              <ThemeToggle />
            </div>
          </header>

          <OfflineBanner />

          <main className="flex-1 p-4 pb-24 sm:p-6 lg:p-8 lg:pb-8">
            {children}
          </main>
        </div>

        {/* ===== Bottom nav (mobile + tablet) ===== */}
        <nav
          aria-label="Navigasi utama"
          className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur lg:hidden"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <ul className="grid grid-cols-5">
            {bottomBarNav.map((item) => (
              <li key={item.href}>
                <BottomNavLink
                  item={item}
                  active={matchesActive(pathname, item.href)}
                />
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 py-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                aria-haspopup="dialog"
                aria-expanded={menuOpen}
              >
                <Menu className="h-5 w-5" />
                <span>Menu</span>
              </button>
            </li>
          </ul>
        </nav>

        <Sheet
          open={menuOpen}
          onOpenChange={setMenuOpen}
          side="right"
          title="Menu"
          description={`${user.fullName} · ${roleLabel}`}
          rootClassName="lg:hidden"
          className="lg:hidden"
        >
          <div className="flex h-full flex-col">
            <nav className="flex-1 overflow-y-auto p-3">
              <SidebarTree
                groups={navGroups}
                pathname={pathname}
                onNavigate={() => setMenuOpen(false)}
              />
            </nav>
            <div className="border-t p-3">
              {footerNavItems.length > 0 ? (
                <ul className="mb-2 space-y-0.5">
                  {footerNavItems.map((item) => (
                    <li key={item.href}>
                      <SidebarLeafLink
                        item={item}
                        active={matchesActive(pathname, item.href)}
                        onNavigate={() => setMenuOpen(false)}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
              <form action="/logout" method="POST">
                <Button
                  variant="outline"
                  type="submit"
                  className="w-full justify-center"
                >
                  <LogOut className="h-4 w-4" />
                  Keluar
                </Button>
              </form>
            </div>
          </div>
        </Sheet>
      </div>
    </PageActionSlotProvider>
  );
}

function SidebarTree({
  groups,
  pathname,
  onNavigate,
  collapsed,
}: {
  groups: NavGroup[];
  pathname: string;
  onNavigate?: () => void;
  collapsed?: boolean;
}) {
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});

  if (collapsed) {
    return (
      <div>
        {groups.map((group, idx) => (
          <div key={group.id}>
            {idx > 0 ? (
              <div
                role="separator"
                className="mx-1.5 my-2 border-t border-border/70"
              />
            ) : null}
            <ul className="space-y-1">
              {group.items.map((item) => (
                <li key={item.href}>
                  <SidebarLeafLink
                    item={item}
                    active={matchesActive(pathname, item.href)}
                    onNavigate={onNavigate}
                    collapsed
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {groups.map((group) => {
        const hasActiveItem = group.items.some((i) =>
          matchesActive(pathname, i.href),
        );
        const isOpen =
          !group.collapsible || Boolean(openMap[group.id] ?? hasActiveItem);

        return (
          <div key={group.id}>
            {group.collapsible ? (
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() =>
                  setOpenMap((prev) => ({ ...prev, [group.id]: !isOpen }))
                }
                className="app-sidebar-expanded-only mb-1 flex min-h-9 w-full items-center justify-between rounded-md px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <span>{group.label}</span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 transition-transform duration-150",
                    isOpen && "rotate-180",
                  )}
                />
              </button>
            ) : (
              <div className="app-sidebar-expanded-only mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/75">
                {group.label}
              </div>
            )}
            {isOpen ? (
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <SidebarLeafLink
                      item={item}
                      active={matchesActive(pathname, item.href)}
                      onNavigate={onNavigate}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function SidebarLeafLink({
  item,
  active,
  onNavigate,
  nested,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
  nested?: boolean;
  collapsed?: boolean;
}) {
  if (collapsed) {
    return (
      <CollapsedSidebarLink
        item={item}
        active={active}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "app-sidebar-expanded-nav-link flex min-h-10 items-center gap-2.5 rounded-md py-2 text-sm transition-colors active:scale-[0.99]",
        nested ? "px-2.5" : "px-3",
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <item.icon className="h-4 w-4 flex-shrink-0" />
      <span className="app-sidebar-expanded-label truncate">{item.label}</span>
      <NavBadge href={item.href} />
    </Link>
  );
}

/**
 * Badge angka kecil untuk nav item tertentu (saat ini: /transfer).
 * Otomatis sembunyi kalau angka 0.
 */
function NavBadge({ href }: { href: string }) {
  const inbox = useTransferInbox();
  if (href !== "/transfer") return null;
  const count = inbox.incoming + inbox.outgoing;
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "app-sidebar-expanded-badge ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
        inbox.incoming > 0
          ? "bg-destructive text-destructive-foreground"
          : "bg-primary/15 text-primary",
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * Versi collapsed dari sidebar link — tooltip dirender via portal ke
 * `document.body` agar tidak terjebak stacking context `<aside sticky>`.
 * Tanpa portal, z-index tooltip diukur relatif ke aside dan akan kalah
 * melawan popover Select (yang juga di portal document.body).
 */
function CollapsedSidebarLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
}) {
  const linkRef = useRef<HTMLAnchorElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const showTimerRef = useRef<number | null>(null);

  const computeCoords = useCallback(() => {
    const el = linkRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setCoords({ top: r.top + r.height / 2, left: r.right + 8 });
  }, []);

  const onEnter = () => {
    computeCoords();
    if (showTimerRef.current != null) {
      window.clearTimeout(showTimerRef.current);
    }
    showTimerRef.current = window.setTimeout(() => setHovered(true), 300);
  };
  const onLeave = () => {
    if (showTimerRef.current != null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    setHovered(false);
  };

  // Reposition ketika hover (sidebar bisa di-scroll).
  useEffect(() => {
    if (!hovered) return;
    const onScrollOrResize = () => computeCoords();
    window.addEventListener("scroll", onScrollOrResize, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, { capture: true });
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [hovered, computeCoords]);

  // Cleanup timer saat unmount.
  useEffect(() => {
    return () => {
      if (showTimerRef.current != null) {
        window.clearTimeout(showTimerRef.current);
      }
    };
  }, []);

  return (
    <>
      <Link
        ref={linkRef}
        href={item.href}
        onClick={onNavigate}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onFocus={onEnter}
        onBlur={onLeave}
        aria-current={active ? "page" : undefined}
        aria-label={item.label}
        className={cn(
          "relative mx-auto grid h-9 w-9 place-items-center rounded-md transition-colors",
          active
            ? "bg-accent text-accent-foreground"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <item.icon className="h-4 w-4" />
        <NavDot href={item.href} />
      </Link>
      {hovered && coords && typeof window !== "undefined"
        ? createPortal(
            <span
              role="tooltip"
              className="pointer-events-none fixed z-[200] -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2.5 py-1 text-xs font-medium text-popover-foreground shadow-lg ring-1 ring-black/5 dark:ring-white/10"
              style={{ top: coords.top, left: coords.left }}
            >
              {item.label}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}

function BottomNavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex h-full w-full flex-col items-center justify-center gap-1 px-2 py-2 text-[11px] font-medium transition-colors",
        active ? "text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <item.icon className="h-5 w-5" />
      <span>{item.label}</span>
      <NavDot href={item.href} top="top-1" right="right-3" />
    </Link>
  );
}

/**
 * Dot kecil di pojok kanan atas icon-only nav (mobile bottom + collapsed
 * sidebar). Aktif kalau ada transfer pending.
 */
function NavDot({
  href,
  top = "-top-1",
  right = "-right-1",
}: {
  href: string;
  top?: string;
  right?: string;
}) {
  const inbox = useTransferInbox();
  if (href !== "/transfer") return null;
  const count = inbox.incoming + inbox.outgoing;
  if (count === 0) return null;
  return (
    <span
      aria-label={`${count} transfer aktif`}
      className={cn(
        "absolute inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none tabular-nums ring-2 ring-card",
        inbox.incoming > 0
          ? "bg-destructive text-destructive-foreground"
          : "bg-primary text-primary-foreground",
        top,
        right,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
