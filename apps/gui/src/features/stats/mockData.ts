// Deterministic, internally consistent made-up datasets for unit tests and visual scripts.
// NEVER imported by the production app bundle.
import {
  type EngineStats,
  type ModelStats,
  type StatsBucket,
  type StatsRange,
  type ThreadStats,
  type TokenStats,
  type Usage,
} from "../../lib/api";
import { addUsage, totalTokens, zeroUsage } from "./math";

export type StatsPreset = "much" | "little" | "empty" | "loading" | "error";

/** Fixed local anchor (2026-12-27 16:00 local) so every screenshot and test is reproducible. */
function localDate(year: number, month: number, day: number, hour = 0): Date {
  return new Date(year, month - 1, day, hour, 0, 0, 0);
}

const ANCHOR_Y = 2026;
const ANCHOR_M = 12;
const ANCHOR_D = 27;
const ANCHOR_H = 16;

function makeBuckets(range: StatsRange): { from: string; to: string; bucket: StatsBucket; buckets: string[] } {
  const toDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D, ANCHOR_H + 1);
  if (range === "today") {
    const fromDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D, 0);
    const buckets: string[] = [];
    for (let h = 0; h <= ANCHOR_H; h++) {
      buckets.push(localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D, h).toISOString());
    }
    return { from: fromDate.toISOString(), to: toDate.toISOString(), bucket: "hour", buckets };
  }
  if (range === "7d") {
    const fromDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 6, 0);
    const buckets: string[] = [];
    const totalHours = 6 * 24 + ANCHOR_H + 1;
    for (let i = 0; i < totalHours; i++) {
      const d = new Date(fromDate.getTime() + i * 3_600_000);
      buckets.push(d.toISOString());
    }
    return { from: fromDate.toISOString(), to: toDate.toISOString(), bucket: "hour", buckets };
  }
  if (range === "30d") {
    const fromDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 29, 0);
    const buckets: string[] = [];
    for (let i = 0; i < 30; i++) {
      const d = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 29 + i, 0);
      buckets.push(d.toISOString());
    }
    return { from: fromDate.toISOString(), to: toDate.toISOString(), bucket: "day", buckets };
  }
  // "all": 16 weeks (~112 days) — actually 16 weekly buckets for clear long-horizon wave
  const weeks = 16;
  const fromDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - (weeks - 1) * 7, 0);
  const buckets: string[] = [];
  for (let i = 0; i < weeks; i++) {
    const d = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - (weeks - 1) * 7 + i * 7, 0);
    buckets.push(d.toISOString());
  }
  return { from: fromDate.toISOString(), to: toDate.toISOString(), bucket: "week", buckets };
}

/** Deterministic pseudo-wave shape for an engine across M buckets. */
function makeUsage(newTotal: number, cacheRatio: number, writeShare: number, outShare: number): Usage {
  if (newTotal <= 0) return zeroUsage();
  const output = Math.round(newTotal * outShare);
  const cache_write = Math.round(newTotal * writeShare);
  const input = Math.max(0, newTotal - output - cache_write);
  const cache_read = Math.round(newTotal * cacheRatio);
  return { input, cache_read, cache_write, output };
}

function splitUsageByWeights(total: Usage, weights: number[]): Usage[] {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (sumW <= 0) return weights.map(() => zeroUsage());
  const parts: Usage[] = weights.map(() => zeroUsage());
  const fields: (keyof Usage)[] = ["input", "cache_read", "cache_write", "output"];
  for (const field of fields) {
    let rem = total[field];
    for (let i = 0; i < weights.length; i++) {
      const share = i === weights.length - 1 ? rem : Math.round((total[field] * weights[i]) / sumW);
      const clamped = Math.max(0, Math.min(rem, share));
      parts[i][field] = clamped;
      rem -= clamped;
    }
  }
  return parts;
}

interface MockThreadDef {
  group_id: number;
  project_id: number;
  project: string;
  title: string | null;
  closed: boolean;
  cw: number;
  xw: number;
  unreported: number;
}

const MUCH_TURN_COUNTS: Record<
  StatsRange,
  { claude: number; claudeUn: number; codex: number; agy: number; agyUn: number }
> = {
  today: { claude: 24, claudeUn: 0, codex: 13, agy: 5, agyUn: 0 },
  "7d": { claude: 148, claudeUn: 2, codex: 82, agy: 19, agyUn: 1 },
  "30d": { claude: 584, claudeUn: 7, codex: 312, agy: 64, agyUn: 3 },
  all: { claude: 1940, claudeUn: 18, codex: 1020, agy: 214, agyUn: 41 },
};

