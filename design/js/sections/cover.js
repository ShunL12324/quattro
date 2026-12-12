// 00 · Cover
Q.section("cover", (el) => {
  el.innerHTML = `
    <div class="dots-bg mat-dots"></div>
    <div id="coverMark"></div>
    <span class="label"><i>v4</i>Design</span>
    <h1>安静的界面，<br/><em>精确的细节。</em></h1>
    <p>Quattro 是你和一支 AI 研发小组的工作群。你只说要什么；负责人分派，成员协作，进展以任务的形式回到你面前。界面平整、留白、单色；精致感来自排版、刻度和动效。只有一种颜色会主动找你：琥珀色，意思是有事在等你。</p>
    <div class="meta"><span class="label"><i>01</i>Graphite / Paper</span><span class="label"><i>02</i>Motion springs</span><span class="label"><i>03</i>2026 · 12</span></div>`;
}, () => Q.assemble(Q.$("#coverMark"), 88));

/** Draws the mark with springs: arcs in turn, then the baton lands. */
Q.assemble = (host, size) => {
  const { animate, stagger, $, $$ } = Q;
  host.innerHTML = QLogo.mark({ size });
  const svg = $("svg", host);
  animate($$(".q-arc", svg), { pathLength: [0, 1], opacity: [0, 1] }, { delay: stagger(0.09), type: "spring", visualDuration: 0.65, bounce: 0 });
  animate($(".q-tail", svg), { pathLength: [0, 1], opacity: [0, 1] }, { delay: 0.42, type: "spring", visualDuration: 0.45, bounce: 0.35 });
};
