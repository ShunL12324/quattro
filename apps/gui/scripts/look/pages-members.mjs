// The screens of members, engines and usage in every state (shoot.mjs takes them with scenes.mjs). What the stand-in
// does not know (an engine that is missing, a used-up allowance, a long history) is answered here, scene by scene.

const at = (w, selector, hasText) => w.page.locator(`${selector}:visible`, hasText && { hasText }).first();

/** In the page: other answers for some requests, by "METHOD /path" (GET is left out). A string beginning with "!" is an error. */
function answers(list) {
  const before = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)), location.href);
    const method = init?.method && init.method !== "GET" ? `${init.method} ` : "";
    const key = method + url.pathname.replace(/^\/api/, "");
    if (url.origin === location.origin || !(key in list)) return before(input, init);
    const said = list[key];
    if (said === "never") return new Promise(() => {});
    const wrong = typeof said === "string" && said.startsWith("!");
    return new Response(JSON.stringify(wrong ? { error: said.slice(1) } : said), {
      status: wrong ? 500 : 200,
      headers: { "content-type": "application/json" },
    });
  };
}
const give = (w, list) => w.page.evaluate(answers, list);

const NOW = Date.parse("2026-01-15T10:01:00");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();

async function member(w, name) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await w.click(toggle);
    await w.run(0.6);
  }
  await w.click(at(w, ".team-surface .member-summary", name));
  await w.run(0.8);
}
async function recruit(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await w.click(toggle);
    await w.run(0.6);
  }
  await w.click(at(w, ".team-surface .view-head .tool"));
  await w.run(0.8);
}

/** Runs of one member, newest first: many, and some that went wrong. */
const HISTORY = Array.from({ length: 20 }, (_, i) => ({
  id: 900 - i,
  group_id: 2,
  member_id: 8,
  member: "Dawei",
  engine: "agy",
  log_path: "",
  files: [],
  started_at: ago(40 + i * 190 + 7),
  ended_at: ago(40 + i * 190),
  status: i === 0 || i === 6 ? "failed" : i === 3 ? "stopped" : "ok",
  error:
    i === 0
      ? "Sign-in for Antigravity has expired"
      : i === 6
        ? "The connection to the mail server was closed before the answer was complete; nothing was sent"
        : null,
  steps: [4, 210, 36, 9, 58, 1, 12][i % 7],
  tokens: { input: 21_000, cache_read: 310_000 * (i % 7), cache_write: 14_000, output: 9_400 },
  context: { used: 108_000, size: 200_000 },
  card_id: null,
}));

const ENGINES = [
  { id: "claude", available: true, missing: false, error: null },
  { id: "codex", available: false, missing: true, error: null },
  { id: "agy", available: false, missing: false, error: "Not signed in. Run agy login in a terminal." },
];
const LAUNCH = {
  config: {
    executable: "C:/tools/claude-work.cmd",
    args: ["--verbose"],
    env: [
      { key: "HTTPS_PROXY", value: "http://127.0.0.1:7890" },
      { key: "API_KEY", value: null, secret: true },
    ],
  },
  preview: {
    argv: [
      { value: "C:/tools/claude-work.cmd", from: "user", required: false },
      { value: "--bg", from: "quattro", required: true },
      { value: "--permission-mode", from: "quattro", required: true },
      { value: "bypassPermissions", from: "quattro", required: true },
      { value: "<message>", from: "placeholder", required: false },
      { value: "--verbose", from: "user", required: false },
    ],
    env: [
      { key: "HTTPS_PROXY", value: "http://127.0.0.1:7890", masked: false, from: "user" },
      { key: "API_KEY", value: "•••", masked: true, from: "user" },
      {
        key: "PATH",
        value: "C:/Windows/system32;C:/Windows;C:/Program Files/Git/cmd;C:/tools",
        masked: false,
        from: "daemon",
      },
    ],
    cwd: "C:/work/shop",
    resolved: "C:/tools/claude-work.cmd",
    shell: null,
    notes: [
      { code: "launch_note_claude_model", params: {}, text: "" },
      { code: "launch_note_claude_env", params: {}, text: "" },
    ],
  },
};
const PLAIN = {
  config: { executable: null, args: [], env: [] },
  preview: {
    ...LAUNCH.preview,
    argv: [
      { value: "codex", from: "quattro", required: true },
      { value: "app-server", from: "quattro", required: true },
    ],
    env: [],
    resolved: null,
    searched: ["C:/Windows/system32", "C:/Windows", "C:/Program Files/Git/cmd"],
    notes: [],
  },
};
const USAGE = {
  path: "C:/Users/me/.quattro/settings.json",
  exists: true,
  scripts: { claude: { script: ["C:/Users/me/.quattro/usage-claude.ps1"], every: 300 } },
  error: null,
  guide:
    '# A usage script\n\nPrint one line of JSON:\n\n```json\n{ "windows": [{ "window": "5h", "used_pct": 40 }] }\n```\n',
};
const limit = (window, used_pct, hours, more) => ({
  group: null,
  window,
  used_pct,
  resets_at: new Date(NOW + hours * 3_600_000).toISOString(),
  ...more,
});
const quota = (engine, windows, more) => ({
  engine,
  plan: null,
  credits: null,
  windows,
  limited: false,
  limited_until: null,
  observed_at: ago(2),
  ...more,
});
/** A little used by a script; much, with groups; used up. */
const QUOTAS = [
  quota("claude", [limit("5h", 34, 2.4), limit("weekly", 12, 90)], { script: true, plan: "max" }),
  quota("codex", [limit("5h", 100, 1.2), limit("weekly", 86, 60)], {
    limited: true,
    limited_until: new Date(NOW + 1.2 * 3_600_000).toISOString(),
    plan: "pro",
    credits: 120,
  }),
  quota("agy", [
    limit("weekly", 8, 100, { group: "Gemini Models" }),
    limit("weekly", 91, 100, { group: "Claude and GPT Models" }),
  ]),
];
const FAILED = [
  quota("claude", [], {
    script: true,
    error: { code: null, params: {}, error: "usage-claude.ps1 ended with code 1:\nThe term 'jq' is not recognized." },
  }),
];

