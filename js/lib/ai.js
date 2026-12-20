// Polaczenie z AI (Gemini albo Claude) wprost z przegladarki, kluczem uzytkownika.
// Klucz trzymamy na koncie uzytkownika w bazie (users/<uid>/settings/ai — reguly
// pozwalaja czytac tylko wlascicielowi), a bez logowania tylko na tym urzadzeniu.

import { auth, dbGet, dbPut } from "../db.js";
import { rankGeminiModels, extractJson, AiError } from "../logic/ai-utils.js";

export { AiError };

const LOCAL_KEY = "ai_settings";
const MODEL_CACHE = "ai_gemini_model";

export const PROVIDERS = {
  gemini: { name: "Gemini (Google)", keyUrl: "https://aistudio.google.com/apikey", hint: "Darmowy limit w Google AI Studio wystarcza na codzienne generowanie." },
  claude: { name: "Claude (Anthropic)", keyUrl: "https://console.anthropic.com/settings/keys", hint: "Płatne za użycie — jeden przepis to ułamek grosza do kilku groszy." },
};
const CLAUDE_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"];

let cached = null;

const settingsPath = () => (auth.uid ? `users/${auth.uid}/settings/ai` : null);

export async function loadAiSettings() {
  if (cached && cached.uid === (auth.uid || null)) return cached.value;
  let value = null;
  const path = settingsPath();
  if (path) { try { value = await dbGet(path); } catch { value = null; } }
  if (!value) { try { value = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null"); } catch { value = null; } }
  value = value && PROVIDERS[value.provider] && typeof value.key === "string" ? { provider: value.provider, key: value.key } : null;
  cached = { uid: auth.uid || null, value };
  return value;
}

export async function saveAiSettings(value) {
  const clean = value && value.key ? { provider: value.provider, key: value.key.trim() } : null;
  const path = settingsPath();
  if (path) await dbPut(path, clean);
  else if (clean) localStorage.setItem(LOCAL_KEY, JSON.stringify(clean));
  if (path || !clean) localStorage.removeItem(LOCAL_KEY);
  localStorage.removeItem(MODEL_CACHE);
  cached = { uid: auth.uid || null, value: clean };
  return clean;
}


/** Krotki powod od Google/Anthropic (np. "API key expired"), zeby bylo wiadomo, co poprawic. */
function reason(text) {
  try { const j = JSON.parse(text); return String(j.error?.message || j.error?.status || "").slice(0, 160); } catch { return ""; }
}

function friendly(status, provider, text = "") {
  const why = reason(text);
  const tail = why ? ` (${why})` : "";
  if (status === 400 && /api[_ ]?key/i.test(text)) {
    if (/expired|revoked|deleted/i.test(text)) return "Klucz API wygasł albo został usunięty — wklej nowy klucz w Ustawieniach → AI." + tail;
    return "Klucz API jest nieprawidłowy — wklej go ponownie w Ustawieniach → AI." + tail;
  }
  if (status === 401 || status === 403) return "Klucz API jest nieprawidłowy albo nie ma uprawnień — sprawdź go w Ustawieniach → AI." + tail;
  if (status === 429) return provider === "gemini" ? "Wyczerpany limit Gemini — spróbuj za chwilę (darmowy limit odnawia się co minutę i co dzień)." : "Za dużo zapytań albo brak środków na koncie Anthropic.";
  if (status >= 500) return "Serwer AI ma chwilowe problemy — spróbuj ponownie za chwilę." + tail;
  return `AI zwróciło błąd (HTTP ${status})${tail}.`;
}

async function geminiModels(key) {
  const c = localStorage.getItem(MODEL_CACHE);
  if (c) { try { const { models, at } = JSON.parse(c); if (Array.isArray(models) && models.length && Date.now() - at < 86400000) return models; } catch { /* ignore */ } }
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`);
  if (!res.ok) throw new AiError(friendly(res.status, "gemini", await res.text().catch(() => "")));
  const models = rankGeminiModels((await res.json()).models || []);
  if (!models.length) throw new AiError("Nie znalazłem modelu Gemini Flash dla tego klucza.");
  localStorage.setItem(MODEL_CACHE, JSON.stringify({ models, at: Date.now() }));
  return models;
}
const geminiModel = async (key) => (await geminiModels(key))[0];

/** Zapytanie o JSON. schema: JSON Schema (Gemini dostaje go wprost, Claude w opisie). */
export async function generateJson({ provider, key, system, prompt, schema, signal }) {
  if (!key) throw new AiError("Najpierw dodaj klucz API w Ustawieniach.");
  if (provider === "gemini") {
    const model = await geminiModel(key);
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 1, responseMimeType: "application/json", responseSchema: schema },
      }),
    });
    if (!res.ok) {
      if (res.status === 404) localStorage.removeItem(MODEL_CACHE); // model wycofany — nastepnym razem wybierz nowy
      throw new AiError(friendly(res.status, provider, await res.text().catch(() => "")));
    }
    const body = await res.json();
    const text = (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    if (!text) throw new AiError(body.promptFeedback?.blockReason ? "AI odmówiło odpowiedzi na to zapytanie — zmień opis." : "AI nie zwróciło odpowiedzi — spróbuj ponownie.");
    return extractJson(text);
  }
  if (provider === "claude") {
    let lastError = null;
    for (const model of CLAUDE_MODELS) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({
          model, max_tokens: 6000, system: system + "\n\nOdpowiedz WYŁĄCZNIE obiektem JSON zgodnym ze schematem (bez komentarzy):\n" + JSON.stringify(schema),
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (res.status === 404) { lastError = new AiError("Model niedostępny"); continue; } // sprobuj nastepnego modelu
      if (!res.ok) throw new AiError(friendly(res.status, provider, await res.text().catch(() => "")));
      const body = await res.json();
      return extractJson((body.content || []).map((c) => c.text || "").join(""));
    }
    throw lastError || new AiError("Brak dostępnego modelu Claude.");
  }
  throw new AiError("Nieznany dostawca AI.");
}

/** Szybki test klucza (bez generowania). */
export async function testKey({ provider, key }) {
  if (provider === "gemini") { localStorage.removeItem(MODEL_CACHE); return geminiModel(key.trim()); }
  const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
    headers: { "x-api-key": key.trim(), "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
  });
  if (!res.ok) throw new AiError(friendly(res.status, provider));
  return "Claude";
}

// ----- przepis z linku -------------------------------------------------------
// Przegladarka nie moze sama pobrac cudzej strony (CORS), wiec strone otwiera
// Gemini narzedziem url_context. Wynik trafia do formularza do sprawdzenia.

const LINK_SYSTEM = "Wyciągasz przepis kulinarny ze strony internetowej. Używaj WYŁĄCZNIE treści tej strony — niczego nie wymyślaj ani nie uzupełniaj. " +
  "Jeśli przepis jest w innym języku, przetłumacz go na poprawny polski (miary zostaw jak w oryginale). " +
  "Każdy składnik z ilością to jeden element listy, każdy krok to jeden element listy (bez numerów). " +
  "Pomiń reklamy, komentarze i historie autora. Jeśli na stronie nie ma przepisu albo nie udało się jej otworzyć, ustaw found na false.";
const LINK_FORMAT = 'Odpowiedz wyłącznie obiektem JSON: {"found": true|false, "name": "", "servings": "", "time": "", "ingredients": [""], "steps": [""], "notes": ""}. ' +
  "servings: sama liczba porcji, time: łączny czas, np. \"45 min\" (puste, jeśli strona ich nie podaje).";

export async function recipeFromUrl({ provider, key, url, signal }) {
  if (!key) throw new AiError("Najpierw dodaj klucz Gemini w Ustawieniach → AI.");
  if (provider !== "gemini") throw new AiError("Przepis z linku działa z kluczem Gemini — zmień dostawcę AI w Ustawieniach.");
  // Najnowszy model bywa przeciazony (503) albo nie obsluguje url_context —
  // wtedy probujemy kolejnych modeli Flash z listy.
  const models = (await geminiModels(key)).slice(0, 3);
  let res = null, lastErr = null;
  for (const model of models) {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: LINK_SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: `Strona z przepisem: ${url}\n\n${LINK_FORMAT}` }] }],
        tools: [{ url_context: {} }],
        generationConfig: { temperature: 0.2 },
      }),
    });
    if (res.ok) break;
    const text = await res.text().catch(() => "");
    lastErr = new AiError(friendly(res.status, provider, text));
    if (res.status === 404) localStorage.removeItem(MODEL_CACHE);
    const tryNext = res.status >= 500 || res.status === 404 || (res.status === 429 && !/quota/i.test(text)) ||
      (res.status === 400 && /url_context|url context|tool/i.test(text) && !/api[_ ]?key/i.test(text));
    if (!tryNext) throw lastErr;
    res = null;
  }
  if (!res) throw lastErr || new AiError("Brak dostępnego modelu Gemini.");
  const body = await res.json();
  const cand = body.candidates?.[0] || {};
  const meta = (cand.urlContextMetadata || cand.url_context_metadata)?.urlMetadata || [];
  const opened = meta.some((m) => /SUCCESS/.test(m.urlRetrievalStatus || m.url_retrieval_status || ""));
  const text = (cand.content?.parts || []).map((p) => p.text || "").join("");
  if (!text) throw new AiError("AI nie zwróciło odpowiedzi — spróbuj ponownie.");
  const r = extractJson(text);
  if (meta.length && !opened) throw new AiError("Nie udało się otworzyć tej strony (może blokuje pobieranie). Spróbuj screena albo wklej tekst.");
  const list = (v) => (Array.isArray(v) ? v : []).map((s) => String(s).trim()).filter(Boolean);
  const out = { name: String(r.name || "").trim(), servings: String(r.servings || "").trim(), time: String(r.time || "").trim(),
    ingredients: list(r.ingredients), steps: list(r.steps), notes: String(r.notes || "").trim() };
  if (r.found === false || (!out.ingredients.length && !out.steps.length)) throw new AiError("Na tej stronie nie znalazłem przepisu.");
  return out;
}

/** Pierwszy adres http(s) z tekstu (np. udostepnionego z przegladarki w telefonie). */
export function firstUrl(text) {
  const m = String(text || "").match(/https?:\/\/[^\s<>"']+/);
  return m ? m[0].replace(/[).,;]+$/, "") : null;
}
