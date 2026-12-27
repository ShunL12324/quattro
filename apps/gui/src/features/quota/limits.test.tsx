// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { QuotaSnapshot } from "../../lib/api";
import { getState } from "../../lib/store";
import { resetText } from "./limits";
import { QuotaBars, QuotaChip } from "./Quota";

const { fmtKey } = vi.hoisted(() => ({
  fmtKey: (key: string, opts?: Record<string, unknown>) =>
    opts && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: fmtKey }) }));
vi.mock("../../i18n", () => ({
  default: { t: fmtKey },
  currentLocale: () => "en-US",
}));
vi.mock("../../design", () => ({ Icon: () => null }));

describe("resetText (G13)", () => {
  const now = new Date(2026, 11, 27, 15, 0, 0).getTime();

  it("returns null for past, current, or invalid timestamps", () => {
    expect(resetText(new Date(2026, 11, 27, 14, 59, 0).toISOString(), now)).toBeNull();
    expect(resetText(new Date(2026, 11, 27, 15, 0, 0).toISOString(), now)).toBeNull();
    // Same day-of-month in an earlier month must not format as today's clock time.
    expect(resetText(new Date(2026, 10, 27, 14, 0, 0).toISOString(), now)).toBeNull();
    expect(resetText("not-a-date", now)).toBeNull();
  });

  it("formats future timestamps by same local day, within 6 days, and later", () => {
    const laterToday = new Date(2026, 11, 27, 22, 30, 0).toISOString();
    expect(resetText(laterToday, now)).toBe("22:30");

    const inTwoDays = new Date(2026, 11, 29, 8, 0, 0).toISOString();
    expect(resetText(inTwoDays, now)).toContain("08:00");
    expect(resetText(inTwoDays, now)).not.toBe("08:00");

    // Same day-of-month next month must include the date, not just the clock time.
    const nextMonthSameDay = new Date(2027, 0, 27, 10, 15, 0).toISOString();
    expect(resetText(nextMonthSameDay, now)).toContain("10:15");
    expect(resetText(nextMonthSameDay, now)).not.toBe("10:15");
  });
});

describe("QuotaBars and QuotaChip with expired resets (G13)", () => {
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 27, 15, 0, 0));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("omits expired resets_at and limited_until instead of showing them as upcoming", () => {
    const past = new Date(2026, 10, 27, 14, 0, 0).toISOString();
    const limitedSnap: QuotaSnapshot = {
      engine: "codex",
      observed_at: new Date(2026, 11, 27, 14, 55, 0).toISOString(),
      plan: null,
      credits: null,
      limited: true,
      limited_until: past,
      windows: [{ group: null, window: "5h", used_pct: 95, resets_at: past }],
    };

    act(() => {
      root.render(<QuotaBars snapshot={limitedSnap} />);
    });
    expect(host.querySelector(".quota-reset")?.textContent).toBe("");
    expect(host.querySelector(".quota-limited")?.textContent).toBe("quota.limited");

    Object.assign(getState(), { quota: { codex: limitedSnap } });
    act(() => {
      root.render(<QuotaChip />);
    });
    expect(host.querySelector<HTMLButtonElement>(".quota-chip")!.getAttribute("aria-description")).toBe(
      'settings:quota.chipLimited:{"engine":"Codex"}',
    );

    // Near-limit (not limited) chip with an expired resets_at falls back to chipNoReset.
    const nearSnap: QuotaSnapshot = { ...limitedSnap, limited: false, limited_until: null };
    Object.assign(getState(), { quota: { codex: nearSnap } });
    act(() => {
      root.render(<QuotaChip />);
    });
    expect(host.querySelector<HTMLButtonElement>(".quota-chip")!.getAttribute("aria-description")).toBe(
      'settings:quota.chipNoReset:{"engine":"Codex","pct":95}',
    );
  });
});
