// Screens for #card-1302: App Settings, Remote, Project Settings, New Project, First Start & Launch.
// Every selector is locale-independent so scenes work in both `en` and `zh-CN`.

const at = (w, selector) => w.page.locator(`${selector}:visible`).first();

async function openPanel(w) {
  const toggle = at(w, ".dock-toggle");
  if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await w.click(toggle);
    await w.run(0.6);
  }
}

async function openSettings(w, index = 0) {
  await w.page.keyboard.press("Control+,");
  await w.run(0.5);
  if (index > 0) {
    await w.click(w.page.locator(".settings-nav button").nth(index));
    await w.run(0.4);
  }
}

/** Reload the app with an extra fetch/EventSource/Tauri stand-in layered cleanly on top of standin.js. */
async function reloadWith(w, fn, arg) {
  await w.page.addInitScript(fn, arg);
  await w.page.reload();
  await w.run(1.2);
}

/** A crisp synthetic QR SVG (no external data, no secrets). */
const DUMMY_QR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" shape-rendering="crispEdges">
<rect width="21" height="21" fill="#fff"/>
<path fill="#111" d="M1,1h7v7h-7zM2,2v5h5v-5zM3,3h3v3h-3zM13,1h7v7h-7zM14,2v5h5v-5zM15,3h3v3h-3zM1,13h7v7h-7zM2,14v5h5v-5zM3,15h3v3h-3zM9,2h2v1h-2zM10,4h2v2h-2zM9,7h1v2h-1zM11,9h3v2h-3zM9,11h2v3h-2zM13,11h2v1h-2zM16,10h3v2h-3zM12,14h2v2h-2zM15,13h2v3h-2zM18,14h2v2h-2zM10,16h3v2h-3zM14,17h2v2h-2zM17,17h3v3h-3z"/>
</svg>`;

const REMOTE_HOST_ACTIVE = {
  enabled: true,
  port: 47822,
  addresses: ["192.168.1.24:47822", "10.0.0.18:47822"],
  name: "Studio Desktop",
  invite: { code: "7K3M-9P2R-4X8Q", expires_at: "2026-01-15T10:06:00.000Z" },
  requests: [
    {
      id: 91,
      name: "Alex's MacBook",
      os: "macos",
      address: "192.168.1.42",
      at: "2026-01-15T10:00:45.000Z",
    },
  ],
  devices: [
    {
      id: 11,
      name: "Work Laptop",
      os: "windows",
      paired_at: "2026-01-10T09:00:00.000Z",
      last_seen: "2026-01-15T10:00:50.000Z",
      online: true,
    },
    {
      id: 12,
      name: "MacBook Air",
      os: "macos",
      paired_at: "2026-01-08T14:20:00.000Z",
      last_seen: "2026-01-14T22:15:00.000Z",
      online: false,
    },
  ],
};

const REMOTE_HOSTS_LIST = [
  {
    id: 21,
    name: "Build Server",
    address: "192.168.1.50:47822",
    state: "online",
    since: "2026-01-15T09:30:00.000Z",
    error: null,
  },
  {
    id: 22,
    name: "Mac Studio",
    address: "192.168.1.63:47822",
    state: "waiting_approval",
    since: "2026-01-15T10:00:40.000Z",
    error: null,
  },
  {
    id: 23,
    name: "Home PC",
    address: "192.168.1.88:47822",
    state: "failed",
    since: "2026-01-15T09:58:00.000Z",
    error: "unreachable",
  },
];

const REMOTE_NEARBY = [
  { name: "Office PC", address: "192.168.1.71:47822" },
  { name: "Mac Mini", address: "192.168.1.72:47822" },
];

/** Patch window.fetch responses by pathname (falls back to standin.js). */
function patchFetch(routes) {
  const prev = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url.pathname}`;
    const hit = routes[key] ?? routes[url.pathname];
    if (hit !== undefined) {
      if (hit === "__HANG__") return new Promise(() => {});
      if (hit === "__FAIL__") throw new TypeError("Failed to fetch");
      if (hit && typeof hit === "object" && "__status" in hit) {
        return new Response(JSON.stringify(hit.body), {
          status: hit.__status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(hit), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return prev(input, init);
  };
}

export const SETTINGS_SCREENS = [
  {
    name: "st-appearance",
    async go(w) {
      await openSettings(w, 0);
    },
  },
  {
    name: "st-notifications",
    async go(w) {
      await openSettings(w, 1);
    },
  },
  {
    name: "st-channels-empty",
    async go(w) {
      await openSettings(w, 2);
    },
  },
  {
    name: "st-channels-qr",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/im": [
          {
            id: "wechat",
            name: "WeChat",
            logged_in: false,
            stale: false,
            window_open: false,
            window_ends_at: null,
            sent: 0,
            budget: null,
            held: 0,
            focus: null,
            groups: [],
            lang: "en",
            login: { active: true, error: null, step: { state: "qr", svg: DUMMY_QR_SVG } },
          },
        ],
      });
      await openSettings(w, 2);
    },
  },
  {
    name: "st-channels-connected",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/im": [
          {
            id: "wechat",
            name: "WeChat",
            logged_in: true,
            stale: false,
            window_open: false,
            window_ends_at: null,
            sent: 12,
            budget: 50,
            held: 3,
            focus: 1,
            groups: [1, 2],
            lang: "en",
            login: null,
          },
          {
            id: "wechat-work",
            name: "WeChat (Work)",
            logged_in: true,
            stale: true,
            window_open: false,
            window_ends_at: null,
            sent: 0,
            budget: null,
            held: 0,
            focus: null,
            groups: [],
            lang: "en",
            login: { active: false, error: "Session expired while offline. Scan again to reconnect.", step: null },
          },
        ],
      });
      await openSettings(w, 2);
    },
  },
  {
    name: "st-remote-off",
    async go(w) {
      await openSettings(w, 3);
    },
  },
  {
    name: "st-remote-failed",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/remote/host": { __status: 500, body: { error: "Could not read remote settings" } },
        "/api/remote/hosts": [],
        "/api/remote/nearby": [],
      });
      await openSettings(w, 3);
      await w.run(0.6);
    },
  },
  {
    name: "st-remote-active",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/remote/host": { ...REMOTE_HOST_ACTIVE, requests: [] },
        "/api/remote/hosts": REMOTE_HOSTS_LIST,
        "/api/remote/nearby": REMOTE_NEARBY,
      });
      await openSettings(w, 3);
    },
  },
  {
    name: "st-remote-scrolled",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/remote/host": { ...REMOTE_HOST_ACTIVE, requests: [] },
        "/api/remote/hosts": REMOTE_HOSTS_LIST,
        "/api/remote/nearby": REMOTE_NEARBY,
      });
      await openSettings(w, 3);
      await w.page.locator(".settings-content").evaluate((el) => {
        el.scrollTop = 260;
      });
      await w.run(0.3);
    },
  },
  {
    name: "st-remote-revoke",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/remote/host": { ...REMOTE_HOST_ACTIVE, requests: [] },
        "/api/remote/hosts": [],
        "/api/remote/nearby": [],
      });
      await openSettings(w, 3);
      await w.click(w.page.locator(".remote-item .btn").first());
      await w.run(0.4);
    },
  },
  {
    name: "st-remote-prompt",
    async go(w) {
      await reloadWith(w, patchFetch, {
        "/api/remote/host": REMOTE_HOST_ACTIVE,
        "/api/remote/hosts": [],
        "/api/remote/nearby": [],
      });
      await w.run(0.5);
    },
  },
  {
    name: "st-updates",
    async go(w) {
      await openSettings(w, 5);
    },
  },
  {
    name: "st-updates-ready",
    async go(w) {
      await reloadWith(w, () => {
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          invoke: async (cmd) => {
            if (cmd === "ensure_daemon") return { url: "http://127.0.0.1:1", token: "none" };
            if (cmd === "daemon_token") return "none";
            if (cmd === "plugin:app|version") return "0.1.98";
            if (cmd === "plugin:updater|check")
              return {
                rid: 1,
                version: "0.1.99",
                currentVersion: "0.1.98",
                date: "2026-01-15T09:00:00Z",
                body: "- Faster 3D view with long thread notes\n- Finished threads no longer keep the @ mark\n- Reopening a task wakes its member",
              };
            return null;
          },
          transformCallback: () => 1,
        };
      });
      await openSettings(w, 5);
      await w.run(0.6);
    },
  },
  {
    name: "st-updates-failed",
    async go(w) {
      await reloadWith(w, () => {
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          invoke: async (cmd) => {
            if (cmd === "ensure_daemon") return { url: "http://127.0.0.1:1", token: "none" };
            if (cmd === "daemon_token") return "none";
            if (cmd === "plugin:app|version") return "0.1.98";
            if (cmd === "plugin:updater|check") throw new Error("Could not reach update server");
            return null;
          },
          transformCallback: () => 1,
        };
      });
      await openSettings(w, 5);
      await w.click(at(w, ".settings-body .row-setting .btn.mini"));
      await w.run(0.6);
    },
  },
  {
    name: "st-about",
    async go(w) {
      await openSettings(w, 6);
    },
  },
  {
    name: "st-project-settings",
    async go(w) {
      await openPanel(w);
      await w.click(w.page.locator(".view-switch-buttons:visible button").nth(0));
      await w.click(w.page.locator(".view-switch-buttons:visible button").nth(1));
      await w.click(w.page.locator(".panel-tabs:visible [role=tab]").last());
      await w.run(0.4);
    },
  },
  {
    name: "st-project-delete",
    async go(w) {
      await openPanel(w);
      await w.click(w.page.locator(".panel-tabs:visible [role=tab]").last());
      await w.run(0.4);
      await w.click(at(w, ".danger-zone .btn.danger"));
      await w.run(0.4);
    },
  },
  {
    name: "st-project-remote",
    async go(w) {
      await reloadWith(w, () => {
        const prev = window.fetch.bind(window);
        const remoteGroup = {
          id: 501,
          name: "Payments API",
          cwd: "/srv/payments-api",
          created_at: "2026-01-10T09:00:00Z",
          threads: true,
          thread_tasks: true,
        };
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === "string" ? input : input.url, location.href);
          if (url.pathname === "/api/remote/hosts") {
            return new Response(
              JSON.stringify([
                {
                  id: 21,
                  name: "Build Server",
                  address: "192.168.1.50:47822",
                  state: "online",
                  since: "2026-01-15T09:30:00.000Z",
                  error: null,
                },
              ]),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/api/r/21/groups") {
            return new Response(JSON.stringify([remoteGroup]), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.pathname === "/api/r/21/groups/501") {
            return new Response(
              JSON.stringify({ group: remoteGroup, members: [], cards: [], messages: [], decisions: [] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/api/r/21/groups/501/messages" || url.pathname === "/api/r/21/groups/501/asks") {
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.pathname === "/api/r/21/groups/501/changes") {
            return new Response(JSON.stringify({ roots: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return prev(input, init);
        };
      });
      await w.click(w.page.locator(".rail .group-row", { hasText: "Payments API" }));
      await w.run(0.5);
      await openPanel(w);
      await w.click(w.page.locator(".panel-tabs:visible [role=tab]").last());
      await w.run(0.4);
    },
  },
  {
    name: "st-new-project",
    async go(w) {
      await w.page.keyboard.press("Control+n");
      await w.run(0.5);
    },
  },
  {
    name: "st-new-project-error",
    async go(w) {
      await w.page.evaluate(() => {
        const prev = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === "string" ? input : input.url, location.href);
          if ((init?.method ?? "GET").toUpperCase() === "POST" && url.pathname === "/api/groups") {
            return new Response(
              JSON.stringify({
                error: "That folder does not exist on this computer.",
                code: "dir_missing",
                params: {},
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          return prev(input, init);
        };
      });
      await w.page.keyboard.press("Control+n");
      await w.run(0.5);
      await w.page.locator("dialog[open] #new-name").fill("Mobile Checkout");
      await w.page.locator("dialog[open] #new-dir").fill("/Users/alex/missing-folder");
      await w.click(w.page.locator("dialog[open] [data-submit]"));
      await w.run(0.5);
    },
  },
  {
    name: "st-first-start",
    async go(w) {
      await reloadWith(w, patchFetch, { "/api/groups": [] });
    },
  },
  {
    name: "st-launch-loading",
    async go(w) {
      await reloadWith(w, patchFetch, { "/api/groups": "__HANG__" });
    },
  },
  {
    name: "st-boot-failure",
    async go(w) {
      await reloadWith(w, () => {
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          invoke: async (cmd) => {
            if (cmd === "ensure_daemon") {
              throw new Error(
                "Could not start the background service: port 47821 is busy and fallback binding failed (EADDRINUSE).",
              );
            }
            return null;
          },
          transformCallback: () => 1,
        };
      });
    },
  },
  {
    name: "st-offline-banner",
    async go(w) {
      await reloadWith(w, () => {
        const OrigES = window.EventSource;
        window.__quattroES = [];
        window.EventSource = class extends OrigES {
          constructor(url, init) {
            super(url, init);
            window.__quattroES.push(this);
          }
        };
        const prev = window.fetch.bind(window);
        const remoteGroup = {
          id: 501,
          name: "Payments API",
          cwd: "/srv/payments-api",
          created_at: "2026-01-10T09:00:00Z",
          threads: true,
          thread_tasks: true,
        };
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === "string" ? input : input.url, location.href);
          if (url.pathname === "/api/remote/hosts") {
            return new Response(
              JSON.stringify([
                {
                  id: 21,
                  name: "Build Server",
                  address: "192.168.1.50:47822",
                  state: "online",
                  since: "2026-01-15T09:30:00.000Z",
                  error: null,
                },
              ]),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/api/r/21/groups") {
            return new Response(JSON.stringify([remoteGroup]), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.pathname === "/api/r/21/groups/501") {
            return new Response(
              JSON.stringify({ group: remoteGroup, members: [], cards: [], messages: [], decisions: [] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/api/r/21/groups/501/messages" || url.pathname === "/api/r/21/groups/501/asks") {
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.pathname === "/api/r/21/groups/501/changes") {
            return new Response(JSON.stringify({ roots: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return prev(input, init);
        };
      });
      await w.click(w.page.locator(".rail .group-row", { hasText: "Payments API" }));
      await w.run(0.5);
      await w.page.evaluate(() => {
        const data = JSON.stringify({
          kind: "remote_hosts",
          hosts: [
            {
              id: 21,
              name: "Build Server",
              address: "192.168.1.50:47822",
              state: "offline",
              since: "2026-01-15T09:50:00.000Z",
              error: null,
            },
          ],
        });
        for (const es of window.__quattroES ?? []) {
          es.onmessage?.(new MessageEvent("message", { data }));
        }
      });
      await w.run(0.5);
    },
  },
];

export const SETTINGS_MOMENTS = [
  {
    name: "st-motion-settings",
    seconds: 8.5,
    async go(w) {
      await w.page.keyboard.press("Control+,");
      await w.run(0.45);
      // section switch interrupted halfway
      await w.click(w.page.locator(".settings-nav button").nth(3));
      await w.run(0.06);
      await w.page.locator(".settings-nav button").nth(1).click();
      await w.run(0.4);
      // radio option interrupted halfway + toggle switch
      await w.click(w.page.locator(".settings-content .radio-option").nth(1));
      await w.run(0.06);
      await w.page.locator(".settings-content .radio-option").nth(0).click();
      await w.run(0.35);
      await w.click(w.page.locator(".settings-content [role=switch]").first());
      await w.run(0.35);
      await w.click(w.page.locator(".settings-nav button").nth(0));
      await w.run(0.35);
      // theme card switch + language menu open & close
      await w.click(w.page.locator(".appearance button").nth(1));
      await w.run(0.35);
      await w.click(w.page.locator(".appearance button").nth(0));
      await w.run(0.35);
      await w.click(w.page.locator(".settings-content .select-trigger").first());
      await w.run(0.4);
      await w.page.keyboard.press("Escape");
      await w.run(0.25);
      await w.page.keyboard.press("Escape");
      await w.run(0.35);
    },
  },
  {
    name: "st-motion-new-project",
    seconds: 2.5,
    async go(w) {
      await w.page.keyboard.press("Control+n");
      await w.run(0.45);
      await w.page.keyboard.press("Escape");
      await w.run(0.04);
      await w.page.keyboard.press("Control+n");
      await w.run(0.45);
      await w.page.keyboard.press("Escape");
      await w.run(0.35);
    },
  },
];
