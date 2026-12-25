// The right panel for "a thread is a task" (#card-1179): a clickable page in the app's own window, made-up work.
import "../../../apps/gui/src/styles/index.css";
import "./page.css";
import "@design/js/lib/icons.js";
import { installSurfaces } from "../../../apps/gui/src/design/surfaces";
import { cards, HEAD, JOB, mainChat, project, threads } from "./data.js";
import { events, LAST, size, smallChat } from "./hq.js";
import { exchanges, names, stretches, TALK } from "./talk.js";
import shell from "./shell.html?raw";
import fewRoom from "./room-few.html?raw";
import { F, W } from "./words.js";

const $ = (s, e = document) => e.querySelector(s);
const heads = import.meta.glob("../../people/*-head.webp", { eager: true, query: "?inline", import: "default" });
const headOf = (n) => heads[`../../people/${n}-head.webp`];
const url = new URLSearchParams(location.search);
const view = { open: "checkout", on: true, lang: 0, theme: "dark", narrow: false, today: false, size: 0, office: false, missing: false, members: null, apart: false };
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
const count = (t, s) => t.steps.filter((x) => x.state === s).length;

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
RING.new = RING.works; RING.idle = RING.next;
const row = ({ mark, title, sub = "", end = "", cls = "", attr = "" }) =>
  `<button type="button" class="rp-row ${cls}" ${attr}>${mark}<span class="rp-text"><span class="rp-title">${title}</span>${sub || end ? `<span class="rp-sub"><span class="rp-sub-in">${sub}</span>${end ? `<span class="rp-end">${end}</span>` : ""}</span>` : ""}</span></button>`;
const who = (n) => (n ? `${face(n)}<span class="rp-who">${n}</span>` : "");
const heading = (label, extra = "", tail = "") => `<div class="rp-heading"><h3>${label}</h3>${extra ? `<span class="rp-count">${extra}</span>` : ""}${tail}</div>`;
const section = (name, html, cls = "") => (html ? `<section class="rp-part ${cls}" data-part="${name}">${html}</section>` : "");
function fold(key, label, body, { open = false, mark = "", sub = "" } = {}) {
  const id = `${view.on ? view.open : "off"}/${key}`, is = folds.get(id) ?? open;
  return `<div class="rp-fold"><button type="button" class="rp-foldline" aria-expanded="${is}" data-fold="${esc(id)}">${mark}<span class="rp-foldlabel">${label}</span>${sub ? `<span class="rp-foldsub">${sub}</span>` : ""}<span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 }) ?? ""}</span></button><div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${body}</div></div></div>`;
}
const counts = (f) => `<span class="change-counts">${f.add ? `<small class="chg-add">+${f.add}</small>` : ""}${f.del ? `<small class="chg-del">−${f.del}</small>` : ""}</span>`;
function fileRow(f) {
  const i = f.path.lastIndexOf("/"), other = f.also && by(f.also);
  return `<button type="button" class="rp-file" data-diff="${f.path}" title="${esc(f.path)}"><span class="change-status" data-kind="${f.kind}">${f.kind}</span><span class="rp-filename"><b>${esc(f.path.slice(i + 1))}</b><span>${esc(f.path.slice(0, i))}</span></span>${other ? `<span class="rp-also" title="${T(F.also(other.title))}">${window.QIcons.icon("branch", { size: 14 })}</span>` : ""}${counts(f)}</button>`;
}
const sum = (files) => counts({ add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) });
const sep = `<i class="rp-sep">·</i>`;

/** What a finished step has to show for itself. `data-missing`: what Quattro does not record yet. */
const passedRows = (l) => l.length ? l.map((c) => `<li class="ok">${window.QIcons.icon("check", { size: 14 })}<span>${T(c)}</span></li>`).join("") : `<li class="none"><span>${w("nochecks")}</span></li>`;
const untriedRows = (l) => l.map((c) => `<li class="open"><i></i><span>${T(c)}</span></li>`).join("");
const proof = (s) => `<div class="rp-proof"><dl>
  <dt>${w("changed")}</dt><dd>${s.files.length ? s.files.map(fileRow).join("") : `<span class="none">${w("nofiles")}</span>`}</dd>
  <dt>${w("passed")}</dt><dd><ul>${passedRows(s.passed)}</ul></dd>
  ${s.untried.length ? `<dt>${w("untried")}</dt><dd data-missing><ul>${untriedRows(s.untried)}</ul></dd>` : ""}</dl></div>`;
function doneRow(s, key) {
  const said = [s.files.length ? T(F.files(s.files.length)) : "", s.passed.length ? T(F.passed(s.passed.length)) : "", s.untried.length ? T(F.untried(s.untried.length)) : ""].filter(Boolean).join(sep);
  const id = `${view.on ? view.open : "off"}/${key}`, is = folds.get(id) ?? false;
  return `<div class="rp-fold rp-donestep">${row({ mark: RING.done(), title: T(s.title), sub: `${who(s.who)}${said ? sep + said : ""}`, cls: "is-done", attr: `aria-expanded="${is}" data-fold="${esc(id)}"` })}<div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${proof(s)}</div></div></div>`;
}
const liveRow = (s, i) => row({ mark: s.parts ? ring("accent", { part: s.done / s.total, running: true }) : RING.works(), title: T(s.title), sub: `${who(s.who)}${sep}<span class="rp-doing">${T(s.doing)}</span>`, end: T(F.min(s.min)), attr: `data-task data-step="${i}"` });
const nextRow = (s) => row({ mark: RING.next(), title: T(s.title), sub: `${s.who ? who(s.who) + sep : ""}<span class="rp-doing">${T(s.why)}</span>`, cls: "is-next", attr: "data-task" });
const askCard = (t, link) => `<div class="rp-ask"><div class="rp-ask-top">${icon("choice", 14)}<span>${w("yours")}</span><span class="rp-end">${T(F.min(t.min))}</span></div><p>${T(t.ask.text)}</p>
  <div class="rp-ask-foot"><span class="rp-sub-in">${link ? `<button type="button" class="rp-link" data-open="${t.id ?? ""}">${T(t.title)}</button>` : `${face(t.ask.who)}<span>${T(F.asks(t.ask.who))}${sep}${T(F.holds(t.ask.holds))}</span>`}</span><button type="button" class="btn primary mini" data-answer="${t.id ?? ""}">${w("answer")}</button></div></div>`;

