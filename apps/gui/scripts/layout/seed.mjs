// Seeds the throwaway daemon with one group that has what the screens need: nine members with long
// roles, a markdown message, an image attachment, an unbroken path, mentions, task refs, a decision,
// a board with stages and subtasks, a member waiting on a wake-up, library folders, a git repo with
// commits and an uncommitted change. Nothing here writes as the boss or mentions the lead.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { DEMO_WEBM } from "./demo-clip.mjs";

const MEMBERS = [
  ["mira", "claude", "desktop app frontend and Tauri shell (window chrome, platform-specific UI)"],
  ["otto", "agy", "daemon and platform integration (engine discovery, processes, OS differences)"],
  ["kai", "codex", "daemon backend (Rust): scheduler, engines, handover between daemon versions"],
  ["iris", "claude", "visual design in the desktop app: icons, badges, motion, polish"],
  ["rex", "codex", "daemon performance and debugging (Rust): git/changes, API latency"],
  ["vic", "claude", "this PC's tools and system health: MCP servers, Windows diagnostics"],
  ["stella", "codex", "designer: Quattro's design system, from tokens to final pages, in design/"],
  ["tess", "claude", "tester: one-time end-to-end acceptance of finished features in the real app"],
];

/** A small PNG (a soft diagonal gradient), so the attachment preview has real pixels. */
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const v = 90 + Math.round((120 * (x + y)) / (w + h));
      raw.set([v, v + 10, v + 20], y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function project(dir) {
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  fs.mkdirSync(path.join(dir, "src", "features", "library"), { recursive: true });
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "# Sample\n");
  fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export const App = () => null;\n");
  fs.writeFileSync(path.join(dir, "src", "features", "library", "LibraryTab.tsx"), "export {};\n");
  fs.writeFileSync(path.join(dir, "docs", "notes.md"), "notes\n");
  fs.writeFileSync(path.join(dir, "docs", "demo.webm"), DEMO_WEBM);
  git("init", "-q", "-b", "master");
  git("-c", "user.name=layout", "-c", "user.email=layout@example.invalid", "add", ".");
  git("-c", "user.name=layout", "-c", "user.email=layout@example.invalid", "commit", "-qm", "First commit");
  fs.appendFileSync(path.join(dir, "README.md"), "\nMore.\n");
  git(
    "-c",
    "user.name=layout",
    "-c",
    "user.email=layout@example.invalid",
    "commit",
    "-qam",
    "A long commit subject that runs well past the width of the right panel so it has to be cut",
  );
  fs.appendFileSync(path.join(dir, "src", "App.tsx"), "// changed\n");
}

