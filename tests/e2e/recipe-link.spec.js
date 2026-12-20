import { test, expect } from "@playwright/test";
import { openApp, resetDb, openFromMenu } from "./helpers.js";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/json" };
const RECIPE = { found: true, name: "Pierogi ruskie", servings: "4", time: "90 min",
  ingredients: ["500 g mąki", "500 g ziemniaków", "250 g twarogu"], steps: ["Zagnieć ciasto.", "Przygotuj farsz.", "Lep i gotuj."], notes: "" };

async function mockGemini(page, calls, { reply = RECIPE, status = "URL_RETRIEVAL_STATUS_SUCCESS", overloaded = [] } = {}) {
  await page.route("https://generativelanguage.googleapis.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (req.url().includes("/models?")) return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ models: [
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] }] }) });
    calls.push({ ...JSON.parse(req.postData() || "{}"), model: req.url().match(/models\/([^:]+):/)?.[1] });
    if (overloaded.some((m) => req.url().includes("/" + m + ":"))) {
      return route.fulfill({ status: 503, headers: CORS, body: JSON.stringify({ error: { code: 503, message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" } }) });
    }
    return route.fulfill({ status: 200, headers: CORS, body: JSON.stringify({ candidates: [{
      content: { parts: [{ text: "```json\n" + JSON.stringify(reply) + "\n```" }] },
      urlContextMetadata: { urlMetadata: [{ retrievedUrl: "https://example.com/pierogi", urlRetrievalStatus: status }] } }] }) });
  });
}

async function openForm(page, key = "dobry-klucz") {
  if (key) await page.addInitScript((k) => localStorage.setItem("ai_settings", JSON.stringify({ provider: "gemini", key: k })), key);
  const errors = await openApp(page);
  await openFromMenu(page, "Przepisy");
  await page.click("#recipe-new");
  await page.click("#import-link");
  return errors;
}

test.beforeEach(async ({ request }) => { await resetDb(request); });

test("przepis z linku: Gemini czyta stronę, formularz się wypełnia", async ({ page }) => {
  const calls = [];
  await mockGemini(page, calls);
  const errors = await openForm(page);
  await page.fill("#recipe-link", "https://example.com/pierogi");
  await page.click("#recipe-link-go");
  await expect(page.locator("#recipe-name")).toHaveValue("Pierogi ruskie");
  await expect(page.locator("#recipe-servings")).toHaveValue("4");
  await expect(page.locator("#recipe-time")).toHaveValue("90 min");
  await expect(page.locator("#recipe-ingredients")).toHaveValue("- 500 g mąki\n- 500 g ziemniaków\n- 250 g twarogu");
  await expect(page.locator("#recipe-steps")).toHaveValue("1. Zagnieć ciasto.\n2. Przygotuj farsz.\n3. Lep i gotuj.");
  await expect(page.locator("#recipe-source")).toHaveValue("https://example.com/pierogi");
  expect(calls).toHaveLength(1);
  expect(calls[0].tools).toEqual([{ url_context: {} }]);
  expect(calls[0].contents[0].parts[0].text).toContain("https://example.com/pierogi");
  expect(errors).toEqual([]);
});

test("przepis z linku: strona nie do otwarcia, brak przepisu, brak klucza", async ({ page }) => {
  const calls = [];
  await mockGemini(page, calls, { status: "URL_RETRIEVAL_STATUS_ERROR" });
  await openForm(page);
  await page.fill("#recipe-link", "https://example.com/zablokowana");
  await page.click("#recipe-link-go");
  await expect(page.locator("#toast")).toContainText("Nie udało się otworzyć tej strony");
  await expect(page.locator("#recipe-name")).toHaveValue("");

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGemini(page, calls, { reply: { found: false, ingredients: [], steps: [] } });
  await page.click("#recipe-link-go");
  await expect(page.locator("#toast")).toContainText("nie znalazłem przepisu");

  await page.fill("#recipe-link", "to nie link");
  await page.click("#recipe-link-go");
  await expect(page.locator("#toast")).toContainText("Wklej pełny link");
});

test("przepis z linku: bez klucza AI jest wskazówka", async ({ page }) => {
  await openForm(page, null);
  await page.fill("#recipe-link", "https://example.com/pierogi");
  await page.click("#recipe-link-go");
  await expect(page.locator("#toast")).toContainText("klucz Gemini");
});

test("przepis z linku: przeciążony model -> następny model, a gdy wszystkie padną, widać powód", async ({ page }) => {
  const calls = [];
  await mockGemini(page, calls, { overloaded: ["gemini-3.8-flash"] });
  await openForm(page);
  await page.fill("#recipe-link", "https://example.com/pierogi");
  await page.click("#recipe-link-go");
  await expect(page.locator("#recipe-name")).toHaveValue("Pierogi ruskie");
  expect(calls.map((c) => c.model)).toEqual(["gemini-3.8-flash", "gemini-3.6-flash"]);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGemini(page, calls, { overloaded: ["gemini-3.8-flash", "gemini-3.6-flash"] });
  await page.click("#import-link"); // po udanym pobraniu pole linku jest schowane
  await page.click("#recipe-link-go");
  await expect(page.locator("#toast")).toContainText("The model is overloaded");
});