let pageOpen = null;

// ---- the panel's pages

const PLACES = [["files", "folder"], ["commits", "history"], ["library", "book"], ["settings", "gear"]];
const places = () => `<div class="rp-places" role="toolbar" aria-label="${T(["Project", "项目"])}">${PLACES.map(([k, i]) => `<button type="button" class="ib mini" data-place="${k}" title="${w(k)}" aria-label="${w(k)}" aria-pressed="${pageOpen === k}">${icon(i)}</button>`).join("")}</div>`;
const top = (mark, words, count) => `<div class="rp-top">${mark}<b>${words}</b><span class="rp-count">${count}</span></div>`;

function threadPage(t) {
  const live = t.steps.filter((s) => s.state === "works"), next = t.steps.filter((s) => s.state === "next"), fin = t.steps.filter((s) => s.state === "done");
  const state = [RING[t.state](), w(t.state), t.steps.length && t.state !== "done" ? T(view.narrow ? F.parts(fin.length, t.steps.length) : F.steps(fin.length, t.steps.length)) : t.state === "done" ? `${t.time}${sep}${T(F.took(t.min))}` : ""];
  const head = `${top(...state)}<header class="rp-head">${t.state === "done" ? `<p class="rp-goal">${T(t.result)}</p>` : ""}<div class="rp-owner">${t.owner ? `${face(t.owner, "")}<b>${t.owner}</b><span>${w("owner")}</span>${t.doing ? `<span class="rp-end">${T(t.doing)}</span>` : ""}` : `<span>${w("noOwner")}</span>`}</div></header>`;
  const finished = fin.length ? fold("fin", T(F.finished(fin.length)), fin.map((s, i) => doneRow(s, `s${i}`)).join(""), { mark: RING.done() }) : "";
  if (t.state === "done")
    return head + section("proof", heading(w("checks")) + `<ul class="rp-checks">${passedRows(t.passed)}<li class="label" data-missing>${t.untried.length ? w("untried") : ""}</li>${t.untried.length ? untriedRows(t.untried) : ""}</ul>`) + changes(t) + section("steps", finished);
  return head + section("ask", t.ask ? askCard(t) : "") +
    section("live", live.length ? heading(w("works"), live.length) + live.map(liveRow).join("") : "") +
    section("next", next.length ? heading(w("next"), next.length) + next.map(nextRow).join("") : "") +
    section("steps", finished) + changes(t) +
    (t.steps.length ? "" : `<p class="rp-quiet">${t.owner ? T(F.noSteps(t.owner)) : w("noStepsIdle")}</p>`);
}
function changes(t) {
  const max = 6, first = t.files.slice(0, max), others = t.files.slice(max);
  if (!t.files.length) return "";
  return section("changes", heading(w("changes"), T(F.files(t.files.length)), sum(t.files)) + first.map(fileRow).join("") + (others.length ? fold("files", T(F.more(others.length)), others.map(fileRow).join("")) : "") +
    `<button type="button" class="rp-foldline rp-rest" data-place="commits"><span class="rp-foldlabel">${w("rest")}</span><span class="rp-foldsub">${w("restSub")}</span></button>`);
}
const threadRow = (t) => {
  const s = t.steps.find((x) => x.state === "works"), n = count(t, "done"), total = t.steps.length;
  const sub = t.state === "waits" ? T(F.waitsFor((by(t.after) ?? t).title)) : t.state === "done" ? T(F.files(t.files.length)) + sep + T(F.passed(t.passed.length)) + (t.untried.length ? sep + T(F.untried(t.untried.length)) : "") : t.state === "idle" ? `<span class="rp-warn">${w("owned")}</span>` : T(s?.doing ?? t.doing ?? "");
  const mark = t.state === "works" ? ring("accent", { part: total ? n / total : 0, running: true }) : RING[t.state]();
  return row({ mark, title: T(t.title), sub: `${t.owner ? who(t.owner) + sep : ""}<span class="rp-doing">${sub}</span>`, end: t.state === "done" ? t.time : total ? T(F.parts(n, total)) : "", cls: `is-${t.state === "done" ? "done" : t.state === "works" || t.state === "new" ? "live" : "next"}`, attr: `data-open="${t.id}"` });
};
/** Many questions at once stay one block: the question, its thread, one button each. */
const askList = (l) => `<div class="rp-ask rp-asks"><div class="rp-ask-top">${icon("choice", 14)}<span>${w("yours")}</span><span>${l.length}</span></div>${l.map((t) => `<div class="rp-askrow"><span class="rp-text"><b>${T(t.ask.text)}</b><button type="button" class="rp-link" data-open="${t.id}">${T(t.title)}</button></span><span class="rp-end">${T(F.min(t.min))}</span><button type="button" class="btn mini" data-answer="${t.id}">${w("answer")}</button></div>`).join("")}</div>`;
function mainPage() {
  const of = (...s) => threads.filter((t) => s.includes(t.state));
  const ask = of("asks"), live = of("works", "new"), still = [...of("idle"), ...of("waits")], fin = of("done"), free = resting();
  const list = (name, label, l) => section(name, l.length ? heading(label, l.length) + l.map(threadRow).join("") : "");
  return top("", w("project"), T(F.threads(threads.length))) + section("ask", ask.length > 1 ? askList(ask) : ask.map((t) => askCard(t, true)).join("")) + list("live", w("works"), live) + list("next", w("waits"), still) +
    section("steps", fin.length ? fold("fin", w("done"), fin.map(threadRow).join(""), { mark: RING.done(), sub: fin.length }) : "") +
    section("free", free.length ? heading(w("free"), free.length) + people(free) : "") +
    section("changes", `<button type="button" class="rp-foldline rp-rest" data-place="commits"><span class="rp-foldlabel">${w("loose")}</span><span class="rp-foldsub">${w("looseSub")}</span></button>`);
}
function offPage() {
  const all = cards.asks.length + cards.works.length + cards.next.length;
  return top("", w("tasks"), all) + section("ask", cards.asks.map((t) => askCard(t, true)).join("")) +
    section("live", heading(w("works"), cards.works.length) + cards.works.map((s, i) => liveRow(s, i) + (s.parts ? `<div class="rp-children">${s.parts.map((p, j) => (p.state === "works" ? liveRow(p, j) : nextRow(p))).join("")}</div>` : "")).join("")) +
    section("next", heading(w("next"), cards.next.length) + cards.next.map(nextRow).join("")) +
    section("steps", fold("fin", w("done"), cards.done.map(([d, n, l], i) => heading(T(d), n) + l.map((s, j) => doneRow(s, `d${i}-${j}`)).join("") + (n > l.length ? `<button type="button" class="rp-foldline rp-more" data-task>${T(F.more(n - l.length))}</button>` : "")).join(""), { mark: RING.done(), sub: 300 })) +
    section("changes", `<button type="button" class="rp-foldline rp-rest" data-place="commits"><span class="rp-foldlabel">${w("allChanges")}</span><span class="rp-foldsub">${w("allChangesSub")}</span></button>`);
}

