// 00 · Cover
Q.section("cover", (el) => {
  el.innerHTML = `
    <div class="dots-bg mat-dots"></div>
    <div id="coverMark"></div>
    <span class="label"><i>v5</i>Design system</span>
    <h1>安静的界面，<br/><em>看得见的工作。</em></h1>
    <p>Quattro 是你和一支 AI 小组的工作群。这一版不改布局，只把每个组件做到位：谁在做什么、做了多久、花了多少 token，一眼可见；正常状态不出声，只有例外说话；琥珀色只表示“在等你”。平、柔、冷灰，精致来自排版和动效。</p>
    <div class="meta"><span class="label"><i>01</i>Graphite / Paper</span><span class="label"><i>02</i>1440 × 900</span><span class="label"><i>03</i>2026 · 12</span></div>`;
}, () => Q.assemble(Q.$("#coverMark"), 88));

/** Draws the mark with springs: arcs in turn, then the baton lands. */
Q.assemble = (host, size) => {
  const { animate, stagger, $, $$ } = Q;
  host.innerHTML = QLogo.mark({ size });
  const svg = $("svg", host);
  animate($$(".q-arc", svg), { pathLength: [0, 1], opacity: [0, 1] }, { delay: stagger(0.09), type: "spring", visualDuration: 0.65, bounce: 0 });
  animate($(".q-tail", svg), { pathLength: [0, 1], opacity: [0, 1] }, { delay: 0.42, type: "spring", visualDuration: 0.45, bounce: 0.35 });
};
