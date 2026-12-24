import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";

import shown from "../src-tauri/name.json";
import config from "../src-tauri/tauri.conf.json";
import mac from "../src-tauri/tauri.macos.conf.json";
import { installMacMenu } from "./macMenu.ts";
import { _resetRouteForTests, getRoute } from "./route.ts";

afterEach(() => {
  clearMocks();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("preserves the shared window settings when enabling Mac decorations and background work", () => {
  expect(mac.app.windows).toEqual([
    { ...config.app.windows[0], decorations: true, titleBarStyle: "Transparent", backgroundThrottling: "disabled" },
  ]);
  expect(config.app.windows[0].decorations).toBe(false);
  expect(config.app.windows[0]).not.toHaveProperty("backgroundThrottling");
});

it("installs the Chinese native menu and connects its three shortcuts to the app", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("zh-CN");
  const shortcuts = new Map<string, Channel<string>>();
  const install = vi.fn();
  mockIPC((command, args) => {
    if (command === "plugin:menu|set_as_app_menu") return install(args);
    expect(command).toBe("plugin:menu|new");
    const { options } = args as {
      options: {
        items: {
          text: string;
          items: {
            accelerator?: string;
            handler: Channel<string>;
          }[];
        }[];
      };
    };
    expect(options.items.map((menu) => menu.text)).toEqual([shown.name, "文件", "编辑", "显示", "窗口", "帮助"]);
    for (const item of options.items.flatMap((menu) => menu.items)) {
      if (item.accelerator) shortcuts.set(item.accelerator, item.handler);
    }
    return [1, "app-menu"];
  });

  await installMacMenu();
  expect(install).toHaveBeenCalledWith({ rid: 1 });
  _resetRouteForTests({ page: "post", project: 2, postN: 3, comment: null });
  document.body.innerHTML = '<div data-writer="start"><textarea></textarea></div>';
  shortcuts.get("Cmd+N")!.onmessage("");
  expect(getRoute()).toEqual({ page: "home", project: 2 });
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  shortcuts.get("Cmd+Comma")!.onmessage("");
  expect(getRoute()).toEqual({ page: "settings" });
  const back = vi.spyOn(window.history, "back");
  shortcuts.get("Cmd+BracketLeft")!.onmessage("");
  expect(back).toHaveBeenCalledOnce();
});