// 11 fictional threads across 4 fictional projects (two Headquarters to show why project name matters)
const MUCH_THREAD_DEFS: readonly MockThreadDef[] = [
  {
    group_id: 101,
    project_id: 1,
    project: "Atlas",
    title: "Checkout flow redesign",
    closed: false,
    cw: 24,
    xw: 18,
    unreported: 2,
  },
  { group_id: 102, project_id: 1, project: "Atlas", title: null, closed: false, cw: 18, xw: 9, unreported: 3 },
  {
    group_id: 201,
    project_id: 2,
    project: "Harbor",
    title: "Search ranking & filters",
    closed: false,
    cw: 14,
    xw: 19,
    unreported: 1,
  },
  { group_id: 202, project_id: 2, project: "Harbor", title: null, closed: false, cw: 11, xw: 8, unreported: 2 },
  {
    group_id: 301,
    project_id: 3,
    project: "Loom",
    title: "Dark theme color contrast",
    closed: true,
    cw: 9,
    xw: 11,
    unreported: 0,
  },
  {
    group_id: 103,
    project_id: 1,
    project: "Atlas",
    title: "CSV import & validation",
    closed: false,
    cw: 7,
    xw: 10,
    unreported: 2,
  },
  {
    group_id: 401,
    project_id: 4,
    project: "Kite",
    title: "Offline sync queue",
    closed: false,
    cw: 6,
    xw: 9,
    unreported: 1,
  },
  {
    group_id: 203,
    project_id: 2,
    project: "Harbor",
    title: "Keyboard shortcuts audit",
    closed: true,
    cw: 4,
    xw: 6,
    unreported: 0,
  },
  {
    group_id: 302,
    project_id: 3,
    project: "Loom",
    title: "Onboarding copy pass",
    closed: true,
    cw: 3,
    xw: 4,
    unreported: 0,
  },
  {
    group_id: 402,
    project_id: 4,
    project: "Kite",
    title: "Release notes automation",
    closed: false,
    cw: 2,
    xw: 4,
    unreported: 1,
  },
  {
    group_id: 104,
    project_id: 1,
    project: "Atlas",
    title: "Mobile drawer polish",
    closed: false,
    cw: 2,
    xw: 2,
    unreported: 7,
  },
];

function muchBucketAmounts(range: StatsRange, i: number, n: number): [number, number] {
  if (range === "today") {
    // Quiet pre-dawn, morning ramp, midday dip, afternoon surge
    const hour = i;
    const morning = Math.exp(-Math.pow((hour - 10) / 2.2, 2));
    const afternoon = Math.exp(-Math.pow((hour - 14.5) / 2.0, 2));
    const late = hour >= 15 ? 0.55 : 0;
    const quiet = hour < 7 ? 0 : 1;
    const claude = Math.round(quiet * (74_000 * morning + 108_000 * afternoon + 26_000 * late));
    const codex = Math.round(quiet * (38_000 * Math.exp(-Math.pow((hour - 11) / 2.0, 2)) + 58_000 * afternoon));
    return [claude, codex];
  }
  if (range === "7d") {
    const day = Math.floor(i / 24);
    const hour = i % 24;
    const awake = hour >= 8 && hour <= 22 ? 1 : hour === 7 || hour === 23 ? 0.25 : 0;
    const dayPulse = [0.62, 0.95, 1.15, 0.72, 1.32, 0.85, 1.05][day] ?? 0.9;
    const diurnal = 0.35 + 0.65 * Math.sin(((hour - 7) / 16) * Math.PI);
    const burst = Math.sin(i * 0.43) * 0.22 + 1;
    const claude = awake > 0 ? Math.max(0, Math.round(38_000 * awake * dayPulse * diurnal * burst)) : 0;
    const codexWave = Math.cos(i * 0.29 - 1.1) * 0.35 + 0.65;
    const codex = awake > 0 ? Math.max(0, Math.round(21_000 * awake * dayPulse * diurnal * codexWave)) : 0;
    return [claude, codex];
  }
  if (range === "30d") {
    const weekend = i % 7 === 5 || i % 7 === 6 ? 0.42 : 1;
    const trend = 0.55 + (i / n) * 0.75;
    const waveA = 0.65 + 0.35 * Math.sin(i * 0.52 + 0.4);
    const waveB = 0.5 + 0.5 * Math.sin(i * 0.37 - 1.2);
    return [Math.round(520_000 * weekend * trend * waveA), Math.round(290_000 * weekend * trend * waveB)];
  }
  // 16 weeks: steady growth with two sprint peaks
  const growth = 0.32 + (i / (n - 1)) * 0.95;
  const sprint = 1 + 0.42 * Math.exp(-Math.pow((i - 6) / 1.8, 2)) + 0.5 * Math.exp(-Math.pow((i - 13) / 1.9, 2));
  return [Math.round(2_400_000 * growth * sprint), Math.round(1_280_000 * growth * (0.7 + 0.35 * Math.sin(i * 0.65)))];
}

