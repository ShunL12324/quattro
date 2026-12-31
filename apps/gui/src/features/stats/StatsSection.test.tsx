// @vitest-environment happy-dom
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "../../i18n/locales/en/common.json";
import enSettings from "../../i18n/locales/en/settings.json";
import type { Api, TokenStats } from "../../lib/api";
import { set } from "../../lib/store/state";
import { zeroUsage } from "./math";
import { getMockStats } from "./mockData";
import { StatsSection } from "./StatsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
  EngineMark: ({ id }: { id: string }) => <span data-engine-mark={id} />,
}));

const testI18n = createInstance();

beforeAll(async () => {
  await testI18n.use(initReactI18next).init({
    lng: "en",
    fallbackLng: "en",
    ns: ["settings", "common"],
    defaultNS: "settings",
    resources: { en: { settings: enSettings, common: enCommon } },
    interpolation: { escapeValue: false },
  });
});

describe("StatsSection", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    set({ api: null });
    vi.restoreAllMocks();
  });

  async function renderStats(data: TokenStats) {
    const tokenStats = vi.fn().mockResolvedValue(data);
    set({ api: { tokenStats } as unknown as Api });
    await act(async () => {
      root.render(
        <I18nextProvider i18n={testI18n}>
          <StatsSection />
        </I18nextProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('says "not reported" instead of 0 when no turn of an engine has a count, also with an active one, and distinguishes unknown model rows by engine', async () => {
    const base = getMockStats("7d");
    const data: TokenStats = {
      ...base,
      engines: base.engines.map((e) =>
        // Simulate an in-progress Antigravity turn: turns > unreported while total is 0.
        e.engine === "agy" ? { ...e, turns: 20, unreported: 19, total: zeroUsage() } : e,
      ),
      threads: [
        {
          ...base.threads[0],
          engines: [
            ...base.threads[0].engines.filter((e) => e.engine !== "agy"),
            { engine: "agy", total: zeroUsage() },
          ],
        },
        {
          group_id: 999,
          project_id: 1,
          project: "Atlas",
          title: "Antigravity only",
          closed: false,
          total: zeroUsage(),
          engines: [{ engine: "agy", total: zeroUsage() }],
          unreported: 0,
        },
      ],
    };

    await renderStats(data);

    // Engines section: Antigravity says "Not reported", never "0".
    const enginesSection = host.querySelector('section[aria-label="Engines"]');
    expect(enginesSection).not.toBeNull();
    const agyRow = Array.from(enginesSection!.querySelectorAll(".stats-bar-row")).find((row) =>
      row.textContent?.includes("Antigravity"),
    );
    expect(agyRow).toBeDefined();
    expect(agyRow!.querySelector(".stats-value")).toBeNull();
    expect(agyRow!.querySelector(".stats-unreported")?.textContent).toContain("Not reported");
    expect(agyRow!.textContent).not.toMatch(/\b0\b/);

    // Threads section: neither the mixed thread tooltip nor the Antigravity-only row says "Antigravity 0" or "0".
    const threadsSection = host.querySelector('section[aria-label="Threads"]');
    expect(threadsSection).not.toBeNull();
    const threadRows = Array.from(threadsSection!.querySelectorAll(".stats-thread-row"));
    const mixedTip = threadRows[0].getAttribute("aria-description") ?? "";
    expect(mixedTip).toContain("Antigravity: Not reported");
    expect(mixedTip).not.toContain("Antigravity 0");
    expect(threadRows[1].querySelector(".stats-value")).toBeNull();
    expect(threadRows[1].querySelector(".stats-unreported")?.textContent).toBe("Not reported");

    // Models section: the two unknown-model rows name their engine in words.
    const modelsSection = host.querySelector('section[aria-label="Models"]');
    expect(modelsSection).not.toBeNull();
    const unknownLabels = Array.from(modelsSection!.querySelectorAll(".stats-name.is-muted")).map((el) =>
      el.textContent?.trim(),
    );
    expect(unknownLabels.sort()).toEqual([
      "Antigravity · model unknown",
      "Claude Code · model unknown",
      "Codex · model unknown",
    ]);
  });

  it("shows Not reported in the hero when only an active turn exists in the range", async () => {
    const base = getMockStats("today");
    const data: TokenStats = {
      ...base,
      total: zeroUsage(),
      turns: 1,
      unreported: 0,
      engines: [
        {
          engine: "agy",
          total: zeroUsage(),
          turns: 1,
          unreported: 0,
          series: base.buckets.map(() => zeroUsage()),
        },
      ],
      models: [],
      threads: [
        {
          group_id: 999,
          project_id: 1,
          project: "Atlas",
          title: null,
          closed: false,
          total: zeroUsage(),
          engines: [{ engine: "agy", total: zeroUsage() }],
          unreported: 0,
        },
      ],
    };

    await renderStats(data);

    const hero = host.querySelector(".stats-hero");
    expect(hero?.textContent).toContain("Not reported");
    expect(hero?.textContent).not.toMatch(/\b0\b/);
    expect(host.querySelector(".stats-footnote")?.textContent).toContain("No token counts reported");
  });
});