async function engines(w, { list = [], quotas = [], usage = USAGE } = {}) {
  await give(w, {
    "/engines": list.length ? list : ["claude", "codex", "agy"].map((id) => ({ ...ENGINES[0], id })),
    "/usage": usage,
    "/engines/claude/launch": LAUNCH,
    "/engines/claude/launch/preview": LAUNCH,
    "POST /engines/claude/launch/preview": LAUNCH,
    "/engines/codex/launch": PLAIN,
    "POST /engines/codex/launch/preview": PLAIN,
    "PUT /engines/claude/launch": { ...LAUNCH, version: "2.4.1 (Claude Code)", available: true },
  });
  for (const snapshot of quotas)
    await w.page.evaluate((s) => window.look.send({ kind: "quota", snapshot: s }), snapshot);
  await w.click(at(w, ".rail [aria-label=Settings]"));
  await w.run(0.5);
  await w.click(at(w, ".settings-nav button", "Engines"));
  await w.run(0.5);
}
const setup = (w) => w.click(at(w, ".profile-setup-head"));

export const MEMBER_SCREENS = [
  { name: "member at work", go: (w) => member(w, "Mei") },
  { name: "member resting", go: (w) => member(w, "Fang") },
  { name: "member asking", go: (w) => member(w, "Xiaoyu") },
  { name: "member failed", go: (w) => member(w, "Dawei") },
  { name: "member lead", go: (w) => member(w, "Lin") },
  {
    name: "member usage unfolded",
    async go(w) {
      await member(w, "Mei");
      await w.click(at(w, "dialog[open] button", "Usage"));
    },
  },
  {
    name: "member long history",
    async go(w) {
      await give(w, { "/groups/2/runs": HISTORY });
      await member(w, "Dawei");
      await w.page.mouse.wheel(0, 900);
    },
  },
  {
    name: "member new",
    async go(w) {
      await give(w, { "/groups/2/runs": [] });
      await member(w, "Tao");
    },
  },
  {
    name: "member runs unreadable",
    async go(w) {
      await give(w, { "/groups/2/runs": "!disk I/O error" });
      await member(w, "Tao");
    },
  },
  {
    name: "member setup",
    async go(w) {
      await member(w, "Fang");
      await setup(w);
      await w.run(0.5);
      await w.page.mouse.wheel(0, 900);
    },
  },
  {
    name: "member figures",
    async go(w) {
      await member(w, "Fang");
      await setup(w);
      await w.run(0.5);
      await w.click(at(w, "dialog[open] .profile button[aria-haspopup], dialog[open] .profile [aria-label*=igure]"));
    },
  },
  { name: "recruit empty", go: recruit },
  {
    name: "recruit engine missing",
    async go(w) {
      await give(w, { "/engines": ENGINES });
      await recruit(w);
      await w.click(w.page.locator("dialog[open] .select-trigger").first());
    },
  },
  {
    name: "recruit name taken",
    async go(w) {
      await recruit(w);
      await w.click(w.page.locator("dialog[open] input").first());
      await w.page.keyboard.press("Control+a");
      await w.page.keyboard.type("mei");
      await w.run(0.6);
    },
  },
  {
    name: "recruit figures",
    async go(w) {
      await recruit(w);
      await w.click(at(w, "dialog[open] button:has(.av)"));
    },
  },
  {
    name: "recruit models fail",
    async go(w) {
      await give(w, { "/engines/claude/models": "!claude: command timed out" });
      await recruit(w);
    },
  },
  { name: "engines found", go: (w) => engines(w) },
  { name: "engines troubles", go: (w) => engines(w, { list: ENGINES }) },
  { name: "engines allowances", go: (w) => engines(w, { quotas: QUOTAS }) },
  { name: "engines script failed", go: (w) => engines(w, { quotas: FAILED }) },
  {
    name: "engines checking",
    async go(w) {
      await give(w, { "/engines": "never" });
      await w.click(at(w, ".rail [aria-label=Settings]"));
      await w.run(0.5);
      await w.click(at(w, ".settings-nav button", "Engines"));
    },
  },
  {
    name: "engine own command",
    async go(w) {
      await engines(w, { quotas: QUOTAS });
      await w.click(at(w, ".engine-check button", "Launch command"));
    },
  },
  {
    name: "engine command not found",
    async go(w) {
      await engines(w, { list: ENGINES });
      await w.click(w.page.locator(".engine-check button", { hasText: "Launch command" }).nth(1));
    },
  },
  {
    name: "engine usage script",
    async go(w) {
      await engines(w, { quotas: QUOTAS });
      await w.click(at(w, ".engine-check button", "Usage script"));
    },
  },
];
