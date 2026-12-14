import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";
import { safeRedirectPath } from "@/lib/safe-redirect";

function copyCookies(source: NextResponse, target: NextResponse) {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie);
  }
}

/**
 * Used by `proxy.ts` (the Next.js 16 replacement for middleware) to keep the
 * Supabase auth cookie fresh on every request and gate authenticated routes.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    publicEnv.supabaseUrl,
    publicEnv.supabaseAnonKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Touching the user refreshes the token if needed.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isAuthRoute = pathname.startsWith("/login");
  const isPublic =
    isAuthRoute ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/logout");

  if (!user && !isPublic) {
    const loginUrl = request.nextUrl.clone();
    const nextPath = `${pathname}${request.nextUrl.search}`;
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    loginUrl.searchParams.set("next", nextPath);
    const redirectRes = NextResponse.redirect(loginUrl, { status: 303 });
    copyCookies(response, redirectRes);
    return redirectRes;
  }

  if (user && isAuthRoute) {
    const target = safeRedirectPath(request.nextUrl.searchParams.get("next"));
    const redirectUrl = new URL(target, request.url);
    const redirectRes = NextResponse.redirect(redirectUrl);
    copyCookies(response, redirectRes);
    return redirectRes;
  }

  return response;
}
