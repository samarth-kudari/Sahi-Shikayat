export const LOGIN_ROUTE = "/login";
export const CITIZEN_ROUTES = ["/", "/map"];
export const OFFICER_ROUTES = ["/officer", "/officer/review", "/officer/resolved"];

export function normalizeRoute(pathname) {
  const raw = String(pathname || "/").trim() || "/";
  const clean = raw.length > 1 ? raw.replace(/\/+$/, "") : "/";
  if (clean === LOGIN_ROUTE) return LOGIN_ROUTE;
  if (CITIZEN_ROUTES.includes(clean)) return clean;
  if (OFFICER_ROUTES.includes(clean)) return clean;
  if (clean.startsWith("/officer")) return "/officer";
  return "/";
}

export function isLoginRoute(pathname) {
  return normalizeRoute(pathname) === LOGIN_ROUTE;
}

export function isOfficerRoute(pathname) {
  return normalizeRoute(pathname).startsWith("/officer");
}

export function isCitizenRoute(pathname) {
  const norm = normalizeRoute(pathname);
  return norm !== LOGIN_ROUTE && !norm.startsWith("/officer");
}
