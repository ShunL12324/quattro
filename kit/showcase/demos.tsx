import { useEffect, useRef, useState } from "react";

import { type Post, type Rows } from "../../contract/contract.ts";
import sample from "../../contract/fixtures/post.json";
import stills from "../src/assets/stills/dark-120.webp";
import {
  Ask,
  Button,
  Empty,
  Hit,
  ImageView,
  Menu,
  MenuItem,
  Page,
  PostLink,
  Search,
  Writer,
  type WriterFile,
} from "../src/index.ts";

export const rows = sample.rows as Rows;
export const clock = (at: number) => new Date(at + 8 * 3600000).toISOString().slice(11, 16);
export const toneOf = (p: Post) => (p.state === "halted" ? "asking" : p.state);
const states = { asking: "等你", doing: "进行中", halted: "已停止", done: "已解决" };

export function Related({ post, why, open }: { post: Post; why?: string; open: (id: number) => void }) {
  return (
    <PostLink
      n={post.n}
      title={post.title}
      state={states[post.state]}
      why={why}
      tone={toneOf(post)}
      onOpen={() => open(post.id)}
    />
  );
}

export function Matches({ query, exclude, open }: { query: string; exclude?: number; open: (id: number) => void }) {
  const found = rows.post.filter(
    (p) => p.id !== exclude && [p.title, p.body, p.last?.text, "#" + p.n].some((t) => t?.includes(query.trim())),
  );
  return found.length ? (
    found.map((p) => (
      <Hit
        key={p.id}
        n={p.n}
        title={p.title}
        time={clock(p.active_at)}
        state={states[p.state]}
        tone={toneOf(p)}
        text={p.last?.text ?? p.body}
        onOpen={() => open(p.id)}
      />
    ))
  ) : (
    <Empty>没找到相关帖子</Empty>
  );
}

export function Actions({ post, join }: { post: Post; join: (id: number) => void }) {
  const [stopped, stop] = useState(post.state === "halted");
  const [joining, start] = useState(false);
  const [words, search] = useState("");
  return (
    <Menu
      label="更多操作"
      onClose={() => {
        start(false);
        search("");
      }}
    >
      <MenuItem onClick={() => stop(!stopped)}>{stopped ? "继续" : "停止"}</MenuItem>
      <MenuItem keepOpen onClick={() => start(true)}>
        并到另一帖
      </MenuItem>
      {joining && (
        <>
          <Search value={words} onChange={search} placeholder="搜索要并入的帖子" />
          <Matches query={words} open={join} exclude={post.id} />
        </>
      )}
    </Menu>
  );
}

// The showcase holds object URLs only while their writer is mounted.
export function useFiles(initial: Omit<WriterFile, "onRemove">[] = []) {
  const urls = useRef(new Set<string>());
  const [files, set] = useState(initial);
  useEffect(() => {
    const live = urls.current;
    return () => live.forEach((src) => URL.revokeObjectURL(src));
  }, []);
  function clear() {
    urls.current.forEach((src) => URL.revokeObjectURL(src));
    urls.current.clear();
    set([]);
  }
  function onFiles(dropped: File[]) {
    const next = dropped.map((file) => {
      const src = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      if (src) urls.current.add(src);
      return { id: crypto.randomUUID(), name: file.name, src };
    });
    set((old) => [...old, ...next]);
  }
  return {
    clear,
    fields: {
      attachLabel: "添加附件",
      onFiles,
      files: files.map((file) => ({
        ...file,
        removeLabel: "移除附件",
        onRemove() {
          if (file.src && urls.current.delete(file.src)) URL.revokeObjectURL(file.src);
          set((old) => old.filter((f) => f.id !== file.id));
        },
      })),
    },
  };
}

/** Four long choices, a picked one, a file-only reply and a large image. */
export function Examples() {
  const [pick, choose] = useState<number>();
  const [preview, show] = useState(false);
  const [value, set] = useState("");
  const [answer, sent] = useState("");
  const { fields, clear } = useFiles([
    { id: 1, name: "银头像.webp", src: stills },
    { id: 2, name: "QuattroNextDesktop_InternationalPreview_2026_12_23.pdf" },
  ]);
  return (
    <Page title="长选项与附件">
      <div className="samples">
        <h3>把哪组头像放进示例项目？</h3>
        <Ask
          options={[
            "沿用银头像，成员空闲时压暗，工作时打光",
            "所有头像都保持静止，状态只用文字标明",
            "QuattroNextDesktop_InternationalPreview_2026_12_23",
            "根据系统的「减少动态效果」设置切换",
          ]}
          best={{ at: 0, label: "推荐" }}
          picked={pick === undefined ? undefined : { at: pick, label: "已选" }}
          onPick={choose}
        />
        <h3>已选</h3>
        <Ask options={["允许上传图片", "仅上传文字"]} picked={{ at: 0, label: "已选" }} onPick={() => {}} />
        <h3>附件</h3>
        <Writer
          kind="reply"
          {...fields}
          value={value}
          onChange={set}
          placeholder="回复这件事"
          sendLabel="发送"
          onSend={() => {
            sent([value, ...fields.files.map((f) => f.name)].join(" "));
            clear();
            set("");
          }}
        />
        {answer && <p>{answer}</p>}
        <Button onClick={() => show(true)}>查看银头像原图</Button>
        {preview && <ImageView src={stills} alt="银头像" closeLabel="关闭" onClose={() => show(false)} />}
      </div>
    </Page>
  );
}
