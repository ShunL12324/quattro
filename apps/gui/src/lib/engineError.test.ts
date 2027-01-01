import i18n from "i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { engineErrorText } from "./engineError";

beforeEach(() => {
  vi.spyOn(i18n, "t").mockImplementation(((key: string, params?: object) =>
    params ? `${key} ${Object.values(params).join()}` : key) as never);
});
afterEach(() => vi.restoreAllMocks());

it("says the known reasons in the app's language and leaves the command as it is", () => {
  expect(engineErrorText("Not signed in. Run agy login in a terminal.")).toBe("settings:engines.signInWith agy login");
  expect(engineErrorText("Not logged in · Please run /login")).toBe("settings:engines.signInWith /login");
  expect(engineErrorText("codex: not logged in. Run `codex login` first.")).toBe(
    "settings:engines.signInWith codex login",
  );
  expect(engineErrorText("agy: Authentication required")).toBe("settings:engines.signedOut");
  expect(engineErrorText("starting codex (is it installed and on PATH?)")).toBe("settings:engines.notFound codex");
});

it("keeps any other text of the engine", () => {
  expect(engineErrorText("agy reported no model option")).toBe("agy reported no model option");
});
