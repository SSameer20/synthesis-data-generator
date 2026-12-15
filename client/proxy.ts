import { NextResponse, type NextRequest } from "next/server";
import { LANGUAGE_COOKIE } from "@/lib/translate";

/** Pages used to live under /en and /ar. Such a link opens the same page, in that language. */
export function proxy(request: NextRequest) {
  const [, language, path] = /^\/(en|ar)(\/.*)?$/.exec(request.nextUrl.pathname)!;
  const url = request.nextUrl.clone();
  url.pathname = path ?? "/";
  const response = NextResponse.redirect(url);
  response.cookies.set(LANGUAGE_COOKIE, language, { maxAge: 31_536_000, sameSite: "lax" });
  return response;
}

export const config = { matcher: ["/(en|ar)", "/(en|ar)/:path*"] };