// ---- the members, at the foot of the project's own panel. A thread names its people in its steps

function atWork() {
  const seen = new Map();
  for (const t of threads) for (const s of t.id === "db" && view.size < 1 && view.open !== "db" ? t.steps.slice(0, 1) : t.steps) if (s.state === "works" && !seen.has(s.who)) seen.set(s.who, { ...s, in: t });
  return [...seen.values()];
}
const resting = () => { const at = atWork().map((s) => s.who); return Object.keys(HEAD).filter((n) => !at.includes(n)); };
const person = (n) => `<button type="button" class="rp-rest-one" data-task title="${T(JOB[n])}">${face(n)}<span>${n}</span></button>`;
const people = (l) => { const max = 9, more = l.slice(max); return `<div class="rp-resting">${l.slice(0, max).map(person).join("")}</div>${more.length ? fold("free", T(F.more(more.length)), `<div class="rp-resting">${more.map(person).join("")}</div>`) : ""}`; };
const memberRow = (s) => `<button type="button" class="rp-member" data-task>${face(s.who)}<b>${s.who}</b><span class="rp-doing">${T(s.doing)}</span><span class="rp-end">${T(F.min(s.min))}</span></button>`;
const fullRoom = $(".office-room").outerHTML;
const room = () => (view.size < 0 ? fewRoom : fullRoom);
function foot() {
  const live = atWork(), open = view.members ?? view.size < 0;
  return `<footer class="rp-foot"><button type="button" class="rp-foldline" data-members aria-expanded="${open}"><span class="rp-stack">${live.slice(0, 5).map((s) => face(s.who)).join("")}</span><span class="rp-foldlabel">${T(F.atWork(live.length))}</span><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button>
  <div class="unfold ${open ? "is-open" : ""}" ${open ? "" : "inert"}><div><div class="rp-team"><button type="button" class="rp-room" data-office title="${w("office")}">${room()}</button>${live.map(memberRow).join("")}<button type="button" class="rp-foldline" data-task>${icon("plus", 14)}<span class="rp-foldlabel">${w("addMember")}</span></button></div></div></div></footer>`;
}

// ---- the project's own pages, read where the chat is

function openPage(kind, path) {
  pageOpen = kind;
  $(".rp-page")?.remove();
  document.querySelectorAll("[data-place]").forEach((b) => b.matches(".ib") && b.setAttribute("aria-pressed", String(b.dataset.place === kind)));
  if (!kind) return;
  const p = document.createElement("section");
  p.className = "rp-page";
  const line = (a, b, c = "") => `<div class="rp-line"><span class="rp-text"><span class="rp-title">${a}</span>${b ? `<span class="rp-sub">${b}</span>` : ""}</span><span class="rp-end">${c}</span></div>`;
  const body = {
    files: () => `<div class="rp-tree">${project.files.map(([f, d]) => `<button type="button" class="rp-file" style="--d:${d - 1}" data-task>${icon(/\./.test(f) ? "file" : "folder")}<span class="rp-filename"><b>${esc(f.split("/").pop())}</b></span></button>`).join("")}</div>`,
    commits: () => project.commits.map(([m, who, at]) => line(T(m), `${face(who)}${who}`, at)).join(""),
    library: () => project.library.map(([a, b]) => line(T(a), T(b))).join(""),
    settings: () => project.settings.map(([a, b]) => line(T(a), "", T(b))).join(""),
    diff: () => `<div class="diff-scroll"><div class="diff-lines"><div class="rp-code ctx">export function Checkout() {</div><div class="rp-code del">  return &lt;Steps pages={3} /&gt;;</div><div class="rp-code ins">  return (</div><div class="rp-code ins">    &lt;OnePage&gt;</div><div class="rp-code ins">      &lt;Address /&gt;</div><div class="rp-code ins">      &lt;Payment /&gt;</div><div class="rp-code ins">    &lt;/OnePage&gt;</div><div class="rp-code ins">  );</div><div class="rp-code ctx">}</div></div></div>`,
  }[kind]();
  p.innerHTML = `<header><h2>${path ? esc(path) : w(kind)}</h2><button type="button" class="ib mini" data-close aria-label="${w("close")}" title="${w("close")} (Esc)">${icon("close")}</button></header><div class="rp-page-in">${body}</div>`;
  $(".main-card").append(p);
}

