import "../src/kit.css";
import "./showcase.css";

import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

import { type Post, type Work as Piece } from "../../contract/contract.ts";
import {
  Ask,
  Avatar,
  Button,
  Change,
  Empty,
  type Face,
  forms,
  Frame,
  Home,
  type Light,
  Mention,
  Page,
  Person,
  PostGroup,
  PostHead,
  PostLayout,
  PostRow,
  Prose,
  RailGroup,
  RailRow,
  Said,
  Search,
  setTheme,
  SideSection,
  Step,
  Tool,
  Tree,
  WindowButton,
  Work,
  Writer,
} from "../src/index.ts";
import { Actions, clock, Examples, Matches, Related, rows, toneOf, useFiles } from "./demos.tsx";
import { MembersSample, SettingsSample } from "./forms.tsx";
import { extra, longProgress, progress, sections, stageText } from "./pieces.ts";

const boss: Face = { form: "wheel", name: "你", light: "done" };
const lights: Light[] = ["rest", "work", "ask", "done"];
const long = "QuattroNextDesktop_InternationalPreview_2026_12_23";
function face(id: number | null, light: Light = "rest"): Face {
  const m = rows.member.find((m) => m.id === id);
  return m ? { name: m.name, form: m.form as Face["form"], light } : boss;
}

function Draft({
  kind,
  onSend,
  onEscape,
  mode,
}: {
  kind: "reply" | "start" | "end";
  mode?: "answer" | "split";
  onSend: (v: string) => void;
  onEscape?: () => void;
}) {
  const [value, set] = useState("");
  const { fields, clear } = useFiles();
  return (
    <Writer
      {...(mode ? {} : fields)}
      face={mode === "answer" ? undefined : boss}
      kind={kind}
      allowEmpty={mode === "split"}
      value={value}
      placeholder={
        mode === "answer"
          ? "或者写下你的想法"
          : mode === "split"
            ? "补充说明（可选）"
            : {
                start: "说一句就能开帖，标题由版主补上",
                end: "补充想法，或者交代一件新的事",
                reply: onEscape ? "回复这条评论" : "回复这件事",
              }[kind]
      }
      sendLabel={kind === "start" ? "发帖" : mode === "split" ? "另开一帖" : "发送"}
      autoFocus={kind === "reply" && !!onEscape}
      onChange={set}
      onSend={() => {
        onSend([value.trim(), ...fields.files.map((f) => f.name)].filter(Boolean).join(" "));
        clear();
        set("");
      }}
      onEscape={onEscape}
    />
  );
}

function Project({ open, wide }: { open: (id: number) => void; wide: boolean }) {
  const [pending, set] = useState<string[]>([]);
  const [query, search] = useState("");
  return (
    <Page
      title={wide ? long.repeat(4) : "Quattro"}
      tools={<Search value={query} placeholder="搜索帖子和评论" onChange={search} />}
    >
      <Home writer={!query.trim() && <Draft kind="start" onSend={(v) => set([v, ...pending])} />}>
        {query.trim() ? (
          <Matches query={query} open={open} />
        ) : (
          (["asking", "news", "doing", "done"] as const).map((group) => {
            const isNew = (p: Post) => toneOf(p) !== "asking" && (p.news || p.fresh > 0);
            const items = rows.post.filter((p) => (isNew(p) ? "news" : toneOf(p)) === group);
            return (
              <PostGroup
                key={group}
                title={{ asking: "等你", news: "有新的", doing: "进行中", done: "已解决" }[group]}
                tone={group}
                count={items.length + (group === "doing" ? pending.length : 0)}
              >
                {group === "doing" &&
                  pending.map((v, i) => (
                    <PostRow
                      key={i}
                      id={`new-${i}`}
                      face={boss}
                      title={v}
                      by="你"
                      line="等待发送"
                      working={[]}
                      time="16:15"
                      tone="doing"
                      pending
                      onOpen={() => set(pending.filter((_, n) => i !== n))}
                    />
                  ))}
                {items.map((p) => (
                  <PostRow
                    key={p.id}
                    id={p.key}
                    n={p.n}
                    tone={toneOf(p)}
                    face={face(
                      p.moderator,
                      p.state === "asking"
                        ? "ask"
                        : p.state === "done"
                          ? "done"
                          : p.working.includes(p.moderator)
                            ? "work"
                            : "rest",
                    )}
                    news={p.news || p.fresh > 0}
                    fresh={p.fresh > 0 ? `${wide ? 1234 : p.fresh} 条新的` : undefined}
                    title={wide ? p.title.repeat(9) : p.title}
                    by={wide ? long : face(p.last?.by ?? null).name}
                    line={p.state === "halted" ? "停下了，你说句话就继续" : (p.result ?? p.last?.text ?? "")}
                    section={wide ? long : p.section ? (sections[p.section] ?? p.section) : undefined}
                    work={wide ? longProgress(p.id) : progress(p.work)}
                    working={(wide ? [1, 2, 3, 4, 5, 6] : p.working).map((id) => face(id, "work"))}
                    time={wide ? "12月20日" : p.id === 8 ? "昨天" : clock(p.active_at)}
                    onOpen={() => open(p.id)}
                  />
                ))}
              </PostGroup>
            );
          })
        )}
      </Home>
    </Page>
  );
}