function buildMuchSeries(range: StatsRange, n: number) {
  const claudeSeries = new Array<Usage>(n);
  const codexSeries = new Array<Usage>(n);
  const agySeries = new Array<Usage>(n);
  for (let i = 0; i < n; i++) {
    const [claudeAmt, codexAmt] = muchBucketAmounts(range, i, n);
    claudeSeries[i] = makeUsage(claudeAmt, 8.4, 0.54, 0.24);
    codexSeries[i] = makeUsage(codexAmt, 3.6, 0.22, 0.34);
    agySeries[i] = makeUsage(Math.round(claudeAmt * 0.22), 5.1, 0, 0.08);
  }
  return {
    claudeSeries,
    codexSeries,
    agySeries,
    claudeTotal: claudeSeries.reduce(addUsage, zeroUsage()),
    codexTotal: codexSeries.reduce(addUsage, zeroUsage()),
    agyTotal: agySeries.reduce(addUsage, zeroUsage()),
  };
}

function buildMuchModels(
  claudeTotal: Usage,
  codexTotal: Usage,
  agyTotal: Usage,
  hasMissingModels: boolean,
): ModelStats[] {
  const claudeModelParts = hasMissingModels
    ? splitUsageByWeights(claudeTotal, [0.54, 0.29, 0.17])
    : splitUsageByWeights(claudeTotal, [0.64, 0.36]);
  const codexModelParts = hasMissingModels
    ? splitUsageByWeights(codexTotal, [0.58, 0.28, 0.14])
    : splitUsageByWeights(codexTotal, [0.68, 0.32]);

  const agyModelParts = splitUsageByWeights(agyTotal, hasMissingModels ? [0.3, 0.7] : [1]);

  return [
    { engine: "claude", model: "claude-opus-4-6", total: claudeModelParts[0] },
    { engine: "claude", model: "claude-sonnet-4-6", total: claudeModelParts[1] },
    ...(hasMissingModels ? [{ engine: "claude", model: null, total: claudeModelParts[2] }] : []),
    { engine: "codex", model: "gpt-5.4", total: codexModelParts[0] },
    { engine: "codex", model: "gpt-5.4-mini", total: codexModelParts[1] },
    ...(hasMissingModels ? [{ engine: "codex", model: null, total: codexModelParts[2] }] : []),
    { engine: "agy", model: "gemini-3.1-pro-high", total: agyModelParts[0] },
    ...(hasMissingModels ? [{ engine: "agy", model: null, total: agyModelParts[1] }] : []),
  ].sort((a, b) => totalTokens(b.total) - totalTokens(a.total));
}

function buildMuchThreads(range: StatsRange, claudeTotal: Usage, codexTotal: Usage, agyTotal: Usage): ThreadStats[] {
  const claudeShares = splitUsageByWeights(
    claudeTotal,
    MUCH_THREAD_DEFS.map((d) => d.cw),
  );
  const codexShares = splitUsageByWeights(
    codexTotal,
    MUCH_THREAD_DEFS.map((d) => d.xw),
  );

  // (Antigravity worked in every second thread)
  const agyShares = splitUsageByWeights(
    agyTotal,
    MUCH_THREAD_DEFS.map((d, i) => (i % 2 === 0 ? d.xw : 0)),
  );

  return MUCH_THREAD_DEFS.map((d, i) => {
    const c = claudeShares[i];
    const x = codexShares[i];
    const g = agyShares[i];
    const sum = addUsage(addUsage(c, x), g);
    const tEngines = [
      ...(totalTokens(c) > 0 ? [{ engine: "claude", total: c }] : []),
      ...(totalTokens(x) > 0 ? [{ engine: "codex", total: x }] : []),
      ...(totalTokens(g) > 0 ? [{ engine: "agy", total: g }] : []),
    ].sort((a, b) => totalTokens(b.total) - totalTokens(a.total));
    return {
      group_id: d.group_id,
      project_id: d.project_id,
      project: d.project,
      title: d.title,
      closed: d.closed,
      total: sum,
      engines: tEngines,
      unreported: range === "today" ? Math.min(d.unreported, 1) : d.unreported,
    };
  }).sort((a, b) => totalTokens(b.total) - totalTokens(a.total));
}