// ---- the window around it

const main = $(".main-card"), pane = $(".thread-pane"), panel = $(".panel");
const old = panel.innerHTML;
const YOU = $(".message.own .av").outerHTML;
$(".group-head .folder-link .clip").textContent = "~/shop";
$(".thread-pane-head").insertAdjacentHTML("afterend", `<div class="rp-hq"></div><div class="rp-places-left"></div>`);
$(".group-head").insertAdjacentHTML("beforeend", `<section class="thread-line"></section>`);

function left() {
  const last = (t) => (t.state === "asks" ? t.ask.text : (t.chat.at(-1)?.[2] ?? t.title));
  const one = (t) => `<button type="button" class="nav-row group-row thread-row ${view.open === t.id ? "selected chosen" : ""}" data-open="${t.id}"><span class="thread-top"><span class="clip fill thread-title">${T(t.title)}</span><time>${t.time}</time></span><span class="thread-last" ${t.state === "asks" ? 'data-need="ask"' : ""}><span class="clip fill">${T(last(t))}</span></span></button>`;
  const part = (k, label, l) => (l.length ? `<section data-part="${k}"><h3>${label} <span>${l.length}</span></h3>${l.map(one).join("")}</section>` : "");
  const of = (...s) => threads.filter((t) => s.includes(t.state));
  const wait = of("asks").length;
  $(".rp-hq").innerHTML = view.today ? "" : `<button type="button" class="rp-hqrow ${view.open === "main" ? "is-on" : ""}" data-open="main"><span class="rp-hqicon">${icon("grid", 18)}</span><span class="rp-text"><b>${w("main")}</b><span>${T(F.atWork(atWork().length))}${wait ? `${sep}<span class="rp-warn">${T(F.waitYou(wait))}</span>` : ""}</span></span></button>`;
  $(".thread-list").innerHTML = (view.today ? `<section data-part="main"><button type="button" class="nav-row group-row office-row"><span class="svgbox">${window.QIcons.icon("grid", { size: 16 })}</span><span class="clip fill">${w("officeName")}</span><span class="office-count">8</span></button><button type="button" class="nav-row group-row thread-row ${view.open === "main" ? "selected chosen" : ""}" data-open="main"><span class="thread-top"><span class="clip fill thread-title">${L(["main", "main"])}</span><time>20:02</time></span><span class="thread-last"><span class="clip fill">${T(mainChat[3][2])}</span></span></button></section>` : "") +
    part("needs", w("asks"), of("asks")) + part("busy", w("works"), of("works", "new")) + part("still", w("waits"), of("waits", "idle")) + part("done", w("done"), of("done"));
  $(".rp-places-left").innerHTML = view.today ? "" : places();
}
let pick = null;
function decision(t) {
  if (!t.ask) return "";
  return `<section class="decision open"><div class="decision-heading"><span class="decision-status">${icon("choice")}${w("yours")}</span></div><h3>${T(t.ask.text)}</h3><div class="decision-answers"><div class="choices" role="radiogroup">${t.ask.choices.map((c, i) => `<button type="button" role="radio" class="choice" aria-checked="${pick === i}" data-pick="${i}"><span class="choice-letter">${"AB"[i]}</span><span class="choice-label">${T(c)}</span><span class="choice-mark">${icon("check")}</span></button>`).join("")}</div><div class="decision-foot"><label class="decision-entry"><textarea class="decision-reply" rows="1" placeholder="${w("own")}"></textarea></label><button type="button" class="btn primary" data-confirm ${pick === null ? "disabled" : ""}>${w("confirm")}</button></div></div></section>`;
}
// ---- the brief: what a thread began with, on top of it. Folded it is the goal, open every part can be changed
let editing = null;
const PARTS = [["done", "doneWhen"], ["decisions", "decisions"], ["files", "startFiles"], ["tasks", "about"]];
const textOf = (t, k) => (k === "goal" ? L(t.goal) : t.brief[k].map(L).join("\n"));
const editor = (t, k) => `<div class="rp-edit"><textarea rows="${Math.max(2, textOf(t, k).split("\n").length + 1)}">${esc(textOf(t, k))}</textarea><div><button type="button" class="btn mini" data-cancel>${w("cancel")}</button><button type="button" class="btn primary mini" data-save>${w("save")}</button></div></div>`;
function briefLine(t) {
  const b = (t.brief ??= { from: "you", words: t.chat[0]?.[0] === "you" ? t.chat[0].slice(1) : null, done: [], decisions: [], files: [], tasks: [] });
  const open = view.brief ?? (t.state === "new" && b.from === "hq");
  const line = (k, label, html) => `<div class="rp-bpart"><dt>${w(label)}</dt><dd>${editing === k ? editor(t, k) : `${html}<button type="button" class="tool mini" data-edit="${k}" title="${w("edit")}" aria-label="${w("edit")}">${icon("edit", 14)}</button>`}</dd></div>`;
  const list = (k) => `<ul>${b[k].map((x) => `<li>${k === "files" ? `<button type="button" class="rp-link" data-diff="${esc(x)}">${esc(x)}</button>` : T(x)}</li>`).join("")}</ul>`;
  const empty = PARTS.filter(([k]) => !b[k].length && editing !== k);
  return `<button type="button" class="rp-foldline" data-brief aria-expanded="${open}"><span class="rp-foldlabel">${L(t.goal) === L(t.title) ? w("noGoal") : T(t.goal)}</span><span class="rp-foldsub">${b.changed ? T(F.told(t.owner ?? L(W.main))) : w(b.from === "hq" ? "byHq" : "byYou")}</span><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button>
  <div class="unfold ${open ? "is-open" : ""}" ${open ? "" : "inert"}><div><dl class="rp-brief">
    ${line("goal", "goal", `<span>${T(t.goal)}</span>`)}
    ${PARTS.filter(([k]) => b[k].length || editing === k).map(([k, l]) => line(k, l, list(k))).join("")}
    ${b.words ? `<div class="rp-bpart"><dt>${w("words")}</dt><dd><span class="rp-quote">${T(b.words[1])}</span><time>${b.words[0]}</time></dd></div>` : ""}
    ${empty.length ? `<div class="rp-bpart"><dt>${w("add")}</dt><dd class="rp-adds">${empty.map(([k, l]) => `<button type="button" class="rp-link" data-edit="${k}">${w(l)}</button>`).join("")}</dd></div>` : ""}
  </dl></div></div>`;
}
function saveBrief() {
  const t = by(view.open), text = $(".rp-edit textarea").value.trim();
  if (editing === "goal") { if (text) t.goal = text; } else t.brief[editing] = text.split("\n").filter(Boolean);
  t.brief.changed = true; editing = null; view.brief = true; draw();
}

