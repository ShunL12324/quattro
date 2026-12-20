// Live states the seed cannot make without running an engine: one member mid-turn (with steps,
// changed files and tokens) and a failed turn's notice. They are laid over the throwaway daemon's
// real answers in the browser, so every other part of the data stays real.
const WORKING = "mira";
/** A finished turn laid under one member message: its run line and unfolded panel. */
const FINISHED = 9002;

const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

export function runningRun(group, member) {
  return {
    id: 9001,
    group_id: group.id,
    member_id: member.id,
    member: member.name,
    engine: member.engine,
    started_at: ago(95),
    ended_at: null,
    status: "running",
    error: null,
    log_path: "",
    steps: 12,
    files: [
      `${group.cwd.replace(/\\/g, "/")}/src/App.tsx`,
      `${group.cwd.replace(/\\/g, "/")}/src/features/library/LibraryTab.tsx`,
    ],
    tokens: { input: 23555, cache_read: 149760, cache_write: 4100, output: 867 },
    context: { used: 33762, size: 258400 },
    recent: [
      { kind: "read", target: "src/features/library/LibraryTab.tsx" },
      { kind: "search", target: "attachments" },
      { kind: "edit", target: "src/App.tsx" },
      { kind: "run", target: "pnpm check" },
    ],
  };
}

const VIDEO_MIME = { webm: "video/webm", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime" };

export async function install(page, { groupId }) {
  let group = null;
  let working = null;
  let finished = null;
  // Ensure video previews play cleanly even when the throwaway daemon binary predates #870.
  await page.route(
    (url) =>
      (url.pathname === `/api/groups/${groupId}/attachments` || url.pathname === `/api/groups/${groupId}/file`) &&
      /\.(webm|mp4|m4v|mov)$/i.test(url.searchParams.get("path") ?? url.searchParams.get("name") ?? ""),
    async (route) => {
      const res = await route.fetch();
      const headers = { ...res.headers() };
      if (!headers["content-type"]?.startsWith("video/")) {
        const target = route.request().url();
        const ext = /\.(webm|mp4|m4v|mov)\b/i.exec(decodeURIComponent(target))?.[1].toLowerCase() ?? "webm";
        headers["content-type"] = VIDEO_MIME[ext] ?? "video/webm";
        delete headers["content-disposition"];
      }
      await route.fulfill({ response: res, headers });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/groups/${groupId}` && url.searchParams.has("conversation"),
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      group = body.group;
      body.members = body.members.map((m) =>
        m.name === WORKING
          ? (working = { ...m, status: "working", waiting: null, action: { kind: "run", target: "pnpm check" } })
          : m,
      );
      // a member's message with an attachment ends a finished turn, so its run line and panel show
      const said = [...body.messages].reverse();
      const ended =
        said.find((m) => m.kind === "chat" && m.sender !== "boss" && m.attachments?.length) ??
        said.find((m) => m.kind === "chat" && m.sender !== "boss");
      if (ended) {
        ended.run_id = FINISHED;
        finished = ended.sender;
      }
      const last = body.messages.at(-1);
      body.messages.push({
        id: last.id + 1,
        group_id: groupId,
        sender: "system",
        text: "rex 这一轮失败了",
        mentions: [],
        kind: "system",
        reply_to: null,
        attachments: [],
        meta: {
          code: "turn_failed",
          params: {
            member: "rex",
            error: "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
          },
        },
        created_at: new Date().toISOString(),
      });
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/groups/${groupId}/runs` && url.searchParams.get("member") === WORKING,
    async (route) => {
      if (!group || !working) return route.fallback();
      await route.fulfill({ json: [runningRun(group, working)] });
    },
  );
  await page.route(
    (url) => url.pathname.endsWith(`/runs/${FINISHED}`),
    async (route) => {
      if (!group) return route.fallback();
      const member = { id: 0, name: finished ?? WORKING, engine: "claude" };
      const run = runningRun(group, member);
      await route.fulfill({
        json: {
          ...run,
          id: FINISHED,
          status: "ok",
          ended_at: new Date().toISOString(),
          steps: 1,
          recent: run.recent.slice(-1),
        },
      });
    },
  );
  return { working: WORKING };
}
