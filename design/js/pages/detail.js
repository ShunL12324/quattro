// Page C · task detail sheet; the whole window behind it dims evenly.
Q.pages.detail = (host) => {
  const { I, E, M, tile, track } = Q;
  const files = [["src/auth/session.rs", 22, 6, "M"], ["src/auth/session_test.rs", 14, 0, "A"], ["web/src/api/client.ts", 2, 3, "M"]];
  const diff = [["hunk", "@@ src/auth/session.rs:41 @@"], ["", "     let token = store.access_token()?;"], ["del", "-    if token.expired() { return Err(Error::Unauthorized) }"], ["add", "+    if token.expired() {"], ["add", "+        let token = refresh(&store).await?;"], ["add", "+        return replay(req, token).await;"], ["add", "+    }"]];
  const timeline = [["stage-review", "交给评审", "14:31", "根因是 session 过期后没刷新 token。修复和两个测试在 q/12-login-fix。"], ["stage-active", "找到原因，开始修", "14:19"], ["stage-active", "开始调查", "14:05"], ["stage-queued", "lead 建卡并分派给 be", "14:02"]];

  host.innerHTML = Q.win(`<div class="shell shell--panel">${Q.rail()}<section class="canvas"><div class="chat-col"><div class="chat-scroll">${Q.chatBody()}</div>${Q.composerStatic()}</div></section>${Q.panel()}

    <div class="sheet"><div class="sheet-head">
      <div class="sheet-bar"><span class="mono t4">#12</span><span class="stage">${I("stage-active", 14)}进行中</span>${Q.flag("review")}<span class="grow"></span><button class="icon-btn" title="在编辑器打开">${I("external", 16)}</button><button class="icon-btn">${I("close", 16)}</button></div>
      <h2>登录页 500 报错修复</h2>
      <div>${track(1, { lg: true, labels: ["待开始 · 2m", "进行中 · 30m", "已完成"] })}</div></div>
      <div class="sheet-body">
        <dl class="facts"><dt>负责人</dt><dd>${tile(M.be, "av--sm")}be · ${E("codex", { size: 12 })}Codex</dd><dt>分派</dt><dd>${tile(M.lead, "av--sm")}lead · 14:02</dd><dt>分支</dt><dd>${I("branch", 14)}<span class="mono">q/12-login-fix</span></dd></dl>
        <div class="seg seg--fill" data-seg><span class="thumb"></span><button>${I("stages", 14)}进展 4</button><button class="on">${I("branch", 14)}变更 <span class="diff-stat"><span class="add">+38</span><span class="del">−9</span></span></button><button>${I("chat", 14)}消息 4</button></div>
        <div class="files">${files.map(([f, a, d, k]) => `<div class="file-row"><span class="file-k">${k}</span><span class="file-name">${f}</span><span class="diff-bar"><i class="a" style="flex:${a}"></i><i class="d" style="flex:${d}"></i></span><span class="diff-stat"><span class="add">+${a}</span><span class="del">−${d}</span></span></div>`).join("")}</div>
        <pre class="diff">${diff.map(([c, t]) => `<span class="${c}">${t.replace(/&/g, "&amp;")}</span>`).join("")}</pre>
        <div class="sheet-actions"><span class="grow t3">通常由 lead 评审并合并。你也可以：</span><button class="btn btn--sm">${I("reply", 14)}打回给 be</button><button class="btn btn--sm btn--ghost">${I("close", 14)}取消任务</button></div>
      </div></div></div>`)
    + `<div class="grid g2" style="margin-top:14px">
      <div class="cell"><span class="label">进展标签</span><div class="timeline" style="margin-top:14px">${timeline.map(([ic, what, when, quote]) => `<div class="tl"><span class="dot">${I(ic, 16)}</span><div><span class="what">${what}</span><span class="when">${when}</span>${quote ? `<div class="quote">${quote}</div>` : ""}</div></div>`).join("")}</div></div>
      <div class="cell"><span class="label">按阶段给出的操作</span><table class="spec-table" style="margin-top:10px"><tbody><tr><td>待开始</td><td>提到最前 · 改派 · 取消</td></tr><tr><td>进行中</td><td>停止这一轮 · 改派 · 取消</td></tr><tr><td>+ 待评审</td><td>打回给负责人（附一句原因）· 取消</td></tr><tr><td>已完成</td><td>重新打开</td></tr></tbody></table><p class="cap">每个操作都在群里留一行事件，并 @ 相关成员。</p></div>
    </div>`;
};