// ---- headquarters: what happened to the threads, one line each, with the conversation between
const EVENT = { began: () => ring("accent", { part: 0.5 }), asks: () => RING.asks(), failed: () => `<span class="rp-ring rp-bad">${window.QIcons.icon("warning", { size: 16 })}</span>`, done: () => RING.done() };
function eventRow([kind, at, id, why]) {
  const t = by(id); if (!t) return "";
  const said = kind === "done" ? [T(t.result), T(F.files(t.files.length)), T(F.passed(t.passed.length)), t.untried.length ? T(F.untried(t.untried.length)) : ""].filter(Boolean).slice(1).join(sep) : kind === "asks" ? T(t.ask?.text ?? "") : kind === "failed" ? T(why) : `${t.owner}${sep}${T(t.goal)}`;
  return `<div class="vrow rp-eventrow"><button type="button" class="rp-event" data-open="${id}">${EVENT[kind]()}<span class="rp-text"><span class="rp-title"><b>${T(t.title)}</b><i>${w(kind === "done" ? "finishedEvent" : kind)}</i></span><span class="rp-sub">${said}</span></span><time>${at}</time></button></div>`;
}
function hqOffice() {
  const rooms = threads.map((t) => [t, atWork().filter((s) => s.in === t)]).filter(([t, l]) => l.length || t.state === "asks"), rest = threads.length - rooms.length;
  return `<div class="rp-office"><div class="rp-room">${room()}</div>${rooms.map(([t, l]) => `<section class="rp-floor"><div><button type="button" class="rp-link rp-floortitle" data-open="${t.id}">${T(t.title)}</button>${t.ask ? `<div class="rp-floorask"><span class="rp-warn">${T(t.ask.text)}</span><button type="button" class="btn primary mini" data-answer="${t.id}">${w("answer")}</button></div>` : ""}${l.map(memberRow).join("")}</div></section>`).join("")}${rest ? `<p class="rp-quiet">${T(F.quiet(rest))}</p>` : ""}</div>`;
}
// ---- what members say to each other: one quiet line where it happened, the messages under it
const between = ([, at, text, from, to]) => `<div class="rp-between">${face(from, "")}<div><span class="rp-title"><b>${from}</b><i>${to.join(", ")}</i><time>${at}</time></span><p>${T(text)}</p></div></div>`;
function talkLine(l) {
  const x = exchanges(l), who = names(l), last = l.at(-1), id = `${view.on ? view.open : "off"}/talk/${l[0][1]}${l[0][3]}${l.length}`, is = folds.get(id) ?? false;
  return `<div class="rp-talk"><button type="button" class="rp-foldline" aria-expanded="${is}" data-fold="${esc(id)}"><span class="rp-stack">${who.slice(0, 3).map((n) => face(n, "")).join("")}</span><span class="rp-foldlabel">${T(F.people(who))}</span><span class="rp-foldsub">${T(F.said(l.length))}${sep}${x.length > 1 ? `${last[3]}: ` : ""}${T(last[2])}</span><time>${last[1]}</time><span class="rp-chev">${window.QIcons.icon("chevron-right", { size: 14 })}</span></button><div class="unfold ${is ? "is-open" : ""}" ${is ? "" : "inert"}><div>${x.map((g) => `<section>${x.length > 1 ? `<h4>${T(F.people(names(g)))}</h4>` : ""}${g.map(between).join("")}</section>`).join("")}</div></div></div>`;
}
function chat() {
  const t = view.on ? by(view.open) : null, hq = view.on && view.open === "main", blank = view.on && view.open === "blank", head = $(".group-head");
  $(".group-head h2").textContent = !view.on ? L(["Shop", "商店"]) : t ? L(t.title) : blank ? L(W.newThread) : view.today ? "main" : L(W.main);
  let seg = $(".rp-seg"); if (!seg) { $(".group-head .fill").insertAdjacentHTML("beforebegin", `<div class="rp-seg" role="tablist"></div>`); seg = $(".rp-seg"); }
  seg.innerHTML = hq && !view.today ? [["talk", "talk"], ["office", "officeName"]].map(([k, l]) => `<button type="button" role="tab" data-view="${k}" aria-selected="${view.office === (k === "office")}">${w(l)}</button>`).join("") : "";
  $(".rp-officebox")?.remove();
  if (hq && view.office) { const o = document.createElement("div"); o.className = "rp-officebox"; o.innerHTML = hqOffice(); $(".main-body").append(o); }
  const say = (x) => {
    const [n, at, text] = x;
    if (n === "fold") return `<div class="vrow rp-eventrow">${(view.apart ? exchanges(at) : [at]).map(talkLine).join("")}</div>`;
    if (n === "to") return say([x[3], at, [`@${x[4].join(" @")} ${text[0]}`, `@${x[4].join(" @")} ${text[1]}`]]);
    if (n === "event") return eventRow(["began", at, text]);
    if (n === "you") return `<div class="vrow"><article class="message own"><div class="message-in"><div class="own-row"><div class="own-content"><div class="text bubble"><p class="md-block">${T(text)}</p></div></div>${YOU}</div><div class="receipt"><time>${at}</time></div></div></article></div>`;
    return `<div class="vrow"><article class="message">${face(n, "")}<div class="message-in"><div class="by"><b>${n}</b><small class="clip sender-role">${T(JOB[n])}</small><time>${at}</time></div>${text ? `<div class="text"><p class="md-block">${T(text)}</p></div>` : t.ask ? decision(t) : `<div class="text"><p class="md-block">${T(["Thank you. The work goes on.", "谢谢，继续做了。"])}</p></div>`}</div></article></div>`;
  };
  const list = t?.chat ?? (view.size < 0 ? smallChat : mainChat).filter((m) => (view.on && !view.today) || m[0] !== "event").map((m, i) => (view.on ? m : OFFSAID[i] ?? m));
  const since = hq && !view.today && view.size >= 0 ? `<div class="vrow"><h3 class="rp-since">${T(F.since(L(LAST)))}</h3></div><div class="vrow rp-eventrow">${events.map((e) => eventRow(e).replace("vrow rp-eventrow", "")).join("")}</div>` : "";
  $(".stream").innerHTML = blank ? `<div class="rp-blank"><h2>${w("blank")}</h2><p>${w("blankSub")}</p></div>` : since + (view.today ? list : stretches(list)).map(say).join("");
  $(".composer textarea").placeholder = L(["Write a message", "写消息"]);
  // today the header repeats goal, steps, owner and state. New: the brief is here, the rest is the panel's, nothing twice
  const line = $(".group-head > .thread-line");
  line.style.display = t ? "" : "none";
  head.classList.toggle("rp-lined", !!t);
  line.classList.toggle("rp-briefline", !view.today);
  if (t) line.innerHTML = !view.today ? briefLine(t) : `<span class="clip fill">${T(t.state === "done" ? t.result : t.goal)}</span>${t.steps.length ? `<span>${T(F.steps(count(t, "done"), t.steps.length))}</span>` : ""}${t.owner ? face(t.owner) + t.owner : ""}<span>${w(t.state)}</span>`;
}
const OFFSAID = { 1: ["Lead", "20:01", ["One task waits for you: the refunds. Four are in progress, the checkout is ready to try at about 20:20.", "有一项任务等你：退款。四项进行中，结账大约 20:20 可以试。"]], 3: ["Lead", "20:02", ["Hugo takes it. Your words, the date and the rule about prices are in the task.", "交给 Hugo。你的原话、日期和价格规则都写进任务了。"]] };
/** By hand: the first message is the whole form. The thread is there at once, the owner a moment later. */
async function send(box) {
  const text = box.value.trim(); if (!text) return;
  box.value = "";
  const at = "20:04";
  if (view.open !== "blank") { (by(view.open)?.chat ?? mainChat).push(["you", at, text]); return draw(); }
  const cut = text.split(/[.。?？!！\n]/)[0].slice(0, 60), id = `own${threads.length}`;
  const t = { id, state: "new", owner: null, time: at, min: 0, title: cut, goal: cut, doing: ["Headquarters looks for an owner", "总部正在找负责人"], steps: [], files: [], chat: [["you", at, text]] };
  threads.unshift(t); go(id, true);
  await wait(1600);
  Object.assign(t, { owner: "Nils", doing: ["Reading your message", "正在看你的消息"] }); t.chat.push(["Nils", at, ["I have it. I begin now.", "收到，现在开始。"]]);
  if (view.open === id) draw();
}

