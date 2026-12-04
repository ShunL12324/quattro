// 07 · Components: buttons, stage scale, tasks, messages, exceptions
Q.section("components", (el) => {
  const { I, M, tile, track, flag } = Q;
  el.innerHTML = `
    <div class="sec-head"><span class="label num"><i>07</i>组件</span><div><h2>组件</h2>
      <p>每个组件给出状态、动效和与图标动画的配合。这些类名就是实现时的组件边界。</p></div></div>

    <div class="sub"><h3>按钮</h3></div>
    <div class="board-spec">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button class="btn btn--primary">建群</button>
        <button class="btn">查看任务</button>
        <button class="btn btn--ghost">取消</button>
        <button class="btn btn--danger">移出团队</button>
        <button class="btn"><span data-i="retry" data-size="16"></span>重试</button>
        <button class="icon-btn"><span data-i="dial" data-size="18"></span></button>
        <button class="icon-btn"><span data-i="sidebar" data-size="18"></span></button>
        <span class="kbd">Ctrl</span><span class="kbd">K</span>
      </div>
      <p class="note" style="margin-top:16px">全部单色、平面、圆角 10px：主按钮是墨色实底，普通按钮是一层浅一级的面加一条分隔线。<b>琥珀色不用在按钮上</b>——它只出现在“待你决定”的标签和卡片里。悬停 90ms 换底色；按下时底色加深一级并下沉 1px，不缩放；带图标的按钮悬停时播放图标自己的动效。</p>
    </div>

    <div class="sub"><h3>分段控件与开关</h3><span class="label">试着来回点</span></div>
    <div class="grid g2">
      <div class="board-spec" style="display:grid;gap:14px;justify-items:start">
        <div class="seg" data-seg><span class="thumb"></span><button class="on"><span data-i="chat" data-size="14"></span>对话</button><button><span data-i="board" data-size="14"></span>看板</button><button><span data-i="team" data-size="14"></span>成员</button></div>
        <div class="seg" data-seg><span class="thumb"></span><button>低</button><button>中</button><button class="on">高</button><button>很高</button><button>最高</button></div>
        <p class="note">滑块的<b>两条边是两根弹簧</b>：朝目标方向的那条边硬（620 / 44）先到，另一条边软（260 / 30）后跟上——滑块先伸长够到新的一段，再把自己收拢，像一滴液体滑过去，不回弹。按下（pointerdown）就开始动，不等松手；新选中那段里的图标同时播放它自己的动效；文字颜色 220ms 交叉淡变；←/→ 可以切换，键盘聚焦时整条外沿一圈焦点环。</p>
      </div>
      <div class="board-spec" style="display:grid;gap:14px">
        <div style="display:flex;justify-content:space-between;align-items:center"><span>完成时通知</span><button class="switch" data-switch="1"><span class="knob"></span></button></div>
        <div style="display:flex;justify-content:space-between;align-items:center"><span>声音</span><button class="switch" data-switch="0"><span class="knob"></span></button></div>
        <p class="note">开关有<b>预备动作</b>：按下时圆钮朝要去的方向拉长成胶囊（18 → 24px）；松手后它以 detent 弹簧滑过去，同时用一根更软的弹簧缩回圆形，到位时带一点点过冲。轨道颜色在下面 220ms 交叉淡变（关：凹槽色；开：墨色）。按住拖出按钮再松开，圆钮缩回原位、不切换。</p>
      </div>
    </div>

    <div class="sub"><h3>阶段</h3><span class="label">点击推进</span></div>
    <div class="board-spec">
      <div id="gaugeHost"></div>
      <div style="display:flex;gap:8px;margin-top:20px;align-items:center"><button class="btn btn--sm" id="gaugeNext"><span data-i="arrow-right" data-size="14"></span>推进一个阶段</button><span id="gaugeFlags" style="display:flex;gap:6px"></span><button class="btn btn--sm btn--ghost" id="gaugeReview">切换待评审</button><button class="btn btn--sm btn--ghost" id="gaugeBlock">切换受阻</button><button class="btn btn--sm btn--ghost" id="gaugeNeeds">切换待你决定</button></div>
      <p class="note" style="margin-top:16px">三个固定的位置：<b>已过</b>是实心圆点，<b>当前</b>是一粒胶囊，<b>未来</b>是空心圆；旁边直接写阶段名。推进时旧胶囊缩回圆点、下一个圆点长成胶囊（弹簧），文字上移淡接；完成时三个点依次轻跳一下，换成“✓ 已完成”。<b>待评审</b>不是阶段，是和受阻、待你决定同一类的胶囊——不是每个任务都需要评审。<b>受阻</b>和<b>待你决定</b>是独立标签，可以同时出现，不改变阶段——避免把“受阻”误读成一个新阶段。</p>
    </div>

    <div class="sub"><h3>任务</h3><span class="label">决策卡 · 面板行 · 看板卡片</span></div>
    <div class="grid g3" style="align-items:start">
      <div class="board-spec" style="padding:12px">${Q.needsCard()}<p class="annot" style="margin:12px 4px 0">决策卡 · 冷灰底，只有标签是琥珀色，动作是中性的墨色按钮</p></div>
      <div class="board-spec" style="padding:8px">${Q.taskRow({ id: 12, title: "登录页 500 报错修复", stage: 1, owner: "be", working: true, note: "找到原因：session 过期后没刷新 token，正在补测试", when: "18 分钟" })}${Q.taskRow({ id: 14, title: "数据库迁移脚本", stage: 2, owner: "be2", flags: ["blocked", "needs"], note: "回填脚本在测试库上超时", when: "3 分钟" })}<p class="annot" style="margin:8px 10px 4px">面板行 · 审核中 + 受阻 + 待你决定 同时出现时依然清楚</p></div>
      <div class="board-spec" style="padding:12px;background:var(--surface-sunken)">${Q.card({ id: 13, title: "设置页重做", stage: 1, flags: ["review"], owner: "fe", branch: "q/13-settings" })}<div style="height:8px"></div>${Q.card({ id: 15, title: "发布流程脚本", stage: 0 })}<p class="annot" style="margin:12px 4px 0">看板卡片 · 只读；换阶段时以弹簧滑到新列</p></div>
    </div>

    <div class="sub"><h3>消息</h3><span class="label">成员居左 · 你居右 · 事件一行</span></div>
    <div class="board-spec" style="padding:12px 0"><div class="chat">
      <div class="rule">今天 12月5日</div>
      <div class="msg">${tile(M.lead)}<div class="msg-main"><div class="msg-head"><span class="msg-name">lead</span><span class="msg-time">14:02</span></div><div class="msg-body">收到。拆成两张卡：<span class="taskref">${track(1, { bare: true })}#12 登录修复</span> 给 <span class="mention">@be</span>，<span class="taskref">${track(0, { bare: true })}#13 设置页</span> 给 <span class="mention">@fe</span>。</div></div></div>
      <div class="event">${I("stage-active", 14)}<b>be</b> 开始了 #12 登录页 500 报错修复</div>
      <div class="msg msg--needs">${tile(M.be2)}<div class="msg-main"><div class="msg-head"><span class="msg-name">be2</span>${flag("needs")}<span class="msg-time">14:09</span></div><div class="msg-body"><span class="mention mention--boss">@boss</span> 迁移时旧表 <code>users_v1</code> 要保留一个版本还是直接删？</div></div></div>
      <div class="msg msg--boss"><div class="bubble"><div class="bubble-quote">${I("reply", 12)}be2 · #14 数据库迁移</div>保留一个版本，下个迭代再删。</div></div>
      <div class="event event--danger">${I("warning", 14)}<b>fe</b> 这一轮失败：agy 退出码 1 · <a href="#" class="t1">重试</a> · <a href="#" class="t3">日志</a></div>
      <div style="padding:6px 22px 0">${Q.typing(["be2", "lead"])}</div>
    </div></div>
    <p class="note" style="margin-top:10px">发给你的消息带一层很浅的琥珀底和“待你决定”胶囊；你回复后底色 180ms 回中性。<b>正在输入</b>固定在输入框上方的一行，带上他们的小头像（眼睛朝下看着输入框），只列出被你最近一条消息叫醒、还没开口的人（“be2、lead 正在输入”），谁的第一段回复到了就把谁移出；成员之间互相 @ 不显示。聊天区里没有任何循环动画。<b>快捷操作</b>：悬停（或键盘聚焦）一条消息，右上角浮出一个小幽灵按钮（成员消息在正文下方，每条消息底下留出这一行的位置；你的消息在气泡左侧）——回复这条（引用它、并叫醒它的作者）、复制（原地变成勾）、更多（复制链接、转成任务卡）。</p>

    <div class="sub"><h3>异常提示</h3><span class="label">平时不存在</span></div>
    <div class="grid g2">
      <div class="board-spec" style="padding:0">
        <div class="banner" id="demoBanner"><span id="bannerIcon"></span><span class="grow" id="bannerText">与后台的连接断了，正在重连…</span><button class="btn btn--sm" id="bannerBtn">立即重试</button></div>
        <p class="note" style="padding:16px 18px">断开超过 3 秒才出现，从标题栏下方展开。恢复后插头合上，横幅 1.2s 后收起。点“立即重试”看恢复过程。</p>
      </div>
      <div class="board-spec" style="display:grid;gap:12px;justify-items:start">
        <div class="toast">${I("stage-done", 18)}<span class="grow">#12 登录页 500 报错修复 已完成</span><button class="btn btn--sm btn--ghost">查看</button></div>
        <div class="toast">${flag("blocked")}<span class="grow">#14 数据库迁移</span><button class="btn btn--sm btn--ghost">查看</button></div>
        <p class="annot">应用内 toast 只在你不在那个群时出现；窗口在后台时改用系统通知。toast 是浮层，所以有阴影。</p>
      </div>
    </div>`;
}, () => {
  const { $, I, animate, SPRING, wait, track, advance, flag, iconMotion } = Q;
  // stage scale demo
  let stage = 1;
  const flags = new Set();
  const render = () => { $("#gaugeHost").innerHTML = track(stage, { lg: true }); $("#gaugeFlags").innerHTML = [...flags].map(flag).join(""); };
  render();
  $("#gaugeNext").onclick = async () => {
    if (stage >= Q.DONE) { stage = 0; render(); return; }
    await advance($("#gaugeHost .track"), ++stage);
  };
  const toggle = (k) => () => { flags.has(k) ? flags.delete(k) : flags.add(k); $("#gaugeFlags").innerHTML = [...flags].map(flag).join(""); animate($("#gaugeFlags"), { opacity: [0.4, 1] }, { duration: 0.16 }); };
  $("#gaugeReview").onclick = toggle("review");
  $("#gaugeBlock").onclick = toggle("blocked");
  $("#gaugeNeeds").onclick = toggle("needs");

  // exception banner: unplug ↔ reconnect
  $("#bannerIcon").outerHTML = I("link", 16);
  const plug = () => $("#demoBanner .ic-link");
  iconMotion(plug(), true);
  let busy = false;
  $("#bannerBtn").onclick = async () => {
    if (busy) return; busy = true;
    $("#bannerText").textContent = "正在重连…"; await wait(900);
    iconMotion(plug(), false); $("#bannerText").textContent = "已恢复连接";
    await wait(1200);
    const b = $("#demoBanner"), h = b.offsetHeight;
    await animate(b, { height: [h, 0], opacity: [1, 0] }, SPRING.gentle);
    await wait(700);
    $("#bannerText").textContent = "与后台的连接断了，正在重连…";
    animate(b, { height: [0, h], opacity: [0, 1] }, SPRING.gentle);
    iconMotion(plug(), true);
    busy = false;
  };
});
