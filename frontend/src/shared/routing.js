export const CITIZEN_ROUTES = ["/", "/map"];
export const OFFICER_ROUTES = ["/officer", "/officer/review", "/officer/resolved"];

export function normalizeRoute(pathname) {
  const raw = String(pathname || "/").trim() || "/";
  const clean = raw.length > 1 ? raw.replace(/\/+$/, "") : "/";
  if (CITIZEN_ROUTES.includes(clean)) return clean;
  if (OFFICER_ROUTES.includes(clean)) return clean;
  if (clean.startsWith("/officer")) return "/officer";
  return "/";
}

export function isOfficerRoute(pathname) {
  return normalizeRoute(pathname).startsWith("/officer");
}

export function isCitizenRoute(pathname) {
  return !isOfficerRoute(pathname);
}
