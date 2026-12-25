// The final version of the new look (#card-1198): one page to click through, in the app's own window, made-up work.
import "../../../apps/gui/src/styles/index.css";
import "./page.css";
import "@design/js/lib/icons.js";
import { installSurfaces } from "../../../apps/gui/src/design/surfaces";
import { HEAD, JOB, mainChat, project, threads } from "./data.js";
import { size, smallChat } from "./hq.js";
import { mountOffice } from "./office.js";
import { exchanges, names, stretches } from "./talk.js";
import shell from "./shell.html?raw";
import { F, W } from "./words.js";

const $ = (s, e = document) => e.querySelector(s);
const heads = import.meta.glob("../../people/*-head.webp", { eager: true, query: "?inline", import: "default" });
const headOf = (n) => heads[`../../people/${n}-head.webp`];
const url = new URLSearchParams(location.search);
const view = { open: "main", lang: 0, theme: "dark", size: 0, brief: false };
const folds = new Map(); // what the boss folded or opened, by thread and part


$("#root").innerHTML = shell.replace(/^<html[^>]*>/, "").replace(/\/assets\/([a-z]+)-head-[^"]*\.webp/g, (_, n) => headOf(n));
installSurfaces();

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
// curly quotes come from the Chinese font at full width: straight ones in English
const L = (x) => { const s = Array.isArray(x) ? (x[view.lang] ?? x[0]) : x; return view.lang || typeof s !== "string" ? s : s.replace(/[“”]/g, '"'); };
const T = (x) => esc(L(x));
const w = (k) => T(W[k]);
const icon = (n, size = 16) => `<span class="svgbox">${window.QIcons.icon(n, { size })}</span>`;
const face = (n, cls = "av--sm") => `<span class="av ${cls}"><img class="face" src="${headOf(HEAD[n])}" alt="" draggable="false"></span>`;
const by = (id) => threads.find((t) => t.id === id);

// ---- rows

/** design TaskRing: a sector for real counts only */
function ring(tone, { part = 0, waiting = false, running = false } = {}) {
  const a = 2 * Math.PI * part;
  const inner = waiting ? '<path d="M12 7v5l3 2"/>' : part >= 1 ? '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>'
    : part > 0 ? `<path fill="currentColor" stroke="none" d="M12 12V6A6 6 0 ${part > 0.5 ? 1 : 0} 1 ${12 + 6 * Math.sin(a)} ${12 - 6 * Math.cos(a)}Z"/>` : "";
  return `<span class="rp-ring"><svg class="task-ring ${tone} ${running ? "is-running" : ""}" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/>${inner}</svg></span>`;
}
const RING = {
  works: () => ring("accent", { running: true, part: 0.5 }),
  asks: () => ring("warn", { waiting: true }),
  next: () => ring("muted"),
  waits: () => ring("muted", { waiting: true }),
  done: () => `<span class="rp-ring good">${window.QIcons.icon("check", { size: 16 })}</span>`,
};
RING.failed = () => `<span class="rp-ring rp-bad">${window.QIcons.icon("warning", { size: 16 })}</span>`;
RING.new = RING.works; RING.idle = RING.next;
const row = ({ mark, title, sub = "", end = "", cls = "", attr = "" }) =>
  `<button type="button" class="rp-row ${cls}" ${attr}>${mark}<span class="rp-text"><span class="rp-title">${title}</span>${sub || end ? `<span class="rp-sub"><span class="rp-sub-in">${sub}</span>${end ? `<span class="rp-end">${end}</span>` : ""}</span>` : ""}</span></button>`;
const who = (n) => (n ? `${face(n)}<span class="rp-who">${n}</span>` : "");
const heading = (label, extra = "", tail = "") => `<div class="rp-heading"><h3>${label}</h3>${extra ? `<span class="rp-count">${extra}</span>` : ""}${tail}</div>`;
const section = (name, html, cls = "") => (html ? `<section class="rp-part ${cls}" data-part="${name}">${html}</section>` : "");
function fold(key, label, body, { open = false, mark = "", sub = "" } = {}) {
  const id = `${view.open}/${key}`, is = folds.get(id) ?? open;
  return `<div class="rp-fold"><button type="button" class="rp-foldline" aria-expanded="${is}" data-fold="${esc(id)}">${mark}<span class="rp-foldlabel">${label}</span>${sub ? `<span class="rp-foldsub">${sub}</span>` : ""}<span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 }) ?? ""}</span></button><div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${body}</div></div></div>`;
}
const counts = (f) => `<span class="change-counts">${f.add ? `<small class="chg-add">+${f.add}</small>` : ""}${f.del ? `<small class="chg-del">−${f.del}</small>` : ""}</span>`;
function fileRow(f) {
  const i = f.path.lastIndexOf("/"), other = f.also && by(f.also);
  return `<button type="button" class="rp-file" data-diff="${f.path}" title="${esc(f.path)}"><span class="change-status" data-kind="${f.kind}">${f.kind}</span><span class="rp-filename"><b>${esc(f.path.slice(i + 1))}</b><span>${esc(f.path.slice(0, i))}</span></span>${other ? `<span class="rp-also" title="${T(F.also(other.title))}">${window.QIcons.icon("branch", { size: 14 })}</span>` : ""}${counts(f)}</button>`;
}
const sum = (files) => counts({ add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) });
const sep = `<i class="rp-sep">·</i>`;

/** What a finished step has to show for itself. */
const passedRows = (l) => l.length ? l.map((c) => `<li class="ok">${window.QIcons.icon("check", { size: 14 })}<span>${T(c)}</span></li>`).join("") : `<li class="none"><span>${w("nochecks")}</span></li>`;
const proof = (s) => `<div class="rp-proof"><dl>
  <dt>${w("changed")}</dt><dd>${s.files.length ? s.files.map(fileRow).join("") : `<span class="none">${w("nofiles")}</span>`}</dd>
  <dt>${w("passed")}</dt><dd><ul>${passedRows(s.passed)}</ul></dd></dl></div>`;
function doneRow(s, key) {
  const said = [s.files.length ? T(F.files(s.files.length)) : "", s.passed.length ? T(F.passed(s.passed.length)) : ""].filter(Boolean).join(sep);
  const id = `${view.open}/${key}`, is = folds.get(id) ?? false;
  return `<div class="rp-fold rp-donestep">${row({ mark: RING.done(), title: T(s.title), sub: `${who(s.who)}${said ? sep + said : ""}`, cls: "is-done", attr: `aria-expanded="${is}" data-fold="${esc(id)}"` })}<div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${proof(s)}</div></div></div>`;
}
/** A step at work opens in place: what its person changed so far, and what was said about it. */
function liveRow(s) {
  const t = by(view.open), id = `${t.id}/${L(s.title)}`, is = folds.get(id) ?? false, at = s.doing[0].split(" ").at(-1);
  const files = t.files.filter((f) => f.path.endsWith(`/${at}`)), said = t.chat.filter((m) => m[0] === "to" && [m[3], ...m[4]].includes(s.who)).slice(-2);
  const more = `<div class="rp-proof"><dl><dt>${w("changed")}</dt><dd>${files.length ? files.map(fileRow).join("") : `<span class="none">${w("nofiles")}</span>`}</dd>${said.length ? `<dt>${w("saidLast")}</dt><dd>${said.map(between).join("")}</dd>` : ""}</dl></div>`;
  return `<div class="rp-fold rp-livestep">${row({ mark: s.parts ? ring("accent", { part: s.done / s.total, running: true }) : RING.works(), title: T(s.title), sub: `${who(s.who)}${sep}<span class="rp-doing">${T(s.doing)}</span>`, end: T(F.min(s.min)), attr: `aria-expanded="${is}" data-fold="${esc(id)}"` })}<div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${more}</div></div></div>`;
}
const nextRow = (s) => row({ mark: RING.next(), title: T(s.title), sub: `${s.who ? who(s.who) + sep : ""}<span class="rp-doing">${T(s.why)}</span>`, cls: "is-next", attr: "disabled" });

// ---- who sits where

/** One desk for each person: with the thread that asks, failed or runs a step of theirs. */
function seats() {
  const seen = new Map(), sit = (n, t, does, doing, min) => n && n !== "Lead" && !seen.has(n) && seen.set(n, { who: n, in: t, does, doing, min });
  const does = (d) => (/^(Reading|Opening)/.test(d) ? "read" : /^(Running|Sent|Made|Copied|Starting)/.test(d) ? "watch" : "type");
  for (const t of threads) {
    if (t.state === "asks") sit(t.ask.who, t, "ask", W.asksYou, t.min);
    if (t.state === "failed") sit(t.owner, t, "stuck", t.why, t.min);
    if (t.state === "new") sit(t.owner, t, "read", t.doing, t.min);
    for (const s of t.steps) if (s.state === "works") sit(s.who, t, does(s.doing[0]), s.doing, s.min);
  }
  return [...seen.values()];
}
const resting = () => { const at = seats().map((s) => s.who); return Object.keys(HEAD).filter((n) => n !== "Lead" && !at.includes(n)); };
const URGENT = { asks: 0, failed: 1, works: 2, new: 2, waits: 3, idle: 4 };
const rank = (t) => (t.id === justAnswered ? 0 : URGENT[t.state]);
const onFloor = () => threads.filter((t) => t.state in URGENT).sort((a, b) => rank(a) - rank(b));
function floorData() {
  const at = seats();
  return {
    groups: onFloor().map((t) => ({ id: t.id, state: { asks: "ask", failed: "failed", works: "work", new: "work" }[t.state] ?? "still" })),
    people: Object.entries(HEAD).map(([name, figure]) => { const s = at.find((x) => x.who === name); return { name, figure, at: s?.in.id ?? null, does: s?.does ?? (name === "Lead" ? "type" : "free"), ...(name === "Lead" ? { lead: true } : {}) }; }),
  };
}
let justAnswered = null, answerRest = 0;
/** The words under a group of desks: its title, and why it looks as it does. */
function label(id) {
  if (id === "lead") return { title: T(JOB.Lead), note: w("leadNote") };
  if (id === "free") return { title: T(F.free(resting().length)), note: "" };
  const t = by(id); if (!t) return null;
  const n = seats().filter((s) => s.in === t).length;
  const note = t.state === "asks" ? w("asksShort") : t.state === "failed" ? w("failed") : t.state === "waits" ? T(F.waitsFor((by(t.after) ?? t).title)) : t.state === "idle" ? w("nobody") : T(F.atWork(n)) + (t.min ? sep + T(F.min(t.min)) : "");
  if (justAnswered === id) return { title: T(t.title), note: T(F.goesOn(t.owner)), tone: "good" };
  return { title: T(t.title), note, tone: { asks: "warn", failed: "bad" }[t.state] ?? "", ask: t.state === "asks" };
}

// ---- the panel: in Headquarters the team, in a thread its goal, steps and changes

const top = (mark, words, count) => `<div class="rp-top">${mark}<b>${words}</b><span class="rp-count">${count}</span></div>`;
function threadPage(t) {
  const live = t.steps.filter((s) => s.state === "works"), next = t.steps.filter((s) => s.state === "next"), fin = t.steps.filter((s) => s.state === "done");
  const state = top(RING[t.state](), w(t.state), t.steps.length && t.state !== "done" ? T(F.steps(fin.length, t.steps.length)) : t.state === "done" ? `${t.time}${sep}${T(F.took(t.min))}` : "");
  const owner = `<div class="rp-owner">${t.owner ? `${face(t.owner, "")}<b>${t.owner}</b><span>${w("owner")}</span>${t.doing ? `<span class="rp-end">${T(t.doing)}</span>` : ""}` : `<span>${w("noOwner")}</span>`}</div>`;
  const finished = fin.length ? fold("fin", T(F.finished(fin.length)), fin.map((s, i) => doneRow(s, `s${i}`)).join(""), { mark: RING.done() }) : "";
  const headHtml = state + briefPart(t) + owner + (t.state === "failed" ? `<div class="rp-ask rp-failed"><p>${T(t.why)}</p><div class="rp-ask-foot"><span class="rp-sub-in">${T(t.kept)}</span><button type="button" class="btn mini" data-again="${t.id}">${w("again")}</button></div></div>` : "");
  if (t.state === "done") return headHtml + section("proof", heading(w("checks")) + `<ul class="rp-checks">${passedRows(t.passed)}</ul>`) + changes(t) + section("steps", finished);
  return headHtml +
    section("live", live.length ? heading(w("works"), live.length) + live.map(liveRow).join("") : "") +
    section("next", next.length ? heading(w("next"), next.length) + next.map(nextRow).join("") : "") +
    section("steps", finished) + changes(t) +
    (t.steps.length ? "" : `<p class="rp-quiet">${t.owner ? T(F.noSteps(t.owner)) : w("noStepsIdle")}</p>`);
}
function changes(t) {
  const max = 6, first = t.files.slice(0, max), others = t.files.slice(max);
  return t.files.length ? section("changes", heading(w("changes"), T(F.files(t.files.length)), sum(t.files)) + first.map(fileRow).join("") + (others.length ? fold("files", T(F.more(others.length)), others.map(fileRow).join("")) : "")) : "";
}
const memberRow = (s) => row({ mark: face(s.who, ""), title: `${s.who}<i>${T(JOB[s.who])}</i>`, sub: `<span class="rp-doing">${T(s.doing)}</span>`, end: s.min ? T(F.min(s.min)) : "", cls: `rp-person ${s.does === "ask" ? "is-ask" : s.does === "stuck" ? "is-stuck" : ""}`, attr: `data-open="${s.in.id}" title="${T(s.in.title)}"` });
const person = (n) => `<span class="rp-rest-one" title="${T(JOB[n])}">${face(n, "")}<span>${n}</span></span>`;
function teamPage() {
  const live = seats(), free = resting();
  return top("", w("members"), Object.keys(HEAD).length) +
    section("live", live.length ? heading(w("works"), live.length) + live.map(memberRow).join("") : "") +
    section("free", free.length ? heading(w("free"), free.length) + `<div class="rp-resting">${free.map(person).join("")}</div>` : "") +
    `<button type="button" class="rp-foldline rp-add">${icon("plus", 16)}<span class="rp-foldlabel">${w("addMember")}</span></button>`;
}

// ---- the project's own pages: they open where the chat is, under the floor, from the four words below the threads

let pageOpen = null;
const PLACES = [["files", "folder"], ["commits", "history"], ["library", "book"], ["settings", "gear"]];
function openPage(kind, what) {
  pageOpen = kind;
  $(".rp-page")?.remove();
  left();
  $(".conversation").inert = !!kind;
  if (!kind) return;
  const p = document.createElement("section");
  p.className = "rp-page";
  const line = (a, b, c = "") => `<div class="rp-line"><span class="rp-text"><span class="rp-title">${a}</span>${b ? `<span class="rp-sub">${b}</span>` : ""}</span><span class="rp-end">${c}</span></div>`;
  const body = {
    files: () => `<div class="rp-tree">${project.files.map(([f, d]) => (/\./.test(f) ? `<button type="button" class="rp-file" style="--d:${d - 1}" data-diff="${f}">${icon("file")}<span class="rp-filename"><b>${esc(f.split("/").pop())}</b></span></button>` : `<div class="rp-file" style="--d:${d - 1}">${icon("folder")}<span class="rp-filename"><b>${esc(f.split("/").pop())}</b></span></div>`)).join("")}</div>`,
    commits: () => project.commits.map(([m, n, at]) => line(T(m), `${face(n, "")}${n}`, at)).join(""),
    library: () => project.library.map(([a, b]) => line(T(a), T(b))).join(""),
    settings: () => project.settings.map(([a, b]) => line(T(a), "", T(b))).join(""),
    diff: () => `<div class="diff-scroll"><div class="diff-lines"><div class="rp-code ctx">export function Checkout() {</div><div class="rp-code del">  return &lt;Steps pages={3} /&gt;;</div><div class="rp-code ins">  return (</div><div class="rp-code ins">    &lt;OnePage&gt;</div><div class="rp-code ins">      &lt;Address /&gt;</div><div class="rp-code ins">      &lt;Payment /&gt;</div><div class="rp-code ins">    &lt;/OnePage&gt;</div><div class="rp-code ins">  );</div><div class="rp-code ctx">}</div></div></div>`,
  }[kind]();
  p.innerHTML = `<header><h2>${what ? esc(what) : w(kind)}</h2><button type="button" class="ib mini" data-close aria-label="${w("close")}" title="${w("close")} (Esc)">${icon("close")}</button></header><div class="rp-page-in">${body}</div>`;
  $(".main-body").append(p);
}

// ---- the window around it

const main = $(".main-card"), pane = $(".thread-pane"), panel = $(".panel"), stream = $(".stream"), history = $(".history");
const YOU = $(".message.own .av").outerHTML;
$(".thread-pane-head").insertAdjacentHTML("afterend", `<div class="rp-hq"></div>`);
pane.insertAdjacentHTML("beforeend", `<nav class="rp-places"></nav>`);
for (const x of [".tool", ".folder-actions", ".find-trigger"]) $(`.group-head ${x}`)?.remove();
main.classList.add("with-threads"); main.prepend(pane);
panel.classList.add("rp"); panel.innerHTML = `<div class="rp-scroll"></div>`;
$(".group-head h2").insertAdjacentHTML("beforebegin", `<button type="button" class="rp-back" data-open="main"></button>`);

// the words of the window itself, in the chosen language
const FRAME = [];
{ const known = new Map([["Search", "搜索"], ["Decisions", "决定"], ["This computer", "这台电脑"], ["Remote control", "远程控制"], ["You", "你"], ["Shop", "商店"], ["Garden planner", "花园规划"], ["Tax letters", "税务信件"]]);
  const walk = document.createTreeWalker($("#root"), NodeFilter.SHOW_TEXT); while (walk.nextNode()) { const zh = known.get(walk.currentNode.data.trim()); if (zh) FRAME.push([walk.currentNode, walk.currentNode.data, zh]); } }
if (innerWidth < 1100) { $(".desktop").classList.add("no-panel"); $(".dock-toggle")?.setAttribute("aria-expanded", "false"); }

let query = "";
function left() {
  const last = (t) => (t.state === "asks" ? t.ask.text : t.state === "failed" ? t.why : (t.chat.at(-1)?.[2] ?? t.title));
  const one = (t) => `<button type="button" class="nav-row group-row thread-row ${view.open === t.id ? "selected chosen" : ""}" data-open="${t.id}" ${view.open === t.id ? 'aria-current="page"' : ""}><span class="thread-top"><span class="clip fill thread-title">${T(t.title)}</span><time>${t.time}</time></span><span class="thread-last" ${t.state === "asks" ? 'data-need="ask"' : t.state === "failed" ? 'data-need="failed"' : ""}><span class="clip fill">${T(last(t))}</span></span></button>`;
  const part = (k, name, l) => (l.length ? `<section data-part="${k}"><h3>${name} <span>${l.length}</span></h3>${l.map(one).join("")}</section>` : "");
  const of = (...s) => threads.filter((t) => s.includes(t.state) && L(t.title).toLowerCase().includes(query));
  const n = seats().length, ask = threads.filter((t) => t.state === "asks").length;
  $(".rp-hq").innerHTML = `<button type="button" class="rp-hqrow ${view.open === "main" ? "is-on" : ""}" data-open="main"><span class="rp-hqicon">${icon("grid", 18)}</span><span class="rp-text"><b>${w("main")}</b><span>${n ? T(F.atWork(n)) : w("allFree")}</span></span></button>`;
  $(".thread-list").innerHTML = part("needs", w("asks"), of("asks")) + part("failed", w("failed"), of("failed")) + part("busy", w("works"), of("works", "new")) + part("still", w("waits"), of("waits", "idle")) + part("done", w("done"), of("done"));
  $(".rp-places").innerHTML = PLACES.map(([k, i]) => `<button type="button" data-place="${k}" aria-pressed="${pageOpen === k}">${icon(i)}<span>${w(k === "settings" ? "settingsShort" : k)}</span></button>`).join("");
  const badge = $(".inbox .counter"); badge.textContent = ask; badge.style.visibility = ask ? "" : "hidden";
}
const picks = {};
/** The question with its answers: the same card in the thread and on the floor. */
function decision(t) {
  if (!t.ask) return "";
  const pick = picks[t.id] ?? null;
  return `<section class="decision open" data-of="${t.id}"><div class="decision-heading"><span class="decision-status">${icon("choice")}${w("yours")}</span></div><h3>${T(t.ask.text)}</h3><div class="decision-answers"><div class="choices" role="radiogroup">${t.ask.choices.map((c, i) => `<button type="button" role="radio" class="choice" aria-checked="${pick === i}" data-pick="${i}"><span class="choice-letter">${"AB"[i]}</span><span class="choice-label">${T(c)}</span><span class="choice-mark">${icon("check")}</span></button>`).join("")}</div><div class="decision-foot"><label class="decision-entry"><textarea class="decision-reply" rows="1" placeholder="${w("own")}"></textarea></label><button type="button" class="btn primary" data-confirm ${pick === null ? "disabled" : ""}>${w("confirm")}</button></div></div></section>`;
}
// ---- the goal on top of a thread's panel. A click opens what it began with, every part can be changed
let editing = null;
const textOf = (t, k) => (k === "goal" ? L(t.goal) : t.brief[k].map(L).join("\n"));
const editor = (t, k) => `<div class="rp-edit"><textarea rows="${Math.max(2, textOf(t, k).split("\n").length + 1)}">${esc(textOf(t, k))}</textarea><div><button type="button" class="btn mini" data-cancel>${w("cancel")}</button><button type="button" class="btn primary mini" data-save>${w("save")}</button></div></div>`;
function briefPart(t) {
  const b = (t.brief ??= { words: t.chat[0]?.[0] === "you" ? t.chat[0].slice(1) : null, done: [] });
  const part = (k, name, html) => `<div class="rp-bpart"><dt>${w(name)}</dt><dd>${editing === k ? editor(t, k) : html + (k ? `<button type="button" class="tool mini" data-edit="${k}" title="${w("edit")}" aria-label="${w("edit")}">${icon("edit", 14)}</button>` : "")}</dd></div>`;
  const edits = editing === "goal";
  return `<div class="rp-brief">${edits ? editor(t, "goal") : ""}<div class="rp-goalline" ${edits ? "hidden" : ""}><button type="button" class="rp-goal" data-brief aria-expanded="${view.brief}"><span>${T(t.state === "done" ? t.result : t.goal)}</span><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button>${t.state === "done" ? "" : `<button type="button" class="tool mini" data-edit="goal" title="${w("editGoal")}" aria-label="${w("editGoal")}">${icon("edit", 14)}</button>`}</div>
  <div class="unfold ${view.brief ? "is-open" : ""}" ${view.brief ? "" : "inert"}><div><dl>
    ${t.state === "done" ? `<div class="rp-bpart"><dt>${w("goal")}</dt><dd><span>${T(t.goal)}</span></dd></div>` : ""}
    ${part("done", "doneWhen", b.done.length ? `<ul>${b.done.map((x) => `<li>${T(x)}</li>`).join("")}</ul>` : `<span class="none">${w("notSaid")}</span>`)}
    ${b.words ? part("", "words", `<span>${T(b.words[1])}</span>`) : ""}
    ${b.changed ? `<p class="rp-told">${T(F.told(t.owner ?? L(W.main)))}</p>` : ""}
  </dl></div></div></div>`;
}
function saveBrief() {
  const t = by(view.open), text = $(".rp-edit textarea").value.trim();
  if (editing === "goal") { if (text) t.goal = text; } else t.brief[editing] = text.split("\n").filter(Boolean);
  t.brief.changed = true; editing = null; side();
}
// ---- what members say to each other: one quiet line where it happened, the messages under it
const between = ([, at, text, from, to]) => `<div class="rp-between">${face(from, "")}<div><span class="rp-title"><b>${from}</b><i>${to.join(", ")}</i><time>${at}</time></span><p>${T(text)}</p></div></div>`;
function talkLine(l) {
  const x = exchanges(l), who = names(l), last = l.at(-1), id = `${view.open}/talk/${l[0][1]}${l[0][3]}${l.length}`, is = folds.get(id) ?? false;
  return `<div class="rp-talk"><button type="button" class="rp-foldline" aria-expanded="${is}" data-fold="${esc(id)}"><span class="rp-stack">${who.slice(0, 3).map((n) => face(n, "")).join("")}</span><span class="rp-foldlabel">${T(F.people(who))}</span><span class="rp-foldsub">${T(F.said(l.length))}${sep}${x.length > 1 ? `${last[3]}: ` : ""}${T(last[2])}</span><time>${last[1]}</time><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button><div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${x.map((g) => `<section>${x.length > 1 ? `<h4>${T(F.people(names(g)))}</h4>` : ""}${g.map(between).join("")}</section>`).join("")}</div></div></div>`;
}

// ---- the chat
const threadLine = (at, t, kind) => `<button type="button" class="rp-event" data-open="${t.id}">${kind === "failed" ? RING.failed() : kind === "done" ? RING.done() : ring("accent", { part: 0.5 })}<span class="rp-title">${T(F[kind](L(t.title)))}</span><time>${at}</time></button>`;
/** What went on while the boss was away: one line, open for the threads behind it. */
function awayLine(l) {
  const n = (k) => l.filter((e) => e[0] === k).length, id = "main/away", is = folds.get(id) ?? false;
  return `<div class="vrow rp-talk"><button type="button" class="rp-foldline" aria-expanded="${is}" data-fold="${id}">${icon("history", 16)}<span class="rp-foldlabel">${T(F.away(n("done"), n("failed")))}</span><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button><div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${l.map(([k, at, x]) => threadLine(at, by(x), k)).join("")}</div></div></div>`;
}
function chat() {
  const t = by(view.open), hq = view.open === "main", blank = view.open === "blank";
  $(".group-head h2").textContent = t ? L(t.title) : L(blank ? W.newThread : W.main);
  $(".rp-back").innerHTML = hq ? "" : `${w("main")}${window.QIcons.icon("chevron-right", { size: 14 })}`;
  main.dataset.at = hq ? "hq" : "thread";
  const say = (x) => {
    const [n, at, text] = x;
    if (n === "away") return at.every((e) => by(e[2])) ? awayLine(at) : "";
    if (n === "fold") return `<div class="vrow">${talkLine(at)}</div>`;
    if (n === "event") return by(text) ? `<div class="vrow">${threadLine(at, by(text), "opened")}</div>` : "";
    if (n === "you") return `<div class="vrow"><article class="message own"><div class="message-in"><div class="own-row"><div class="own-content"><div class="text bubble"><p class="md-block">${T(text)}</p></div></div>${YOU}</div><div class="receipt"><time>${at}</time></div></div></article></div>`;
    return `<div class="vrow"><article class="message">${face(n, "")}<div class="message-in"><div class="by"><b>${n}</b>${n === "Lead" ? "" : `<small class="clip sender-role">${T(JOB[n])}</small>`}<time>${at}</time></div>${text ? `<div class="text"><p class="md-block">${T(text)}</p></div>` : decision(t)}</div></article></div>`;
  };
  const list = t?.chat ?? (view.size < 0 ? smallChat : view.size > 1 ? mainChat.slice(0, -5) : mainChat);
  stream.innerHTML = blank ? `<div class="rp-blank"><h2>${w("blank")}</h2><p>${w("blankSub")}</p></div>` : stretches(list).map(say).join("");
  $(".composer textarea").placeholder = L(blank ? W.blankWrite : hq ? W.writeHq : W.write);
}
const now = "20:04";
/** By hand: the first message is the whole form. The thread is there at once, the owner a moment later. */
async function send(box) {
  const text = box.value.trim(); if (!text) return;
  box.value = "";
  const t0 = by(view.open);
  if (view.open !== "blank") {
    const l = t0?.chat ?? (view.size < 0 ? smallChat : mainChat);
    l.push(["you", now, text]); chat(); bottom(true); return;
  }
  const cut = text.split(/[.。?？!！\n]/)[0].slice(0, 60), id = `own${threads.length}`, owner = resting()[0] ?? "Lead";
  const t = { id, state: "new", owner: null, time: now, min: 0, title: cut, goal: cut, doing: W.findOwner, steps: [], files: [], chat: [["you", now, text]] };
  threads.unshift(t); go(id);
  await wait(1600);
  Object.assign(t, { owner, doing: ["Reading your message", "正在看你的消息"] }); t.chat.push([owner, now, ["I have it. I begin now.", "收到，现在开始。"]]);
  draw(); if (view.open === id) bottom(true);
}
/** What was just opened in the chat stays above the message field. */
function reveal(el) {
  setTimeout(() => { const under = el.getBoundingClientRect().bottom + 12 - $(".composer").getBoundingClientRect().top, room = el.getBoundingClientRect().top - office.bottom() - 24; if (under > 0) history.scrollBy({ top: Math.min(under, room), behavior: still() ? "auto" : "smooth" }); }, still() ? 0 : 240);
}
const bottom = (smooth) => history.scrollTo({ top: history.scrollHeight, behavior: smooth && !still() ? "smooth" : "auto" });

function side(moved) {
  const s = $(".rp-scroll"), keep = moved ? 0 : s.scrollTop, t = by(view.open);
  s.innerHTML = `<div class="rp-pagebody">${t ? threadPage(t) : view.open === "blank" ? `<p class="rp-quiet rp-first">${w("blankPanel")}</p>` : teamPage()}</div>`;
  s.scrollTop = keep;
  if (moved && !still()) s.firstChild.animate([{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 140, easing: "cubic-bezier(0.2, 0.72, 0.2, 1)" });
}
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function draw(moved = false) {
  const root = document.documentElement;
  root.dataset.theme = view.theme === "dark" ? "dark" : "paper"; root.lang = view.lang ? "zh" : "en";
  for (const [node, ...x] of FRAME) node.data = L(x);
  $(".thread-find input").placeholder = L(W.find); { const b = $(".thread-pane-head .ib"); b.title = L(W.newThread); b.setAttribute("aria-label", b.title); }
  left(); chat(); side(moved); strip();
  office.set(floorData()); office.words();
  if (moved) { office.look(by(view.open) ? view.open : null); bottom(); }
}

// ---- movement
const wait = (ms) => new Promise((r) => setTimeout(r, still() ? 0 : ms));
const close = (el) => { el.style.overflow = "hidden"; return still() ? Promise.resolve() : el.animate([{ height: `${el.offsetHeight}px`, opacity: 1 }, { height: 0, opacity: 0 }], { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" }).finished; };
let busy = false;
/** A step is done: its ring fills to a check, the row rests a moment, folds, and the finished line counts it. Its person walks off. */
async function finishStep() {
  const runs = (x) => x?.steps.some((s) => s.state === "works"), t = runs(by(view.open)) ? by(view.open) : threads.find((x) => x.state === "works" && runs(x));
  if (busy || !t) return;
  const i = t.steps.findIndex((s) => s.state === "works"), s = t.steps[i], el = view.open === t.id && $(".rp-part[data-part='live'] .rp-row");
  busy = true;
  if (el) {
    el.classList.add("is-finishing");
    $(".rp-ring", el).outerHTML = RING.done().replace("rp-ring", "rp-ring just");
    await wait(700);
    el.style.minHeight = 0; await close(el.closest(".rp-fold"));
  }
  t.steps.splice(i, 1); t.steps.push({ state: "done", title: s.title, who: s.who, files: t.files.slice(0, 2), passed: [["Types", "类型"], ["Unit tests, 212", "单元测试 212 项"]] });
  begin(t.steps.find((x) => x.state === "next" && x.who));
  if (t.steps.every((x) => x.state === "done")) Object.assign(t, { state: "done", time: now, result: t.goal, passed: [["Types", "类型"], ["Unit tests, 212", "单元测试 212 项"]] });
  busy = false;
  draw();
  if (el) $("[data-part='steps'] > .rp-fold > .rp-foldline")?.classList.add("just");
}
const begin = (s) => s && Object.assign(s, { state: "works", doing: ["Reading what is there", "正在看现有内容"], min: 1 });
async function answered(card) {
  const t = by(card.dataset.of), text = $(".decision-reply", card).value.trim() || t.ask.choices[picks[t.id]];
  await close(card);
  const who = t.ask.who;
  delete t.ask; t.state = "works"; delete picks[t.id];
  const next = t.steps.filter((s) => s.state === "next");
  next.forEach((s, i) => (i ? (s.why = W.nextUp) : begin(s)));
  t.chat = [...t.chat.filter((m) => m[2]), ["you", now, text], [who, now, ["Thank you, I go on with that.", "谢谢，我按这个继续。"]]];
  justAnswered = t.id; office.ask(null); draw(); if (view.open === t.id) bottom(true);
  clearTimeout(answerRest); answerRest = setTimeout(() => { justAnswered = null; office.set(floorData()); office.words(); }, 2200);
}
function again(t) {
  const s = t.steps.find((x) => x.state === "next"); begin(s); s.doing = ["Sent 121 of 214", "已发 121 / 214"];
  t.state = "works"; t.chat.push(["you", now, W.again], [t.owner, now, ["The server answers again. I send the other 94.", "服务器恢复了，我补发剩下的 94 封。"]]);
  draw(); bottom(true);
}

// ---- the line above the window: only what stands in for a real project's size, its settings, and time that passes
const SIZES = [[-1, ["3 members", "3 名成员"]], [0, ["14", "14"]], [1, ["40", "40"]], [2, ["All free", "全部空闲"]]];
function strip() {
  const b = (on, attr, text) => `<button type="button" class="${on ? "on" : ""}" aria-pressed="${on}" ${attr}>${T(text)}</button>`;
  $("#strip").innerHTML = SIZES.map(([k, x]) => b(k === view.size, `data-size="${k}"`, x)).join("") + `<i></i>` + b(false, "data-play", ["Finish a step", "完成一步"]) + `<i></i>` + b(false, "data-theme-next", view.theme === "dark" ? ["Light", "浅色"] : ["Dark", "深色"]) + b(false, "data-lang", view.lang ? "English" : "中文");
}
function go(id) {
  if (pageOpen) openPage(null);
  editing = null; view.brief = false; office.ask(null); view.open = id;
  draw(true);
  if (id === "blank") $(".composer textarea").focus();
}

const office = mountOffice($(".main-body"), history, {
  flat: url.has("flat"), theme: () => view.theme, headOf, label, word: (k) => L(W[k]), decision: (id) => decision(by(id)), esc,
  tip: (n) => { const s = seats().find((x) => x.who === n); return n === "Lead" ? `<b>Lead</b>${w("leadNote")}` : `<b>${n}</b>${s ? T(s.doing) : w("free")}`; },
  open: (id) => go(id === view.open ? "main" : id), home: () => view.open !== "main" && go("main"),
  person: (n) => { const s = seats().find((x) => x.who === n); go(s && s.in.id !== view.open ? s.in.id : "main"); },
  free: () => { if (view.open !== "main") go("main"); const f = $("[data-part='free']"); f?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); f?.classList.add("rp-look"); },
});

document.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const d = b.dataset, unfold = (is) => { b.setAttribute("aria-expanded", is); const u = b.nextElementSibling; u.classList.toggle("is-open", is); u.inert = !is; };
  if (d.size) { view.size = +d.size; size(view.size); go("main"); }
  else if (d.lang !== undefined) { view.lang = 1 - view.lang; if (pageOpen) openPage(null); draw(); }
  else if (d.themeNext !== undefined) { view.theme = view.theme === "dark" ? "light" : "dark"; draw(); office.theme(view.theme); }
  else if (d.play !== undefined) finishStep();
  else if (d.fold) { const is = b.getAttribute("aria-expanded") !== "true"; folds.set(d.fold, is); unfold(is); if (is && b.closest(".stream")) reveal(b.closest(".vrow")); }
  else if (d.again) again(by(d.again));
  else if (d.open) go(d.open);
  else if (d.pick) { const c = b.closest(".decision"), t = by(c.dataset.of); picks[t.id] = +d.pick; for (const x of c.querySelectorAll(".choice")) x.setAttribute("aria-checked", x === b); $("[data-confirm]", c).disabled = false; }
  else if (d.confirm !== undefined) answered(b.closest(".decision"));
  else if (d.brief !== undefined) { view.brief = !view.brief; b.setAttribute("aria-expanded", view.brief); const u = $(".rp-brief .unfold"); u.classList.toggle("is-open", view.brief); u.inert = !view.brief; }
  else if (d.edit) { editing = d.edit; side(); const x = $(".rp-edit textarea"); x.focus(); x.select(); }
  else if (d.save !== undefined) saveBrief();
  else if (d.cancel !== undefined) { editing = null; side(); }
  else if (d.diff) openPage("diff", d.diff);
  else if (d.place) openPage(pageOpen === d.place ? null : d.place);
  else if (d.close !== undefined) openPage(null);
  else if (b.matches(".search-trigger")) $(".thread-find input").focus();
  else if (b.matches(".inbox")) { const t = threads.find((x) => x.state === "asks"); if (t) go(t.id); }
  else if (b.matches(".dock-toggle")) { const off = $(".desktop").classList.toggle("no-panel"); b.setAttribute("aria-expanded", !off); }
});
document.addEventListener("input", (e) => {
  if (e.target.matches(".decision-reply")) { const c = e.target.closest(".decision"); $("[data-confirm]", c).disabled = !e.target.value.trim() && picks[c.dataset.of] === undefined; }
  if (e.target.matches(".thread-find input")) { query = e.target.value.trim().toLowerCase(); left(); }
  if (e.target.matches(".composer textarea")) $(".composer .send").disabled = !e.target.value.trim();
});
$(".thread-pane-head .ib").dataset.open = "blank";
$(".composer .send").addEventListener("click", () => send($(".composer textarea")));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (editing) { editing = null; side(); } else if (office.ask()) office.ask(null); else if (pageOpen) openPage(null); }
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  if (e.target.matches(".rp-edit textarea") && e.ctrlKey) { e.preventDefault(); saveBrief(); }
  if (e.target.matches(".composer textarea")) { e.preventDefault(); send(e.target); }
});

view.lang = url.get("lang") === "zh" ? 1 : 0; view.theme = url.get("theme") ?? "dark"; view.size = +(url.get("size") ?? 0); size(view.size);
go(url.get("open") ?? "main");
