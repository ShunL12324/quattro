import { type Work } from "../../contract/contract.ts";
import { type Stage } from "../src/index.ts";

export const stageText: Record<Stage, string> = {
  waiting: "等待",
  asking: "等你",
  doing: "进行中",
  review: "待合并",
  done: "已完成",
};
export const sections: Record<string, string> = {
  Feature: "功能",
  Issue: "问题",
  Design: "设计",
  Discussion: "讨论",
  Question: "提问",
};

export function progress(stages: Stage[]) {
  if (!stages.length) return;
  const label = Object.entries(stageText)
    .map(([state, text]) => {
      const count = stages.filter((stage) => stage === state).length;
      return count ? text + " " + count : null;
    })
    .filter(Boolean)
    .join("，");
  return { stages, label };
}

// Five additional roots for testing all four stages and the limits of a narrow row.
export const extra: (Pick<Work, "id" | "title" | "owner" | "state"> & { body: string })[] = [
  { id: 14, title: "微信回复的帮助文字", owner: 8, state: "review", body: "写了常用的三种回复示例，等版主确认措辞。" },
  { id: 15, title: "断线期间保留草稿", owner: 9, state: "done", body: "草稿随输入保存，重新连接后仍然能接着写。" },
  {
    id: 16,
    title: "重试时去掉重复推送",
    owner: 10,
    state: "review",
    body: "已经模拟网络抖动，用同一个编号重发只收到一次。",
  },
  {
    id: 17,
    title: "在两台同名电脑上同时回复和切换帖子时，始终把消息送到最初选择的那台电脑",
    owner: 11,
    state: "waiting",
    body: "等两台真机验收结束后再检查。",
  },
  {
    id: 18,
    title: "Keep the selected computer when reconnecting to QuattroNextDesktop_InternationalPreview",
    owner: 12,
    state: "doing",
    body: "正在核对重连前后的设备编号。",
  },
];

export function longProgress(id: number) {
  const states: Stage[] = ["done", "doing", "review", "waiting"];
  return progress(Array.from({ length: id === 1 ? 12 : id === 2 ? 118 : 10 }, (_, i) => states[i % 4]));
}
