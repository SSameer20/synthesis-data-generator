import { NextResponse, type NextRequest } from "next/server";
import { LANGUAGE_COOKIE, pathLanguage } from "@/lib/translate";

/** Every page lives under /en or /ar. A link without one opens in the language used last. */
export function proxy(request: NextRequest) {
  const saved = request.cookies.get(LANGUAGE_COOKIE)?.value;
  const language = pathLanguage(request.nextUrl.pathname);
  if (!language) {
    const url = request.nextUrl.clone();
    url.pathname = `/${saved === "ar" ? "ar" : "en"}${url.pathname === "/" ? "" : url.pathname}`;
    return NextResponse.redirect(url);
  }
  const response = NextResponse.next();
  if (saved !== language) response.cookies.set(LANGUAGE_COOKIE, language, { maxAge: 31_536_000, sameSite: "lax" });
  return response;
}

export const config = { matcher: "/((?!api/|_next/|favicon.ico|icon.svg).*)" };
