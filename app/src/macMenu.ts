import { Menu } from "@tauri-apps/api/menu";
import { flushSync } from "react-dom";

import config from "../src-tauri/tauri.conf.json";
import { getDefaultRuntime } from "./hooks.tsx";
import { getRoute, goBack, openProject, openSettings } from "./route.ts";
import { getText } from "./text.ts";

function newPost() {
  const route = getRoute();
  const project = "project" in route ? route.project : getDefaultRuntime().store.getProjectIds()[0];
  if (project === undefined) return;
  if (route.page !== "home") flushSync(() => openProject(project));
  document.querySelector<HTMLTextAreaElement>('[data-writer="start"] textarea')?.focus();
}

export async function installMacMenu() {
  const t = getText();
  const m = t.menu;
  const menu = await Menu.new({
    items: [
      {
        text: t.appName,
        items: [
          {
            item: { About: { name: t.appName, version: config.version, copyright: config.bundle.copyright } },
            text: m.about,
          },
          { item: "Separator" },
          { id: "settings", text: t.settings.title + "…", accelerator: "Cmd+Comma", action: () => openSettings() },
          { item: "Separator" },
          { item: "Services", text: m.services },
          { item: "Separator" },
          { item: "Hide", text: m.hide },
          { item: "HideOthers", text: m.hideOthers },
          { item: "Separator" },
          { item: "Quit", text: m.quit },
        ],
      },
      {
        text: m.file,
        items: [
          { id: "new-post", text: m.newPost, accelerator: "Cmd+N", action: newPost },
          { item: "CloseWindow", text: m.closeWindow },
        ],
      },
      {
        text: m.edit,
        items: [
          { item: "Undo", text: m.undo },
          { item: "Redo", text: m.redo },
          { item: "Separator" },
          { item: "Cut", text: m.cut },
          { item: "Copy", text: m.copy },
          { item: "Paste", text: m.paste },
          { item: "SelectAll", text: m.selectAll },
        ],
      },
      {
        text: m.view,
        items: [
          { text: m.back, accelerator: "Cmd+BracketLeft", action: goBack },
          { item: "Fullscreen", text: m.fullscreen },
        ],
      },
      {
        id: "__tauri_window_menu__",
        text: m.window,
        items: [
          { item: "Minimize", text: t.window.minimize },
          { item: "Maximize", text: t.window.maximize },
        ],
      },
      { id: "__tauri_help_menu__", text: m.help, items: [] },
    ],
  });
  const previous = await menu.setAsAppMenu();
  await previous?.close();
}
