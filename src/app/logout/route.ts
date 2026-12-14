import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Fallback logout endpoint. Lebih tahan banting daripada server action
 * (yang bisa jadi stale ID-nya setelah HMR / build baru). User cukup buka
 * `/logout` di address bar dan akan di-redirect ke `/login`.
 */
async function handleGet(req: NextRequest) {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite === "cross-site") {
    return NextResponse.redirect(new URL("/", req.url), { status: 303 });
  }
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  const url = new URL("/login", req.url);
  return NextResponse.redirect(url, { status: 303 });
}

async function handlePost(req: NextRequest) {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  const url = new URL("/login", req.url);
  return NextResponse.redirect(url, { status: 303 });
}

export { handleGet as GET, handlePost as POST };