export function seed(d) {
  const proj = path.join(d.home, "project");
  fs.mkdirSync(proj);
  project(proj);
  d.cli("boss", ["group", "create", "--cwd", proj, "--engine", "claude", "--role", "负责人", "布局检查"]);
  // a second project: only its main thread, beside one with several
  d.cli("boss", ["group", "create", "--cwd", proj, "--engine", "claude", "--role", "负责人", "另一个项目"]);
  const g = ["-g", "布局检查"];
  for (const [name, engine, role] of MEMBERS)
    d.cli("lead", ["recruit", ...g, "--engine", engine, "--role", role, name]);

  // board: a parent with subtasks in every stage, a plain card, one waiting on another
  const id = (out) =>
    Number(
      out
        .match(/#?card-?(\d+)|#(\d+)/)
        .slice(1)
        .find(Boolean),
    );
  const parent = id(
    d.cli("lead", [
      "card",
      "add",
      ...g,
      "群资料库支持浏览、编辑和恢复版本",
      "--body",
      "按文件夹浏览，编辑 Markdown，恢复指定版本。",
    ]),
  );
  const subs = [
    "按文件夹浏览",
    "编辑 Markdown",
    "恢复指定版本",
    "A subtask with a long English title that has to be cut at the end",
  ].map((t) => id(d.cli("lead", ["card", "add", ...g, t, "--parent", String(parent)])));
  const plain = id(d.cli("lead", ["card", "add", ...g, "附件一键存入群资料"]));
  const later = id(d.cli("lead", ["card", "add", ...g, "迁移旧群的附件记录", "--after", String(plain)]));
  for (const [card, who] of [
    [subs[0], "mira"],
    [subs[1], "iris"],
    [subs[2], "kai"],
    [subs[3], "rex"],
    [plain, "mira"],
    [later, "kai"],
  ])
    d.cli("lead", ["card", "assign", ...g, String(card), who]);
  for (const [card, who] of [
    [subs[0], "mira"],
    [subs[1], "iris"],
    [subs[2], "kai"],
    [plain, "mira"],
  ])
    d.cli(who, ["card", "move", ...g, String(card), "doing"]);
  d.cli("lead", ["card", "move", ...g, String(subs[0]), "done"]);
  d.cli("lead", ["card", "move", ...g, String(subs[1]), "done"]);
  d.cli("lead", ["card", "flag", ...g, String(plain), "needs"]);

  // chat
  const scratch = path.join(d.home, "scratch");
  fs.mkdirSync(scratch);
  const say = (who, text, ...extra) => {
    const f = path.join(scratch, `${who}-${Date.now()}.md`);
    fs.writeFileSync(f, text);
    d.cli(who, ["say", ...g, "--file", f, ...extra]);
  };
  // an earlier history, so scrolling up pages older messages in (scenario "chat: scrolling up")
  for (let i = 1; i <= 60; i++)
    say(i % 2 ? "kai" : "mira", `较早的第 ${i} 条：${"进度记录，".repeat(1 + (i % 6) * 8)}完。`);
  say("mira", `#${plain} 开始做了，先把附件按钮放进消息菜单。`);
  // #923: a complex Markdown table (many columns, CJK+English, inline code, #card chips, links,
  // long URL, right-aligned column) followed by body text to guard against cell overlap.
  const complexTable = [
    "| 模块 / Module | 负责人 | 状态 | 改动路径与命令 | 说明与边界情况（中英混排） | 延迟 |",
    "| --- | --- | --- | --- | --- | ---: |",
    `| **Chat Markdown** | @mira | 进行中 | \`apps/gui/src/features/chat/Markdown.tsx\` & \`chat.css\` | 处理复杂 GFM 表格、\`white-space: nowrap\` 与 \`overflow-wrap: anywhere\` 冲突，关联 #${parent} 与 #${subs[0]} | 12 ms |`,
    "| **Remote Relay** | @kai | 已完成 | `crates/quattro/src/im/remote.rs` (`cargo test -p quattro`) | 跨设备转发推送到 https://github.com/ShunL12324/quattro/releases/tag/v0.1.77 并去重 | 48 ms |",
    "| **Installer Art** | @stella | 已完成 | `apps/gui/scripts/installer-art.mjs` | 同步生成 `icon.ico` / `icon.icns` / `dmg-background.tiff`，详见 [设计规范](lib:design-is-source.md) | 4 ms |",
  ].join("\n");
  say(
    "kai",
    [
      "复杂表格渲染回归样本（多列、行内代码、卡片引用与长链接）：",
      "",
      complexTable,
      "",
      "表格下方紧跟的正文段落，用于检查行高测量与相邻内容不重叠。",
    ].join("\n"),
  );
  const img = path.join(scratch, "四季布偶.png");
  fs.writeFileSync(img, png(480, 270));
  say("iris", "新版头像和导出尺寸都在这里。", "--attach", img);
  const clip = path.join(scratch, "流光片头.webm");
  fs.writeFileSync(clip, DEMO_WEBM);
  say("mira", "最新一版动效预览录屏在这里，片尾留了两秒定帧。", "--attach", clip);
  say(
    "kai",
    [
      `恢复后会新增一个版本，原记录都在。我用 #${subs[2]} 验证了同步结果：`,
      "",
      "- 本机和远程电脑各打开一次",
      "- 旧版本列表不丢",
      "",
      "| 步骤 | 用时 |",
      "|---|---:|",
      "| 读取 | 12 ms |",
      "| 恢复 | 48 ms |",
      "",
      "```sh",
      "pnpm check && cargo test -p quattro library::restore",
      "```",
      "",
      "C:/Users/someone/projects/quattro.worktrees/361-batch2a/apps/gui/src/features/library/LibraryTab.tsx",
    ].join("\n"),
  );
  say("iris", "@mira 附件按钮的图标我换成了回形针，看一下对不对。");
  say(
    "stella",
    "A long English line from a member, so the message column has to wrap a sentence that does not stop early at all.",
  );
  const ask = path.join(scratch, "ask.md");
  fs.writeFileSync(ask, "资料页的「整理」放在哪里？\n\n放在列表上方会和新建按钮抢位置；放进菜单则少一步可见入口。");
  d.cli("lead", [
    "ask",
    ...g,
    "--file",
    ask,
    "--option",
    "放进资料操作菜单",
    "--option",
    "保留在列表上方",
    "--option",
    "两处都放",
    "--recommend",
    "A",
  ]);

  // a member waiting on its own timed wake-up
  d.cli("otto", ["wake", ...g, "--in", "90m", "等 cargo build 完成后接着跑基准"]);

  // library: top-level documents and folders
  const lib = path.join(d.home, "groups", "1", "library");
  const doc = (name, summary, by, body = "正文。") => {
    fs.mkdirSync(path.dirname(path.join(lib, name)), { recursive: true });
    fs.writeFileSync(
      path.join(lib, name),
      `---\nsummary: ${summary}\nby: ${by}\n---\n\n# ${path.basename(name, ".md")}\n\n${body}\n`,
    );
  };
  doc("协作约定.md", "任务分工、命名和发版前的检查项", "lead", "所有成员在动手前先读这份约定。");
  doc("design-is-source.md", "app 前端照 design/ 设计系统改；不符合的地方让 stella 改设计", "lead");
  doc("规范/字号.md", "只用 12/14/16 三档，字重 400/600", "iris");
  doc("规范/颜色.md", "中性灰，琥珀色只用于需要你处理", "stella");
  doc(
    "规范/表格样本.md",
    "复杂 Markdown 表格在知识文档中的排版样本",
    "kai",
    [
      "下面验证宽表在知识文档弹窗中的横向滚动与单元格换行：",
      "",
      complexTable,
      "",
      "| 场景 | 1440×900 深色 | 1440×900 浅色 | 960×600 深色 | 960×600 浅色 | 关键选择器 | 接口端点 | 备注 |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      "| 聊天长表 | `pass` (0px) | `pass` (0px) | `scroll-x` | `scroll-x` | `.md-table > table` | `GET /api/groups/{id}/messages?before=123456&limit=500` | 窄窗允许容器内横向滚动 |",
      "| 纯长链接 | https://example.com/very/long/path/without/spaces/segment-alpha-beta-gamma | https://example.com/another/long/url/for/testing | [短链接](https://example.com) | [文档](lib:协作约定.md) | `.md-table td a` | `ws://127.0.0.1:17700/events` | 长 URL 不越界 |",
    ].join("\n"),
  );
  doc("机器笔记/显卡.md", "RTX PRO 6000 的驱动版本与 CUDA", "otto");
  return { groupName: "布局检查", groupId: 1, cards: { parent, subs, plain, later } };
}