function buildMuch(range: StatsRange): TokenStats {
  const { from, to, bucket, buckets } = makeBuckets(range);
  const { claudeSeries, codexSeries, agySeries, claudeTotal, codexTotal, agyTotal } = buildMuchSeries(
    range,
    buckets.length,
  );
  const tc = MUCH_TURN_COUNTS[range];

  const engines: EngineStats[] = [
    { engine: "claude", total: claudeTotal, turns: tc.claude, unreported: tc.claudeUn, series: claudeSeries },
    { engine: "codex", total: codexTotal, turns: tc.codex, unreported: 0, series: codexSeries },
    { engine: "agy", total: agyTotal, turns: tc.agy, unreported: tc.agyUn, series: agySeries },
  ].sort((a, b) => totalTokens(b.total) - totalTokens(a.total));

  const total = engines.reduce((acc, e) => addUsage(acc, e.total), zeroUsage());
  const turns = engines.reduce((acc, e) => acc + e.turns, 0);
  const unreported = engines.reduce((acc, e) => acc + e.unreported, 0);

  // Models counted since Dec 23 (so 7d, 30d, all show "Model not kept" + models_since footnote, while today is clean)
  const modelsSinceDate = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 4, 0);
  const hasMissingModels = Date.parse(from) < modelsSinceDate.getTime();
  const models = buildMuchModels(claudeTotal, codexTotal, agyTotal, hasMissingModels);
  const threads = buildMuchThreads(range, claudeTotal, codexTotal, agyTotal);
  const first = localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 105, 9).toISOString();

  return {
    range,
    from,
    to,
    bucket,
    total,
    turns,
    unreported,
    buckets,
    engines,
    models,
    threads,
    first,
    models_since: modelsSinceDate.toISOString(),
  };
}

function buildLittle(range: StatsRange): TokenStats {
  const { from, to, bucket, buckets } = makeBuckets(range);
  const n = buckets.length;
  const series: Usage[] = Array.from({ length: n }, () => zeroUsage());

  // Two small quiet bursts of activity
  const peakA = Math.max(0, Math.floor(n * 0.58));
  const peakB = Math.max(0, n - 2);
  series[peakA] = makeUsage(range === "today" ? 18_400 : 42_600, 5.2, 0.42, 0.28);
  if (peakB !== peakA) {
    series[peakB] = makeUsage(range === "today" ? 11_200 : 28_900, 4.8, 0.38, 0.31);
  }
  const claudeTotal = series.reduce(addUsage, zeroUsage());
  const turns = range === "today" ? 3 : 6;
  const threadShares = splitUsageByWeights(claudeTotal, [0.64, 0.36]);

  return {
    range,
    from,
    to,
    bucket,
    total: claudeTotal,
    turns,
    unreported: 0,
    buckets,
    engines: [{ engine: "claude", total: claudeTotal, turns, unreported: 0, series }],
    models: [{ engine: "claude", model: "claude-sonnet-4-6", total: claudeTotal }],
    threads: [
      {
        group_id: 501,
        project_id: 5,
        project: "Harbor",
        title: "First prototype",
        closed: false,
        total: threadShares[0],
        engines: [{ engine: "claude", total: threadShares[0] }],
        unreported: 0,
      },
      {
        group_id: 500,
        project_id: 5,
        project: "Harbor",
        title: null,
        closed: false,
        total: threadShares[1],
        engines: [{ engine: "claude", total: threadShares[1] }],
        unreported: 0,
      },
    ],
    first: localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 2, 11).toISOString(),
    models_since: localDate(ANCHOR_Y, ANCHOR_M, ANCHOR_D - 30, 0).toISOString(),
  };
}

function buildEmpty(range: StatsRange): TokenStats {
  const { from, to, bucket, buckets } = makeBuckets(range);
  return {
    range,
    from,
    to,
    bucket,
    total: zeroUsage(),
    turns: 0,
    unreported: 0,
    buckets,
    engines: [],
    models: [],
    threads: [],
    first: null,
    models_since: null,
  };
}

export function getMockStats(range: StatsRange, preset: StatsPreset = "much"): TokenStats {
  if (preset === "little") return buildLittle(range);
  if (preset === "empty") return buildEmpty(range);
  return buildMuch(range);
}
