"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { publicEnv } from "@/lib/env";

/**
 * Context untuk badge "transfer pending" di sidebar/topbar.
 *
 * - `incoming`: transfer berstatus pending/in_transit ke outlet user (atau
 *   semua kalau super admin).
 * - `outgoing`: transfer berstatus pending/in_transit dari outlet user —
 *   biasanya yang harus DI-SHIP.
 *
 * Sumber data: query Supabase di mount, lalu refresh saat pathname berubah,
 * tab aktif kembali (focus/visibilitychange), event realtime, & polling fallback.
 */

type InboxCounts = {
  incoming: number;
  outgoing: number;
};

const InboxContext = createContext<InboxCounts>({ incoming: 0, outgoing: 0 });

export function TransferInboxProvider({
  children,
  myOutletId,
  isAdmin,
}: {
  children: React.ReactNode;
  myOutletId: string | null;
  isAdmin: boolean;
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const pathname = usePathname();
  const [counts, setCounts] = useState<InboxCounts>({
    incoming: 0,
    outgoing: 0,
  });
  const mountedRef = useRef(true);
  const lastFetchAtRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!isAdmin && !myOutletId) return;
    lastFetchAtRef.current = Date.now();
    try {
      const incomingQ = supabase
        .from("transfers")
        .select("id", { count: "exact", head: true })
        .in("status", ["pending", "in_transit"]);

      if (!isAdmin && myOutletId) {
        incomingQ.eq("to_location_id", myOutletId);
        const outgoingQ = supabase
          .from("transfers")
          .select("id", { count: "exact", head: true })
          .in("status", ["pending", "in_transit"])
          .eq("from_location_id", myOutletId);

        const [inc, out] = await Promise.all([incomingQ, outgoingQ]);
        if (!mountedRef.current || inc.error || out.error) return;
        setCounts({
          incoming: inc.count ?? 0,
          outgoing: out.count ?? 0,
        });
        return;
      }

      const inc = await incomingQ;
      if (!mountedRef.current || inc.error) return;
      setCounts({
        incoming: inc.count ?? 0,
        outgoing: 0,
      });
    } catch {
      /* ignore transient network error */
    }
  }, [supabase, myOutletId, isAdmin]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isAdmin && !myOutletId) return;
    let subscribed = false;
    let debounceTimer: number | null = null;

    const timer = window.setTimeout(() => void refresh(), 0);

    const debouncedRefresh = () => {
      if (debounceTimer != null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => void refresh(), 500);
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastFetchAtRef.current < 3000) return;
      void refresh();
    };

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    // Realtime channel — di production akan trigger; di lokal idle.
    const channel = publicEnv.supabaseRealtimeEnabled
      ? supabase
          .channel("transfer-inbox-counts")
          .on(
            "postgres_changes" as never,
            { event: "*", schema: "public", table: "transfers" },
            debouncedRefresh,
          )
          .subscribe((status) => {
            subscribed = status === "SUBSCRIBED";
          })
      : null;

    // Polling fallback (60s) hanya saat Realtime tidak aktif/terputus.
    const poll = window.setInterval(() => {
      if (publicEnv.supabaseRealtimeEnabled && subscribed) return;
      void refresh();
    }, 60_000);

    return () => {
      window.clearTimeout(timer);
      if (debounceTimer != null) window.clearTimeout(debounceTimer);
      window.clearInterval(poll);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [supabase, myOutletId, isAdmin, refresh]);

  // Refresh setelah navigasi (mis. selesai buat/konfirmasi transfer) dengan throttle ringan.
  const prevPathRef = useRef(pathname);
  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    if (Date.now() - lastFetchAtRef.current < 1500) return;
    const t = window.setTimeout(() => void refresh(), 250);
    return () => window.clearTimeout(t);
  }, [pathname, refresh]);

  return (
    <InboxContext.Provider value={counts}>{children}</InboxContext.Provider>
  );
}

export function useTransferInbox(): InboxCounts {
  return useContext(InboxContext);
}
