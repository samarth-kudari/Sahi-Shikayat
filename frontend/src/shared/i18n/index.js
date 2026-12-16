import en from "./en.json" with { type: "json" };
import hi from "./hi.json" with { type: "json" };

const DICTIONARIES = { en, hi };

export function getText(lang = "en") {
  return DICTIONARIES[lang] || DICTIONARIES.en;
}

export function formatTemplate(template, vars = {}) {
  return String(template || "").replace(/\{(\w+)\}/g, (_m, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ""
  );
}
