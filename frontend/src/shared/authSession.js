const AUTH_SESSION_KEY = "sahi_auth_session";
export const OFFICER_UNLOCK_KEY = "sahi_officer_unlocked";

function getStorage(storageOverride) {
  if (storageOverride) return storageOverride;
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Demo-level session state stored in sessionStorage (not cryptographic auth).
 */
export function getStoredAuthSession(storageOverride) {
  const store = getStorage(storageOverride);
  if (!store) return null;
  try {
    const raw = store.getItem(AUTH_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.role === "citizen" || parsed.role === "officer")) {
        return parsed;
      }
    }
    if (store.getItem(OFFICER_UNLOCK_KEY) === "1") {
      return { role: "officer", name: "Ward 14 Officer" };
    }
  } catch {
    return null;
  }
  return null;
}

export function saveCitizenSession({ name, phone = "" }, storageOverride) {
  const session = {
    role: "citizen",
    name: String(name || "").trim(),
    phone: String(phone || "").trim(),
  };
  const store = getStorage(storageOverride);
  if (store) {
    try {
      store.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
      store.removeItem(OFFICER_UNLOCK_KEY);
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }
  return session;
}

export function saveOfficerSession({ adminId = "Ward 14 Officer" } = {}, storageOverride) {
  const session = {
    role: "officer",
    name: String(adminId || "Ward 14 Officer").trim() || "Ward 14 Officer",
  };
  const store = getStorage(storageOverride);
  if (store) {
    try {
      store.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
      store.setItem(OFFICER_UNLOCK_KEY, "1");
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }
  return session;
}

export function verifyOfficerPin(enteredPin, expectedPin) {
  const expected = String(expectedPin || "").trim();
  if (!expected) return false;
  return String(enteredPin || "").trim() === expected;
}

export function clearAuthSession(storageOverride) {
  const store = getStorage(storageOverride);
  if (store) {
    try {
      store.removeItem(AUTH_SESSION_KEY);
      store.removeItem(OFFICER_UNLOCK_KEY);
    } catch {
      // Ignore storage restrictions.
    }
  }
}
