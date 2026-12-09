import { test, expect } from "@playwright/test";
import { openApp, resetDb, dumpDb, openFromMenu, view, DB, login } from "./helpers.js";

const GROUP = {
  users: { "uid-ja": { group: "g1" } },
  groups: { g1: {
    info: { name: "Dom", owner: "uid-ja", invite: "abc", createdAt: 1 },
    members: { "uid-ja": "abc", "uid-ona": "abc" },
    profiles: { "uid-ja": { name: "Ja", email: "ja@example.com", ntfyTopic: "dashboard-ja", notify: { todo: true } }, "uid-ona": { name: "Ola", ntfyTopic: "dashboard-ona" } },
    data: { todo_lists: [{ id: "dom", name: "Dom", tasks: [
      { id: "t1", text: "Odebrać paczkę", done: false },
      { id: "t2", text: "Kupić karmę", done: false, remind: { from: "2026-11-01", by: "uid-ona" } },
    ] }] },
  } },
};

test("zadania: dzwonek przy dodawaniu i przy pozycji, godzina w ustawieniach", async ({ page, request }) => {
  await resetDb(request, GROUP);
  await request.post(DB + "/__auth?mode=peruser&owner=uid-ja");
  await page.route(/ntfy\.sh/, (r) => r.fulfill({ json: { id: "x" } }));
  await openApp(page, { expectStatus: "auth" });
  await login(page, "ja@example.com");
  await expect(page.locator("#sync")).toHaveAttribute("data-status", "live");
  await openFromMenu(page, "Zadania");
  const v = view(page, "todo");
  await expect(page.locator("#todo-remind")).toBeHidden(); // na liscie list dzwonka nie ma
  await v.locator('[data-list-id="dom"]').click();

  // cudze przypomnienie widac z imieniem
  await expect(v.locator('[data-task-id="t2"] .remind-sub')).toHaveText("Przypomina Ola codziennie");

  // nowa pozycja z dzwonkiem od wybranego dnia
  await page.click("#todo-remind");
  await expect(page.locator("#todo-remind")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#todo-remind-from")).toHaveValue("2026-11-11"); // jutro (zegar testow: 10.11)
  await page.fill("#todo-remind-from", "2026-11-13");
  await page.fill("#todo-input", "Zapłacić rachunek");
  await page.keyboard.press("Enter");
  await expect(page.locator("#todo-remind")).toHaveAttribute("aria-pressed", "false"); // kolejna pozycja juz bez dzwonka
  await expect(v.locator(".task", { hasText: "Zapłacić rachunek" }).locator(".remind-sub")).toContainText("Przypomina Tobie codziennie od");
  await expect.poll(async () => (await dumpDb(request)).groups.g1.data.todo_lists[0].tasks.find((t) => t.text === "Zapłacić rachunek")?.remind)
    .toEqual({ from: "2026-11-13", by: "uid-ja" });

  // wlaczenie i wylaczenie dzwonka przy istniejacej pozycji
  const paczka = v.locator('[data-task-id="t1"]');
  await paczka.getByRole("button", { name: "Przypominaj codziennie" }).click();
  await expect(paczka.locator(".remind-sub")).toHaveText("Przypomina Tobie codziennie od jutra");
  await expect.poll(async () => (await dumpDb(request)).groups.g1.data.todo_lists[0].tasks.find((t) => t.id === "t1")?.remind).toEqual({ from: "2026-11-11", by: "uid-ja" });
  await paczka.getByRole("button", { name: "Wyłącz przypomnienie" }).click();
  await expect(paczka.locator(".remind-sub")).toHaveCount(0);

  // odhaczone: bez napisu (skrypt i tak pomija zrobione)
  await v.locator('[data-task-id="t2"]').getByRole("button", { name: "Odhacz" }).click();
  await expect(v.locator('[data-task-id="t2"] .remind-sub')).toHaveCount(0);

  // godzina przypomnien
  await page.locator('#tabbar [data-tab="home"]').click();
  await page.locator("#sync").click();
  await page.selectOption("#remind-hour", "7");
  await expect.poll(async () => (await dumpDb(request)).groups.g1.profiles["uid-ja"].remindHour).toBe(7);
  await page.locator("#remind-on").uncheck();
  await expect.poll(async () => (await dumpDb(request)).groups.g1.profiles["uid-ja"].notify.remind).toBe(false);
});

test("bez grupy dzwonka nie ma", async ({ page, request }) => {
  await resetDb(request, { todo_lists: [{ id: "dom", name: "Dom", tasks: [{ id: "t1", text: "A", done: false }] }] });
  await openApp(page);
  await openFromMenu(page, "Zadania");
  await view(page, "todo").locator('[data-list-id="dom"]').click();
  await expect(page.locator("#todo-remind")).toBeHidden();
  await expect(view(page, "todo").locator(".remind-btn")).toHaveCount(0);
});