// ---- today's panel: the app's own markup, its list filled with the same work
function todayPanel() {
  panel.innerHTML = old;
  const t = view.on ? by(view.open) : null;
  if (t && t.steps.length === 0) { $(".task-tab", panel).innerHTML = `<p class="panel-note">${T(["No steps yet", "还没有步骤"])}</p>`; }
  const item = (s) => `<article class="task-card"><button type="button" class="task-body"><span class="task-ring-box">${RING[s.state]()}</span><span class="task-title clip fill">${T(s.title)}</span><span class="task-owner">${s.who ? `<small>${s.who}</small>${face(s.who, "")}` : ""}</span></button></article>`;
  const stage = (k, label, n, l) => (n ? `<section class="board-stage open" data-stage="${k}"><div class="task-heading"><button type="button" class="board-stage-title"><b>${label}</b><span class="board-count">${n}</span>${icon("chevron-right", 14)}</button></div><div class="board-stage-list">${l.map(item).join("")}</div></section>` : "");
  const all = threads.flatMap((x) => x.steps), fin = all.filter((s) => s.state === "done");
  const l = t ? t.steps : [...cards.works, ...cards.next], d = t ? l.filter((s) => s.state === "done") : [...fin, ...fin].slice(0, 40);
  if (!t || t.steps.length) $(".task-tab", panel).innerHTML = `<section class="board">${stage("doing", w("works"), l.filter((s) => s.state === "works").length, l.filter((s) => s.state === "works"))}${stage("todo", w("next"), l.filter((s) => s.state === "next").length, l.filter((s) => s.state === "next"))}${stage("done", w("done"), t ? d.length : 300, d)}</section>`;
  if (t) { const b = $(".panel-tab-label", panel); b.textContent = b.dataset.label = L(["Steps", "步骤"]); }
}

