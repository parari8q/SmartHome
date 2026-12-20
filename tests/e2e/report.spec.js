import { test, expect } from "@playwright/test";
import { openApp, resetDb, dumpDb, openFromMenu, view } from "./helpers.js";

test.beforeEach(async ({ request }) => {
  await resetDb(request, { todo_lists: [
    { id: "L1", name: "Dom", tasks: [{ id: "t1", text: "Umyć okna", done: false }] },
    { id: "L2", name: "Praca", tasks: [] },
  ] });
});

test("zmiana nazwy kategorii z listy kategorii i z wnętrza kategorii", async ({ page, request }) => {
  const errors = await openApp(page);
  await openFromMenu(page, "Zadania");
  const v = view(page, "todo");

  await v.getByRole("button", { name: "Zmień nazwę Dom", exact: true }).click();
  await page.locator(".dialog input").fill("Mieszkanie");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(v.locator(".row", { hasText: "Mieszkanie" })).toBeVisible();
  await expect.poll(async () => (await dumpDb(request)).todo_lists.map((l) => l.name)).toEqual(["Mieszkanie", "Praca"]);

  // nazwa zajeta przez inna kategorie -> bez zmian
  await v.getByRole("button", { name: "Zmień nazwę Praca", exact: true }).click();
  await page.locator(".dialog input").fill("mieszkanie");
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.locator("#toast")).toContainText("już istnieje");
  expect((await dumpDb(request)).todo_lists.map((l) => l.name)).toEqual(["Mieszkanie", "Praca"]);

  // z wnetrza kategorii; zadania zostaja
  await v.locator(".row", { hasText: "Mieszkanie" }).click();
  await v.getByRole("button", { name: "Zmień nazwę kategorii", exact: true }).click();
  await page.locator(".dialog input").fill("Dom i ogród");
  await page.keyboard.press("Enter");
  await expect(v.locator(".view-title")).toHaveText("Dom i ogród");
  await expect(v.locator(".task", { hasText: "Umyć okna" })).toBeVisible();
  await expect.poll(async () => (await dumpDb(request)).todo_lists[0]).toMatchObject({ name: "Dom i ogród", tasks: [{ text: "Umyć okna" }] });
  expect(errors).toEqual([]);
});

test("zgłoś błąd: wysyła zgłoszenie i pokazuje odpowiedzi", async ({ page }) => {
  const sent = [];
  const docs = [{ name: "x/r1", fields: { opis: { stringValue: "Pogoda się nie ładuje" }, status: { stringValue: "nie-blad" },
    odpowiedz: { stringValue: "To była awaria serwisu pogody." }, createdAt: { stringValue: "2026-11-09T10:00:00Z" }, gdzie: { stringValue: "Ekran główny" } } }];
  const errors = await openApp(page);
  await page.route(/firestore\.googleapis\.com/, async (r) => {
    if (r.request().method() === "POST") {
      const body = JSON.parse(r.request().postData());
      sent.push({ url: r.request().url(), fields: body.fields });
      docs.unshift({ name: "x/r2", fields: { ...body.fields } });
      return r.fulfill({ json: {} });
    }
    return r.fulfill({ json: { documents: docs } });
  });

  await openFromMenu(page, "Zadania");
  await openFromMenu(page, "Zgłoś błąd");
  const sheet = page.locator("#report-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.locator("#report-where")).toHaveValue("Ekran główny");
  await expect(sheet.locator(".report-item")).toHaveCount(1);
  await expect(sheet.locator(".report-answer")).toContainText("awaria serwisu pogody");

  await page.click("#report-send");
  await expect(sheet.locator(".report-status")).toContainText("kilku słowach");
  expect(sent).toHaveLength(0);

  await page.fill("#report-text", "Nie mogę zmienić nazwy kategorii");
  await page.click("#report-send");
  await expect(sheet.locator(".report-status")).toContainText("Dzięki");
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toContain("/apps/smarthome/reports?documentId=");
  const f = sent[0].fields;
  expect(f.opis.stringValue).toBe("Nie mogę zmienić nazwy kategorii");
  expect(f.status.stringValue).toBe("nowe");
  expect(Object.keys(f).sort()).toEqual(["bledy", "createdAt", "ekran", "gdzie", "opis", "status", "strona", "urzadzenie", "wersja"]);
  await expect(sheet.locator(".report-item")).toHaveCount(2);

  await sheet.getByRole("button", { name: "Zamknij" }).click();
  await expect(sheet).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("zgłoś błąd: miejsce w aplikacji i komunikat przy braku sieci", async ({ page }) => {
  await openApp(page);
  await page.route(/firestore\.googleapis\.com/, (r) => r.fulfill({ status: 503 }));
  await openFromMenu(page, "Zadania");
  await view(page, "todo").locator(".row", { hasText: "Dom" }).click();
  await page.evaluate(async () => (await import("./js/ui/report.js")).openReport());
  await expect(page.locator("#report-where")).toHaveValue("Zadania · Dom");
  await expect(page.locator(".report-list")).toContainText("chwilowo niedostępna");
  await page.fill("#report-text", "Coś nie działa");
  await page.click("#report-send");
  await expect(page.locator(".report-status")).toContainText("Nie udało się wysłać");
});
