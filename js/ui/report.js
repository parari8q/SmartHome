// ZGLOS BLAD — kafelek w menu otwiera panel ze zgloszeniem.
// Zgloszenie trafia do Firestore (projekt wyszukiwarka-mieszkan,
// apps/smarthome/reports/{id}) ze statusem "nowe". Claude przeglada je raz
// dziennie, naprawia prawdziwe bledy i odpisuje (pole "odpowiedz").
// Do zgloszenia nie dolaczamy nic z danych domowych ani konta.

import { h, ICONS, iconButton } from "../lib/dom.js";

export const REPORT_VERSION = "2026122001";
const FB = { project: "wyszukiwarka-mieszkan", key: "AIzaSyCWPm4HBU9b2oIuamit9ocsZz8tlOM3mSs" };
const testBase = typeof window !== "undefined" && window.__SMARTHOME_TEST__?.reportsUrl;
export const REPORTS_URL = testBase ||
  `https://firestore.googleapis.com/v1/projects/${FB.project}/databases/(default)/documents/apps/smarthome/reports`;
const LABEL = { "nowe": "Nowe", "w-trakcie": "Naprawiamy", "naprawione": "Naprawione", "nie-blad": "Odpowiedź" };
const VIEW_NAMES = { todo: "Zadania", calendar: "Kalendarz", recipes: "Przepisy", settings: "Ustawienia" };

// --- ostatnie bledy strony, dolaczane do zgloszenia ---
const errs = [];
function keep(msg) {
  msg = String(msg || "").slice(0, 300);
  if (!msg) return;
  errs.push(new Date().toISOString().slice(11, 19) + " " + msg);
  if (errs.length > 5) errs.shift();
}
if (typeof window !== "undefined") {
  window.addEventListener("error", (e) => keep(e.message + (e.filename ? " @ " + e.filename.split("/").pop() + ":" + e.lineno : "")));
  window.addEventListener("unhandledrejection", (e) => keep("Promise: " + (e.reason?.message || e.reason)));
}

// --- Firestore REST ---
const enc = (v) => Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { stringValue: String(v) };
function dec(f) {
  if (!f) return null;
  if ("stringValue" in f) return f.stringValue;
  if ("integerValue" in f) return +f.integerValue;
  if ("timestampValue" in f) return f.timestampValue;
  if ("arrayValue" in f) return (f.arrayValue.values || []).map(dec);
  return null;
}
function rid() {
  const a = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(a, (x) => (x % 36).toString(36)).join("");
}

/** Gdzie jest teraz uzytkownik (podpowiedz do pola "Gdzie"). */
export function currentPlace() {
  const view = document.body.dataset.view;
  if (!view) return document.getElementById("menu")?.classList.contains("open") ? "Menu" : "Ekran główny";
  const name = VIEW_NAMES[view] || view;
  const title = document.querySelector(`#view-${view} .view-title`)?.textContent.trim();
  return (title && title !== name ? `${name} · ${title}` : name).slice(0, 200);
}

export async function sendReport(opis, gdzie) {
  const doc = {
    opis, gdzie, strona: location.pathname + location.search + location.hash, wersja: REPORT_VERSION,
    urzadzenie: navigator.userAgent.slice(0, 300), ekran: innerWidth + "x" + innerHeight, bledy: errs.slice(),
    createdAt: new Date().toISOString(), status: "nowe",
  };
  const fields = Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, enc(v)]));
  const res = await fetch(`${REPORTS_URL}?documentId=${rid()}&key=${FB.key}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
}

export async function listReports() {
  const res = await fetch(`${REPORTS_URL}?pageSize=100&key=${FB.key}`, { cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const j = await res.json();
  return (j.documents || [])
    .map((d) => { const o = { id: d.name.split("/").pop() }; for (const k in d.fields) o[k] = dec(d.fields[k]); return o; })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

// --- panel ---
let sheet = null;
function close() { sheet?.remove(); sheet = null; }

export function openReport() {
  close();
  const where = h("input", { type: "text", id: "report-where", maxlength: "200", value: currentPlace() });
  const what = h("textarea", { id: "report-text", rows: 4, maxlength: "2000", placeholder: "Co się stało? Co klikałaś i czego się spodziewałaś?" });
  const status = h("p", { class: "report-status", role: "status" });
  const sendBtn = h("button", { type: "submit", class: "btn btn-primary", id: "report-send" }, "Wyślij");
  const list = h("div", { class: "report-list" });

  async function refresh() {
    try {
      const items = await listReports();
      list.replaceChildren(...(items.length ? [h("div", { class: "field-label" }, "Zgłoszenia")] : []),
        ...items.slice(0, 20).map((r) => {
          const s = LABEL[r.status] ? r.status : "nowe";
          return h("div", { class: "report-item s-" + s },
            h("div", { class: "report-meta" }, h("span", { class: "report-badge" }, LABEL[s]),
              [String(r.createdAt || "").slice(0, 10), r.gdzie].filter(Boolean).join(" · ")),
            h("div", { class: "report-text" }, r.opis || ""),
            r.odpowiedz ? h("div", { class: "report-answer" }, h("b", {}, "Odpowiedź: "), r.odpowiedz) : null);
        }));
    } catch {
      list.replaceChildren(h("p", { class: "muted" }, "Lista zgłoszeń jest chwilowo niedostępna."));
    }
  }

  const form = h("form", { class: "sheet-scroll", onsubmit: async (e) => {
    e.preventDefault();
    const text = what.value.trim();
    if (text.length < 3) { status.className = "report-status err"; status.textContent = "Opisz problem w kilku słowach."; what.focus(); return; }
    sendBtn.disabled = true; status.className = "report-status"; status.textContent = "Wysyłam…";
    try {
      await sendReport(text, where.value.trim());
      what.value = ""; status.textContent = "Dzięki! Claude sprawdzi to dziś wieczorem.";
      refresh();
    } catch {
      status.className = "report-status err"; status.textContent = "Nie udało się wysłać. Spróbuj za chwilę.";
    } finally { sendBtn.disabled = false; }
  } },
    h("p", { class: "muted" }, "Coś nie działa albo działa dziwnie? Opisz to. Claude przegląda zgłoszenia raz dziennie: prawdziwe błędy naprawia, a jeśli to nie błąd, odpisze tutaj."),
    h("label", { class: "field" }, h("span", { class: "field-label" }, "Gdzie"), where),
    h("label", { class: "field" }, h("span", { class: "field-label" }, "Co się stało"), what),
    h("div", { class: "report-row" }, status, sendBtn),
    list);

  const panel = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": "Zgłoś błąd", id: "report-sheet" },
    h("div", { class: "sheet-handle" }),
    h("div", { class: "sheet-head" }, h("h2", {}, "Zgłoś błąd"), iconButton("close", "Zamknij", close)),
    form);
  sheet = h("div", { class: "sheet-backdrop", onclick: (e) => { if (e.target === sheet) close(); } }, panel);
  sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  document.body.append(sheet);
  what.focus();
  refresh();
}