function side(moved) {
  if (view.today) { panel.classList.remove("rp"); todayPanel(); return; }
  panel.classList.add("rp");
  const keep = moved ? 0 : ($(".rp-scroll")?.scrollTop ?? 0);
  if (!$(".rp-scroll", panel)) panel.innerHTML = `<div class="rp-scroll"></div><div class="rp-footbox"></div>`;
  const s = $(".rp-scroll"), t = by(view.open);
  s.innerHTML = `<div class="rp-pagebody">${!view.on ? offPage() : t ? threadPage(t) : view.open === "blank" ? `<p class="rp-quiet">${w("blankPanel")}</p>` : mainPage()}</div>`;
  s.scrollTop = keep;
  const f = view.on && (view.open !== "main" || view.office) ? "" : foot(), box = $(".rp-footbox"); if (box.dataset.is !== f) { box.innerHTML = f; box.dataset.is = f; }
  if (moved && !still()) s.firstChild.animate([{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 140, easing: "cubic-bezier(0.2, 0.72, 0.2, 1)" });
}
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function draw(moved = false) {
  const root = document.documentElement;
  root.dataset.theme = view.theme === "dark" ? "dark" : "paper"; root.lang = view.lang ? "zh" : "en";
  root.classList.toggle("rp-show-missing", view.missing);
  const d = $(".desktop"); d.style.setProperty("--dock-size", view.narrow ? "252px" : "384px");
  main.classList.toggle("with-threads", view.on); if (view.on) main.prepend(pane); else pane.remove();
  const badge = [...document.querySelectorAll(".rail *")].find((e) => !e.children.length && /^\d+$/.test(e.textContent.trim()));
  if (badge) badge.textContent = view.on ? threads.filter((t) => t.state === "asks").length : cards.asks.length;
  if (badge) badge.style.visibility = badge.textContent === "0" ? "hidden" : "";
  if (view.on) left();
  let slot = $(".rp-places-head"); if (!slot) { $(".group-head .fill").insertAdjacentHTML("beforebegin", `<span class="rp-places-head"></span>`); slot = $(".rp-places-head"); }
  slot.innerHTML = !view.on && !view.today ? places() : "";
  chat(); side(moved); strip();
}

// ---- movement

const wait = (ms) => new Promise((r) => setTimeout(r, still() ? 0 : ms));
const close = (el) => (still() ? Promise.resolve() : el.animate([{ height: `${el.offsetHeight}px`, opacity: 1 }, { height: 0, opacity: 0 }], { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" }).finished);
let busy = false;
/** A step is done: its ring fills to a check, the row rests a moment, folds, and the finished line counts it. */
async function finishStep() {
  if (busy || view.today) return;
  if (!view.on || !by(view.open)?.steps.some((s) => s.state === "works")) { view.on = true; go("checkout"); await wait(400); }
  const t = by(view.open), i = t.steps.findIndex((s) => s.state === "works"), s = t.steps[i];
  if (!s) return;
  busy = true;
  const el = $(".rp-part[data-part='live'] .rp-row");
  el.classList.add("is-finishing");
  $(".rp-ring", el).outerHTML = RING.done().replace("rp-ring", "rp-ring just");
  await wait(700);
  el.style.overflow = "hidden"; el.style.minHeight = 0; await close(el);
  t.steps.splice(i, 1); t.steps.push(done(s));
  const n = t.steps.find((x) => x.state === "next"); if (n && !t.ask) Object.assign(n, { state: "works", doing: ["Just begun", "刚开始"], min: 1 });
  if (t.steps.every((x) => x.state === "done")) Object.assign(t, { state: "done", result: t.goal, passed: s.passed ?? [["Types", "类型"]], untried: [] });
  busy = false;
  draw();
  $("[data-part='steps'] > .rp-fold > .rp-foldline")?.classList.add("just");
}
const done = (s) => ({ state: "done", title: s.title, who: s.who, files: by(view.open).files.slice(0, 2), passed: [["Types", "类型"], ["Unit tests, 212", "单元测试 212 项"]], untried: [] });
async function answered() {
  const t = by(view.open), el = $(".rp-ask");
  if (el) { el.style.overflow = "hidden"; await close(el); }
  const text = $(".decision-reply")?.value.trim() || t.ask.choices[pick] || "";
  delete t.ask; t.state = "works"; pick = null;
  t.steps.filter((s) => s.state === "next").forEach((s, i) => Object.assign(s, i ? { why: ["Next", "下一步"] } : { state: "works", doing: ["Just begun", "刚开始"], min: 1 }));
  t.chat = [...t.chat.slice(0, -1), ["you", "20:03", text], [t.owner, "20:03", ["Thank you, I go on with that.", "谢谢，我按这个继续。"]]];
  draw();
}

// ---- the strip above the window: this page's own controls
const STATES = [["checkout", ["At work", "工作中"]], ["refund", ["Waits for you", "等你"]], ["gift", ["New", "新的"]], ["tax", ["Finished", "已完成"]], ["db", ["12 at work", "12 人工作"]], ["blank", ["You start one", "自己开一个"]], ["talk", ["Members talk", "成员对话"]], ["main", ["Headquarters", "总部"]], ["main1", ["30 threads", "30 个 thread"]], ["main-1", ["1 thread", "1 个 thread"]], ["off", ["Switch off", "开关关闭"]]];
const stateNow = () => (!view.on ? "off" : view.open === "main" ? (view.size ? `main${view.size}` : "main") : view.open);
function strip() {
  const b = (on, attr, text) => `<button type="button" class="${on ? "on" : ""}" aria-pressed="${on}" ${attr}>${T(text)}</button>`;
  $("#strip").innerHTML = `<div class="set">${STATES.map(([k, x]) => b(k === stateNow(), `data-state="${k}"`, x)).join("")}</div>
  <div class="set">${b(!view.today, "data-today=''", ["New", "新"])}${b(view.today, "data-today='1'", ["Today", "现在"])}</div><div class="set">${b(view.narrow, "data-set='narrow'", ["Narrow", "窄"])}${b(view.missing, "data-set='missing'", ["Not recorded yet", "尚无数据"])}</div>
  ${view.open === "talk" && view.on && !view.today ? `<div class="set">${b(!view.apart, "data-apart=''", ["One line", "合成一行"])}${b(view.apart, "data-apart='1'", ["Each exchange", "每组一行"])}</div>` : ""}<div class="set">${b(false, "data-play", ["▸ Finish a step", "▸ 完成一步"])}</div><div class="set">${b(false, "data-lang", view.lang ? "EN" : "中文")}${b(false, "data-theme-next", view.theme === "dark" ? ["Light", "浅色"] : ["Dark", "深色"])}</div>`;
}
let noteTimer;
function note(text) { let n = $(".rp-note"); if (!n) { n = document.createElement("div"); n.className = "rp-note"; document.body.append(n); } n.textContent = L(text); n.classList.add("on"); clearTimeout(noteTimer); noteTimer = setTimeout(() => n.classList.remove("on"), 1800); }
/** Our own chat stands in the list only while one looks at it. */
function own(id) { const i = threads.indexOf(TALK); if (i >= 0) threads.splice(i, 1); if (id === "talk") threads.unshift(TALK); }
function go(id, inside) {
  openPage(null); pick = null; editing = null; view.office = false; view.brief = null;
  if (!inside) { const n = +(id.match(/^main(-?1)$/)?.[1] ?? 0); if (n !== view.size) { view.size = n; size(n); view.members = null; } if (n) id = "main"; }
  own(id); view.on = id !== "off"; if (view.on) view.open = id;
  draw(true);
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const d = b.dataset;
  if (d.state) go(d.state);
  else if (d.today !== undefined) { view.today = !!d.today; openPage(null); draw(); }
  else if (d.apart !== undefined) { view.apart = !!d.apart; draw(); }
  else if (d.set) { view[d.set] = !view[d.set]; draw(); }
  else if (d.lang !== undefined) { view.lang = 1 - view.lang; openPage(null); draw(); }
  else if (d.themeNext !== undefined) { view.theme = view.theme === "dark" ? "light" : "dark"; draw(); }
  else if (d.play !== undefined) finishStep();
  else if (d.fold) { const is = b.getAttribute("aria-expanded") !== "true"; folds.set(d.fold, is); b.setAttribute("aria-expanded", is); const u = b.nextElementSibling; u.classList.toggle("is-open", is); u.inert = !is; }
  else if (d.members !== undefined) { view.members = b.getAttribute("aria-expanded") !== "true"; b.setAttribute("aria-expanded", view.members); const u = b.nextElementSibling; u.classList.toggle("is-open", view.members); u.inert = !view.members; b.parentElement.classList.toggle("is-open", view.members); $(".rp-footbox").dataset.is = ""; }
  else if (d.answer !== undefined) { if (d.answer && (view.open !== d.answer || !view.on)) go(d.answer, true); if (!d.answer) return note(["Opens the question, as today", "打开问题，与现在相同"]); $(".decision")?.scrollIntoView({ block: "center" }); $(".decision .choice")?.focus(); $(".decision")?.classList.add("rp-look"); }
  else if (d.open) go(d.open, true);
  else if (d.pick) { pick = +d.pick; chat(); }
  else if (d.confirm !== undefined) answered();
  else if (d.brief !== undefined) { view.brief = b.getAttribute("aria-expanded") !== "true"; editing = null; b.setAttribute("aria-expanded", view.brief); const u = b.nextElementSibling; u.classList.toggle("is-open", view.brief); u.inert = !view.brief; }
  else if (d.edit) { editing = d.edit; chat(); const x = $(".rp-edit textarea"); x.focus(); x.select(); }
  else if (d.save !== undefined) saveBrief();
  else if (d.cancel !== undefined) { editing = null; chat(); }
  else if (d.view) { view.office = d.view === "office"; openPage(null); chat(); side(); }
  else if (d.office !== undefined) { view.office = true; if (view.on) go("main", true); view.office = true; chat(); side(); }
  else if (d.diff) openPage("diff", d.diff);
  else if (d.place) openPage(pageOpen === d.place && b.matches(".ib") ? null : d.place);
  else if (d.close !== undefined) openPage(null);
  else if (d.task !== undefined || panel.contains(b)) note(["Opens as today", "打开方式与现在相同"]);
});
document.addEventListener("input", (e) => { if (e.target.matches(".decision-reply")) $("[data-confirm]").disabled = !e.target.value.trim(); });
$(".thread-pane-head .ib").dataset.open = "blank";
$(".composer .send").dataset.send = "";
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (editing) { editing = null; chat(); } else openPage(null); }
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  if (e.target.matches(".rp-edit textarea") && e.ctrlKey) { e.preventDefault(); saveBrief(); }
  if (e.target.matches(".composer textarea")) { e.preventDefault(); send(e.target); }
});

for (const [k, v] of url) if (k === "state") { view.on = v !== "off"; if (view.on) view.open = v; } else if (k === "lang") view.lang = v === "zh" ? 1 : 0; else if (k === "theme") view[k] = v; else if (k === "size") size((view.size = +v)); else if (k in view || k === "brief") view[k] = v === "1";
own(view.open);
draw();