function words(text: string) {
  return text
    .split(/(@[a-z]+)/)
    .map((word, i) =>
      word.startsWith("@") ? (
        <Mention key={i} name={word === "@boss" ? "你" : word.slice(1)} you={word === "@boss"} />
      ) : (
        word
      ),
    );
}

function Discussion({
  id,
  wide,
  ten,
  back,
  visit,
  posts,
  create,
}: {
  id: number;
  wide: boolean;
  ten: boolean;
  back: () => void;
  visit: (id: number) => void;
  posts: Post[];
  create: (post: Post) => void;
}) {
  const post = posts.find((p) => p.id === id) ?? rows.post[0];
  const [joined, join] = useState<number>();
  const [split, startSplit] = useState<number>();
  const [choice, pick] = useState<number | null>();
  const question = rows.question.find((q) => q.post === post.id);
  const waiting = !!question && choice === undefined;
  const related = posts.filter((p) => p.origin?.post === id || p.id === post.origin?.post || p.id === joined);
  const source = posts.find((p) => p.id === (joined ?? post.origin?.post));
  const pieces: Piece[] = wide ? [] : rows.work.filter((w) => w.post === post.id);
  if (question && !waiting) {
    const index = pieces.findIndex((w) => w.id === question.work);
    if (index >= 0)
      pieces[index] = {
        ...pieces[index],
        state: "doing",
        last: { by: null, text: choice == null ? "已回复" : question.options[choice] },
      };
  }
  if (ten) {
    for (const w of extra) {
      pieces.push({
        ...rows.work[0],
        ...w,
        branch: null,
        result: w.state === "review" || w.state === "done" ? w.body : null,
        last: { by: w.owner, text: w.body },
      });
    }
  }
  const [expanded, expand] = useState<number[]>(ten ? [] : [3, 7]);
  const jump = (id: number) => {
    expand((ids) => (ids.includes(id) ? ids : [...ids, id]));
    requestAnimationFrame(() =>
      document
        .getElementById("c" + id)
        ?.closest(".work")
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const totals = pieces.reduce(
    (sum, w) => {
      if (w.branch) {
        sum.files += w.branch.files;
        sum.added += w.branch.added;
        sum.removed += w.branch.removed;
      }
      return sum;
    },
    { files: 0, added: 0, removed: 0 },
  );
  const [reply, setReply] = useState<number>();
  const [comments, set] = useState(() => [
    ...rows.comment.filter((c) => c.post === post.id),
    ...(ten ? extra.map((w) => ({ ...rows.comment[0], id: w.id, body: w.body })) : []),
  ]);
  const add = (body: string, parent: number | null) => {
    set([
      ...comments,
      { ...rows.comment[0], body, author: null, parent, id: comments.length + 100, created_at: post.active_at + 60000 },
    ]);
    setReply(undefined);
  };
  const fresh = (c: (typeof comments)[number]) => c.author !== null && c.created_at > (post.seen_at ?? 0);
  function branch(parent: number | null, root?: number): ReactNode {
    const kids = comments.filter(
      (c) =>
        c.parent === parent &&
        (parent !== null || (root !== undefined ? c.id === root : !pieces.some((w) => w.id === c.id))),
    );
    if (!kids.length && reply !== parent) return null;
    return (
      <>
        {kids.map((c) => (
          <Said
            key={c.id}
            id={"c" + c.id}
            face={face(
              c.author,
              waiting && c.id === question.id ? "ask" : c.id === 11 || c.id === 12 ? "work" : "rest",
            )}
            tag={post.moderator === c.author ? "版主" : undefined}
            time={clock(c.created_at)}
            now={c.id === 11 ? "正在查别处会不会重复" : c.id === 12 ? "正在改设置里的提示" : undefined}
            replies={branch(c.id)}
            fresh={fresh(c)}
            reply={
              root
                ? undefined
                : {
                    label: "回复",
                    onClick: () => {
                      startSplit(undefined);
                      setReply(c.id === reply ? undefined : c.id);
                    },
                  }
            }
            split={{
              label: "另开一帖",
              onClick: () => {
                setReply(undefined);
                startSplit(c.id === split ? undefined : c.id);
              },
            }}
            extra={
              <>
                {question?.id === c.id && (
                  <Ask
                    options={question.options}
                    best={question.best === null ? undefined : { at: question.best, label: "推荐" }}
                    picked={choice == null ? undefined : { at: choice, label: "已选" }}
                    closed={!waiting}
                    onPick={pick}
                    writer={
                      <Draft
                        kind="reply"
                        mode="answer"
                        onSend={(body) => {
                          pick(null);
                          add(body, c.id);
                        }}
                      />
                    }
                  />
                )}
                {related
                  .filter((p) => p.origin?.comment === c.id)
                  .map((p) => (
                    <Related key={p.id} post={p} why="分出" open={visit} />
                  ))}
                {split === c.id && (
                  <Draft
                    kind="reply"
                    mode="split"
                    onSend={(body) => {
                      startSplit(undefined);
                      create({
                        ...rows.post[0],
                        id: posts.length + 1,
                        n: Math.max(...posts.map((p) => p.n)) + 1,
                        body: c.body,
                        title: body || c.body,
                        origin: { post: id, comment: c.id },
                        state: "doing",
                        work: [],
                        working: [],
                        last: null,
                        section: post.section,
                      });
                    }}
                    onEscape={() => startSplit(undefined)}
                  />
                )}
              </>
            }
          >
            <Prose>
              <p>{words(c.body)}</p>
            </Prose>
          </Said>
        ))}
        {reply === parent && (
          <li>
            <Draft kind="reply" onSend={(body) => add(body, parent)} onEscape={() => setReply(undefined)} />
          </li>
        )}
      </>
    );
  }
  function piece(w: Piece) {
    const owner = face(
      w.owner,
      rows.session.some((s) => s.work === w.id && s.member === w.owner && s.state === "working")
        ? "work"
        : w.state === "done"
          ? "done"
          : "rest",
    );
    const who =
      (ten && w.id >= 17 ? long : owner.name) +
      (w.state === "done" ? " 做的" : " 来做") +
      (w.helpers.length ? "，" + w.helpers.map((id) => face(id).name).join("、") + " 帮看" : "");
    const wait = w.after.map((id) => pieces.find((item) => item.id === id)?.title).join("、");
    const line = w.result ?? (wait ? "等待" + wait : w.last?.text.replaceAll("@boss", "@你"));
    const open = expanded.includes(w.id);
    return (
      <Work
        key={w.id}
        face={owner}
        title={w.title}
        who={who}
        line={line}
        stage={w.state}
        fresh={comments.some((c) => fresh(c) && (c.id === w.id || c.parent === w.id))}
        change={
          w.branch && <Change files={w.branch.files + " 个文件"} added={w.branch.added} removed={w.branch.removed} />
        }
        open={open}
        onToggle={() => expand((ids) => (open ? ids.filter((id) => id !== w.id) : [...ids, w.id]))}
      >
        {open && (
          <>
            <Tree>{branch(null, w.id)}</Tree>
            <Draft kind="reply" onSend={(body) => add(body, w.id)} />
          </>
        )}
      </Work>
    );
  }
  const people = post.id === 1 ? [7, 4, 5, 3] : [post.moderator, ...post.working];
  const status: Record<number, string> = {
    7: waiting ? "等你回复" : "正在看回复",
    4: "正在改设置里的提示",
    5: "正在查别处会不会重复",
    3: "已回复",
  };
  const [body, list] = post.body.split("\n\n- ");
  return (
    <Page title="帖子" onBack={back} tools={<Actions post={post} join={join} />}>
      <PostLayout
        side={
          <>
            <SideSection title="在这个帖子里">
              {people.map((mid) => (
                <Person
                  key={mid}
                  face={{
                    ...face(
                      mid,
                      waiting && mid === post.moderator
                        ? "ask"
                        : post.working.includes(mid)
                          ? "work"
                          : post.result
                            ? "done"
                            : "rest",
                    ),
                    ...(wide ? { name: long } : {}),
                  }}
                  tag={mid === post.moderator ? "版主" : undefined}
                  doing={wide ? long : post.result ? "已解决" : (status[mid] ?? "正在处理")}
                />
              ))}
            </SideSection>
            {!!pieces.length && (
              <SideSection title="进度">
                {pieces.map((w) => (
                  <Step
                    key={w.id}
                    title={w.title}
                    stage={w.state}
                    label={stageText[w.state]}
                    onOpen={() => jump(w.id)}
                  />
                ))}
              </SideSection>
            )}
            {!!totals.files && (
              <SideSection title="改动">
                <Change files={totals.files + " 个文件"} added={totals.added} removed={totals.removed} />
              </SideSection>
            )}
            {!!related.length && (
              <SideSection title="相关帖子">
                {related.map((p) => (
                  <Related key={p.id} post={p} open={visit} />
                ))}
              </SideSection>
            )}
          </>
        }
      >
        <PostHead
          title={wide ? long.repeat(3) : post.title}
          meta={"你，" + clock(post.created_at) + " 发在「" + (sections[post.section ?? ""] ?? post.section) + "」"}
          result={post.result ?? undefined}
        >
          <Prose>
            <p>{body}</p>
            {list && (
              <ul>
                {list.split("\n- ").map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </Prose>
          {source && <Related post={source} why={joined ? "已并入" : "来自"} open={visit} />}
        </PostHead>
        {pieces.map(piece)}
        {wide ? (
          <Deep />
        ) : comments.some((c) => c.parent === null && !pieces.some((w) => w.id === c.id)) ? (
          <Tree>{branch(null)}</Tree>
        ) : (
          !pieces.length && <Empty>{post.result ? "版主已答" : "版主正在看这个帖子"}</Empty>
        )}
        <Draft kind="end" onSend={(body) => add(body, null)} />
      </PostLayout>
    </Page>
  );
}

function Deep() {
  const [failed, set] = useState(true);
  function nest(depth: number): ReactNode {
    return (
      <Said
        id={"level" + depth}
        face={{ ...face(depth), name: long }}
        tag="版主"
        time="12月20日 10:46"
        lit={depth === 3}
        reply={{ label: "回复", onClick: () => set(!failed) }}
        replies={depth < 6 ? nest(depth + 1) : undefined}
        failed={
          depth === 6 && failed
            ? { why: "发送失败，内容已保留", retryLabel: "重试", onRetry: () => set(false) }
            : undefined
        }
      >
        <Prose>
          <p>
            第 {depth} 层回复，核对 <code>{long}</code> 的显示。
          </p>
          {depth === 6 && (
            <>
              <pre>
                <code>{long.repeat(3)}</code>
              </pre>
              <table>
                <tbody>
                  <tr>
                    {forms.slice(0, 6).map((form) => (
                      <th key={form}>{form}</th>
                    ))}
                  </tr>
                  <tr>
                    {forms.slice(0, 6).map((form) => (
                      <td key={form}>
                        <code>{long}</code>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </>
          )}
        </Prose>
      </Said>
    );
  }
  return <Tree>{nest(1)}</Tree>;
}

function Faces() {
  return (
    <Page title="银头像">
      <div className="samples">
        <h3>四种状态</h3>
        <div className="swatches">
          {["空闲", "工作中", "等你", "已完成"].map((label, i) => (
            <div key={label}>
              <h4>{label}</h4>
              {forms.map((form) => (
                <Avatar key={form} face={{ form, name: form, light: lights[i] }} size={40} />
              ))}
            </div>
          ))}
        </div>
        <h3>200 个头像 · 前 12 个工作中</h3>
        <div className="crowd">
          {Array.from({ length: 200 }, (_, i) => (
            <Avatar
              key={i}
              face={{ name: String(i + 1), form: forms[i % forms.length], light: i < 12 ? "work" : "done" }}
              size={40}
            />
          ))}
        </div>
      </div>
    </Page>
  );
}

const pages = {
  home: "Quattro",
  post: "帖子",
  ten: "十件事",
  rows: "超长标题",
  deep: "六层回复",
  examples: "长选项与附件",
  avatars: "银头像",
  members: "成员",
  settings: "设置",
  empty: "空项目",
};
type Demo = keyof typeof pages;
function Showcase() {
  const init = new URLSearchParams(location.search).get("p") as Demo;
  const [page, go] = useState<Demo>(Object.hasOwn(pages, init) ? init : "home");
  const [post, open] = useState(1);
  const [posts, setPosts] = useState(rows.post);
  const [message, setMessage] = useState("");
  const [max, setMax] = useState(false);
  const select = (next: Demo) => {
    setMessage("");
    go(next);
  };
  const row = (name: Demo) => (
    <RailRow
      key={name}
      label={pages[name]}
      selected={page === name}
      count={name === "home" ? rows.post.filter((p) => toneOf(p) === "asking").length : undefined}
      onClick={() => {
        open(1);
        select(name);
      }}
    />
  );
  return (
    <Frame
      rail={
        <>
          <RailGroup title="本机" action={<Tool icon="plus" label="添加项目" onClick={() => select("empty")} />}>
            {row("home")}
          </RailGroup>
          <RailGroup title="组件陈列">
            {(["post", "ten", "rows", "deep", "examples", "avatars", "members", "settings", "empty"] as const).map(row)}
          </RailGroup>
        </>
      }
      notice={
        message && (
          <>
            {message} <Button onClick={() => setMessage("")}>关闭</Button>
          </>
        )
      }
      windowButtons={
        <>
          <WindowButton kind="minimize" label="最小化" onClick={() => setMessage("最小化窗口")} />
          <WindowButton
            kind={max ? "restore" : "maximize"}
            label={max ? "还原" : "最大化"}
            onClick={() => {
              setMax(!max);
              setMessage(max ? "还原窗口" : "最大化窗口");
            }}
          />
          <WindowButton kind="close" label="关闭" onClick={() => setMessage("关闭窗口")} />
        </>
      }
    >
      {page === "home" || page === "rows" ? (
        <Project
          key={page}
          wide={page === "rows"}
          open={(id) => {
            open(id);
            select("post");
          }}
        />
      ) : page === "examples" ? (
        <Examples />
      ) : page === "avatars" ? (
        <Faces />
      ) : page === "members" ? (
        <MembersSample />
      ) : page === "settings" ? (
        <SettingsSample />
      ) : page === "empty" ? (
        <Page title="Quattro Next">
          <Empty
            action={
              <Button tone="primary" onClick={() => select("home")}>
                添加项目
              </Button>
            }
          >
            还没有项目
          </Empty>
        </Page>
      ) : (
        <Discussion
          key={page + post}
          id={post}
          posts={posts}
          create={(p) => setPosts([...posts, p])}
          visit={(id) => {
            open(id);
            select("post");
          }}
          wide={page === "deep"}
          ten={page === "ten"}
          back={() => select("home")}
        />
      )}
    </Frame>
  );
}

const wanted = new URLSearchParams(location.search).get("t");
setTheme(wanted === "light" || wanted === "dark" ? wanted : "system");
createRoot(document.getElementById("root")!).render(<Showcase />);
