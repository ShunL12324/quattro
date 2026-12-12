// 08 · Base controls: buttons, segmented, switch, inputs, menu, toast, dialog. Both themes.
Q.section("controls", (el) => {
  const { I } = Q;
  const set = () => `
    <div class="statelbl">按钮：主 · 次 · 幽灵 · 危险 · 禁用 · 只有图标</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="btn btn--primary">${I("plus", 16)}新建群</button><button class="btn">${I("retry", 16)}重试</button><button class="btn btn--ghost">取消</button><button class="btn btn--danger">移出成员</button><button class="btn" disabled>选一项</button><button class="icon-btn">${I("panel", 18)}</button></div>
    <div class="statelbl">分段 · 开关</div>
    <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><div class="seg" data-seg><span class="thumb"></span><button class="on">${I("tasks", 14)}任务</button><button>${I("branch", 14)}改动</button><button>${I("folder", 14)}文件</button></div><div class="seg" data-seg><span class="thumb"></span><button>低</button><button>中</button><button class="on">高</button><button>很高</button></div><button class="switch on" data-switch="1"><span class="knob"></span></button><button class="switch" data-switch="0"><span class="knob"></span></button></div>
    <div class="statelbl">输入</div>
    <div style="display:grid;gap:8px;max-width:420px"><input class="input" placeholder="群名（默认用文件夹名）"/><div class="input-row"><input class="input input--mono" value="~/orca/projects/quattro"/><button class="btn">${I("folder", 16)}选择</button></div></div>
    <div class="statelbl">菜单 · 提示</div>
    <div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">
      <div class="menu" style="width:260px"><div class="menu-list"><div class="menu-item" style="background:var(--surface-hover)">${I("reply", 16)}<span class="nm">回复这条</span><span class="right">R</span></div><div class="menu-item">${I("copy", 16)}<span class="nm">复制</span><span class="right">⌘C</span></div><div class="menu-item">${I("library", 16)}<span class="nm">存到资料库</span><span></span></div><div class="menu-item">${I("tasks", 16)}<span class="nm">转成任务卡</span><span></span></div></div></div>
      <div class="toast" style="width:320px">${I("stage-done", 16)}<span class="grow">#98 叫醒我 已完成</span><button class="btn btn--sm btn--ghost">查看</button></div></div>`;
  el.innerHTML = `<div class="sec-head"><span class="label num"><i>08</i>基础控件</span><div><h2>基础控件</h2>
    <p>全部单色、平面：主按钮是墨色实底，其余是一层浅的面加一条细描边。<b>按下不缩放</b>：底色深一级、整体下沉 1px（40ms 按下，160ms 回位），像按一个键。分段控件的滑块两条边分别用弹簧追，往前的边先到，像一滴液体滑过去。琥珀不用在任何按钮上。</p></div></div>
    <div class="duo"><div data-theme="graphite">${set()}</div><div data-theme="paper">${set()}</div></div>`;
});
