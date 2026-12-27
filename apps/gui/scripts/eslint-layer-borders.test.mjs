import { resolve } from "node:path";

import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

import rule from "./eslint-layer-borders.mjs";

const SRC = resolve("/virtual/apps/gui/src");

function lint(code, relFile) {
  const linter = new Linter({ cwd: SRC });
  return linter.verify(
    code,
    [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: "module" },
        plugins: { quattro: { rules: { "layer-borders": rule } } },
        rules: { "quattro/layer-borders": ["error", { srcRoot: SRC }] },
      },
    ],
    { filename: resolve(SRC, relFile) },
  );
}

describe("quattro/layer-borders", () => {
  it("allows valid downward and same-layer imports", () => {
    expect(lint('import { api } from "../../lib/api";', "features/chat/ChatView.tsx")).toEqual([]);
    expect(lint('import { Button } from "../../ui/Button";', "features/chat/ChatView.tsx")).toEqual([]);
    expect(lint('import { api } from "../lib/api";', "app/App.tsx")).toEqual([]);
    expect(lint('import "@design/js/lib/icons.js";', "main.tsx")).toEqual([]);
    expect(lint('import React from "react";', "lib/store.ts")).toEqual([]);
  });

  it("blocks upward layer imports", () => {
    expect(lint('import { isMac } from "../../app/platform";', "features/chat/ChatView.tsx")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { isMac } from "../app/platform";', "ui/Form.tsx")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { pages } from "../features/panel/pages";', "lib/focus.ts")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { Dialog } from "../ui/Dialog";', "design/index.tsx")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { api } from "../lib/api";', "i18n/index.ts")).toMatchObject([{ messageId: "forbiddenLayer" }]);
  });

  it("blocks design from importing lib/store or lib/api while allowing pure lib helpers", () => {
    expect(lint('import { restAway } from "../lib/away";', "design/index.tsx")).toEqual([]);
    expect(lint('import { useStore } from "../lib/store";', "design/helpers.ts")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { events } from "../lib/store/events";', "design/helpers.ts")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { Api } from "../lib/api";', "design/helpers.ts")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import type { Member } from "../lib/api/conversations";', "design/helpers.ts")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
  });

  it("blocks @design runtime imports outside main.tsx, test imports, and escaping src", () => {
    expect(lint('import "@design/js/lib/icons.js";', "design/index.tsx")).toMatchObject([
      { messageId: "designAssetOnlyMain" },
    ]);
    expect(lint('import { helper } from "./foo.test";', "lib/store.ts")).toMatchObject([{ messageId: "noTestImport" }]);
    expect(lint('import x from "../../scripts/check.mjs";', "lib/store.ts")).toMatchObject([
      { messageId: "outsideSrc" },
    ]);
  });

  it("checks re-exports and dynamic imports, and skips test files", () => {
    expect(lint('export { isMac } from "../../app/platform";', "features/chat/ChatView.tsx")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('const m = import("../../app/Launch");', "features/chat/ChatView.tsx")).toMatchObject([
      { messageId: "forbiddenLayer" },
    ]);
    expect(lint('import { pages } from "../features/panel/pages";', "lib/focus.test.ts")).toEqual([]);
  });
});
