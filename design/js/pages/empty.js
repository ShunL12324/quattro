// Page F · empty state and the new-group dialog
Q.pages.empty = (host) => {
  const { I, E } = Q;
  const engines = [["claude", "Claude Code"], ["codex", "Codex"], ["agy", "Antigravity"]];
  host.innerHTML = `<div class="win-fit">${Q.win(`<div class="shell">${Q.rail("")}<section class="canvas canvas--page"><div class="empty"><div id="emptyMark"></div><h3>先建一个群</h3><p>一个群对应一个项目。它从一位负责人开始，负责人会按需要自己招人。</p><button class="btn btn--primary">${I("plus", "row")}新建群</button></div></section></div>`, { height: 600 })}</div>
    <div class="win-fit"><div class="win mat-frame win--dialog" style="height:600px"><div class="dialog">
      <div class="dialog-head"><h4>新建群</h4><button class="icon-btn">${I("close", "row")}</button></div>
      <div class="dialog-body">
        <label class="field"><span class="lbl">主要工作目录</span><div class="input-row"><input class="input input--mono" value="~/projects/voiceturbo" /><button class="btn">${I("folder", "row")}选择</button></div></label>
        <label class="field"><span class="lbl">群名</span><input class="input" value="voiceturbo" /><span class="help">默认取目录名</span></label>
        <div class="field"><span class="lbl">负责人</span><div><div class="seg" data-seg><span class="thumb"></span>${engines.map(([id, n], i) => `<button class="${i === 0 ? "on" : ""}">${E(id, { mode: i === 0 ? "color" : "mono" })}${n}</button>`).join("")}</div></div><span class="help">模型和自定义提示可以稍后在群设置里改</span></div>
      </div>
      <div class="dialog-foot"><button class="btn btn--ghost">取消</button><button class="btn btn--primary">建群</button></div>
    </div></div></div>`;
};
