(function () {
  "use strict";
  const {I, M, E, tile, track, flag, STAGES} = Q;
  const $ = selector => document.querySelector(selector);
  const esc = value => String(value).replace(/[&<>"']/g, char => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[char]);
  const iconButton = (action, icon, label) => `<button class="ic" data-act="${action}" aria-label="${label}" title="${label}">${I(icon,17)}</button>`;
  const btn = (action, body, cls = "") => `<button class="${cls}" data-act="${action}">${body}</button>`;
  const goTask = (id, label, cls = "task-link") => `<button class="${cls}" data-task="${id}">${label}</button>`;
  const stageIcons = ["stage-queued","stage-active","stage-review","stage-done"];
  const engines = {claude:["Claude Code","Sonnet 5.5","Opus 5.5"],codex:["Codex","gpt-6.2-sol","gpt-6.2-astra"],agy:["Antigravity","Gemini 4 Carbon","Gemini 4 Flash"]};
  const initial = [
    [14,"数据库迁移脚本",1,"be2","等待旧表保留策略","迁移脚本已写好。需要决定旧表 users_v1 的保留期限，才能确定回填步骤。"],
    [12,"登录页 500 修复",2,"be","两个回归测试通过","已修复会话过期后的登录错误。过期重试和刷新失败两条路径的回归测试均已通过。"],
    [13,"设置页重做",2,"fe","新版布局已提交","群设置与负责人配置已按新稿完成，等待评审。"],
    [17,"运行日志按事件分组",1,"be","已接入三类事件","已接入消息、工具调用和退出事件，正在补全异常退出样例。"],
    [15,"发布流程脚本",0,"lead","等待分派","待登录修复合并后，补上发布前的检查脚本。"],
    [16,"命令面板快捷键",0,"fe","等待开始","为命令面板接入全局快捷键。"],
    [9,"群聊消息分页",3,"be","分页已上线","长会话可向上加载早期消息。"],
    [10,"更新应用图标",3,"fe","图标已替换","已更新窗口和桌面图标。"],
    [11,"限制成员连续唤醒",3,"lead","已合并","已加入群内连续唤醒上限。"]
  ];
  const makeTasks = rows => rows.map(([id,title,stage,owner,note,outcome])=>({id,title,stage,owner,note,outcome}));
  function project(name, icon, unread=0, rows=[], members=["lead"]) {
    return {name,icon,unread,tasks:makeTasks(rows),members,asked:false,extra:[],draft:"",to:"lead",reply:null,files:[],typing:"",
      settings:{path:`~/orca/projects/${name}`,budget:30,notify:true,engine:"claude",model:"Sonnet 5.5",effort:"高",prompt:"合并前跑完测试。"}};
  }
  const groups = [
    project("quattro","quartet",0,initial,Object.keys(M)),
    project("cc-wechat","chat",3,[[5,"恢复断线后的消息投递",2,"be","重连测试通过","已验证重连后仅投递一次。"]],["lead","be"]),
    project("voiceturbo","beacon",0,[[3,"导出录音",3,"fe","导出已完成","录音可以导出为 WAV。"]],["lead","fe"]),
    project("comfy-portal","board",12,[[7,"同步工作流列表",1,"fe","受阻 · 等待接口样例","接口响应字段尚未确定，等待上游提供样例。"]],["lead","fe"]),
    project("dissertation","file")
  ];
  groups[0].asked = true;
  groups[3].tasks[0].blocked = true;
  let g=groups[0], view="chat", panel=openWide(), detail=null, detailTab="进展", folds=new Set(), scrollTop=0;
  let pendingFocus=null, teamMember="lead";
  const opener = $("#dialog");
  const isMac = /Mac/.test(navigator.platform);
  const shortcut = isMac ? "⌘ K" : "Ctrl K";
  function openWide(){return window.innerWidth>700;}
  function paintFrame() {
    const title = QWordmark.wordmark({height:12,cap:"round",accent:"currentColor"});
    const lights = `<div class="traffic" aria-hidden="true"><i></i><i></i><i></i></div>`;
    $("#frame").innerHTML = `${isMac?lights:""}<div class="brand" aria-label="Quattro">${title}</div>${isMac?"":`<div class="caption" aria-hidden="true">${["win-min","win-max","win-close"].map(n=>`<span>${I(n,16)}</span>`).join("")}</div>`}`;
  }
  function paintRail() {
    const paper = document.documentElement.dataset.theme==="paper";
    $("#rail").innerHTML=`
      <button class="search-button" data-act="search" title="搜索项目和任务">${I("search",16)}<span class="txt">搜索</span><span class="grow"></span><kbd>${shortcut}</kbd></button>
      <div class="projects"><div class="rail-label"><span>项目群</span>${iconButton("new","plus","新建项目群")}</div>
      ${groups.map((p,i)=>`<button class="group" data-project="${i}" aria-label="${esc(p.name)}" title="${esc(p.name)}" aria-current="${g===p}">${I(p.icon,16)}<span>${esc(p.name)}</span>${p.asked?`<span class="num needs-num" title="1 件待你决定">1</span>`:p.unread?`<span class="num">${p.unread}</span>`:""}</button>`).join("")}</div>
      <div class="rail-foot">${btn("settings",`${I("dial",17)}<span class="txt">群设置</span>`)}<span class="grow"></span>${iconButton("theme","theme",paper?"切换至 Graphite 深色":"切换至 Paper 浅色")}</div>`;
  }
  function paintHead() {
    $("#project-head").innerHTML=`<div class="project-title"><h1>${esc(g.name)}</h1><small>${I("folder",12)}${esc(g.settings.path)}</small></div>
      <nav class="view-tabs" aria-label="项目视图">${[["chat","对话"],["board","看板"]].map(([v,n])=>`<button data-view="${v}" aria-current="${view===v?"page":"false"}">${I(v,15)}${n}</button>`).join("")}</nav>
      ${btn("team",`<span class="stack">${g.members.slice(0,3).map(n=>tile(M[n],"av--sm")).join("")}</span>团队 · ${g.members.length}`,"team-button")}
      ${view==="chat"&&!panel?iconButton("panel","panel","显示任务面板"):""}`;
  }
  function boss(text, when, to="lead") {
    return `<article class="boss"><div class="by"><span>你</span><time>${esc(when)}</time></div><div class="bubble" title="发给 ${esc(to)}">${esc(text)}</div></article>`;
  }
  function msg(name,when,body,extra=""){
    return `<article class="message">${tile(M[name])}<div><div class="by"><strong>${name}</strong><small>${M[name].role}</small><time>${when}</time></div><div class="speech">${body}</div>${extra}</div></article>`;
  }
  function thread(){
    if(g!==groups[0]) {
      const t=g.tasks[0];
      return t?msg(t.owner,"14:20",esc(t.outcome),goTask(t.id,`#${t.id} ${esc(t.title)} ${I("chevron-right",12)}`)):"";
    }
    const receipt=goTask(12,`<span class="receipt-icon">${I("branch",18)}</span><span><strong>q/12-login-fix</strong><small>3 个文件 · 2 项测试通过</small></span>${I("chevron-right",14)}`,"receipt");
    return boss("登录页偶尔报 500，查一下。设置页按新稿重做，数据库迁移也可以开始了。","14:02")+
      msg("lead","14:03","登录修复交给 @be，设置页交给 @fe。@be2 先检查迁移时要保留哪些数据。")+
      msg("be2","14:09","@boss 旧表 <code>users_v1</code> 要保留一个版本吗？保留的话，回填大约多花 20 分钟。",goTask(14,"#14 数据库迁移脚本 "+I("chevron-right",12)))+
      msg("fe","14:26","设置页已按新稿重做。群配置和负责人的模型现在可以在同一页修改。")+
      msg("be","14:31","找到原因了：会话过期后没有刷新 token。修复已提交，两个回归测试都通过了。",receipt);
  }
  function compose() {
    const t=g.tasks.find(t=>t.id===g.reply);
    return `<div class="typing" role="status">${g.typing?`${tile(M[g.typing],"av--sm")} ${g.typing} 正在输入…`:""}</div>
      <div class="composer">${t?`<div class="reply-ctx">${I("reply",13)} 回复 #${t.id} · ${esc(t.title)} ${btn("cancelreply",I("close",12))}</div>`:""}
      ${g.files.length?`<div class="reply-ctx">${I("attach",13)}${esc(g.files.join("、"))}${btn("clearfiles",I("close",12))}</div>`:""}
      <textarea id="draft" rows="1" aria-label="群消息" placeholder="给团队发消息…">${esc(g.draft)}</textarea>
      <div class="tools">${iconButton("attach","attach","添加附件")}${iconButton("mention","at","选择收件人")}<span class="grow"></span>
      ${btn("mention",`发给 ${g.to} ${I("chevron-down",12)}`,"to")}<button data-act="send" class="ic send" ${(g.draft.trim()||g.files.length)?"":"disabled"} title="发送 · Enter" aria-label="发送">${I("send",17)}</button></div></div>`;
  }
  function paintChat() {
    $("#center").className="chat-view";
    let content=thread()+g.extra.map(m=>m.boss?boss(m.text,m.when,m.to):msg(m.name,m.when,esc(m.text))).join("");
    $("#center").innerHTML=`<div class="chat-scroll"><div class="transcript">${content?`<div class="date">今天 · 12 月 5 日</div>${content}`:`<div class="empty">群已建好，可以给 lead 发第一条消息。</div>`}</div></div><div class="dock">${compose()}</div>`;
    $(".chat-scroll").scrollTop=scrollTop;
  }
  function taskRow(t){
    return goTask(t.id,`<strong>${esc(t.title)}</strong><small>#${t.id} · ${esc(t.note)}</small>${tile(M[t.owner],"av--sm")}`,"task-row");
  }
  function decision(){
    return `<article class="decision-box"><div class="signal">${I("at",15)}待你决定<time>14:09</time></div>
      <h3>迁移后保留旧表吗？</h3><p><code>users_v1</code> 多保留一版，回填约多 20 分钟。</p>
      <div class="decision-actions">${btn("reply",I("reply",14)+" 回复 be2","primary")}${goTask(14,"查看 #14 "+I("chevron-right",13),"")}</div></article>`;
  }
  function batch(stage){
    const tasks=g.tasks.filter(t=>t.stage===stage&&!(g.asked&&t.id===14));
    if(!tasks.length)return "";
    if(stage===3||stage===0) {
      const open=folds.has(stage);
      return `<div class="fold ${stage===0?"first":""}"><button data-fold="${stage}" aria-expanded="${open}">${I("chevron-right",14)}${stage===3?"今天完成":"待开始"}<span class="num">${tasks.length}</span></button>${open?tasks.map(taskRow).join(""):""}</div>`;
    }
    return `<section class="batch"><h3 class="rule-title">${I(stageIcons[stage],15)}${STAGES[stage]}<span class="num">${tasks.length}</span></h3>${tasks.map(taskRow).join("")}</section>`;
  }
  const sceneStart=Date.now();
  function whenNow(){
    const minutes=14*60+32+Math.floor((Date.now()-sceneStart)/60000);
    return [Math.floor(minutes/60)%24,minutes%60].map(x=>String(x).padStart(2,"0")).join(":");
  }
  function detailBody(t){
    if(detailTab==="消息"){
      const replies=g.extra.filter(m=>m.task===t.id);
      return `<div class="history">${msg(t.owner,t.id===14?"14:09":"14:31",esc(t.outcome))}${replies.map(m=>m.boss?boss(m.text,m.when,m.to):msg(m.name,m.when,esc(m.text))).join("")}</div>`;
    }
    if(detailTab==="变更"){
      if(g!==groups[0]||t.id!==12)return `<p class="muted">当前没有已提交的变更。</p>`;
      return `<p class="owner-line">${I("branch",15)}<code>q/12-login-fix</code></p>${[
        ["src/auth/session.rs","+22 −6","- if token.expired() { return Err(Error::Unauthorized) }","+ if token.expired() { return refresh_and_replay(req).await; }"],
        ["src/auth/session_test.rs","+14","", "+ assert!(expired_session_retries().await);"],
        ["web/src/api/client.ts","+2 −3","- return response;","+ return await retrySession(response);"]
      ].map(([path,stat,del,add],i)=>`<details ${i===0?"open":""}><summary><code>${path}</code> <small>${stat}</small></summary><pre>${esc([del,add].filter(Boolean).join("\n"))}</pre></details>`).join("")}`;
    }
    const events = g===groups[0]&&t.id===12?[["14:31","修复与回归测试已交给 lead 评审"],["14:19","定位到会话刷新逻辑"],["14:05","be 开始排查"],["14:02","lead 创建任务"]]:[[t.id===14?"14:09":"14:20",t.note],["14:02",`lead 分派给 ${t.owner}`]];
    return `<ul class="history">${events.map(([time,n])=>`<li><time>${time}</time><span>${esc(n)}</span></li>`).join("")}</ul>`;
  }
  function paintPanel() {
    $("#surface").className=detail?`detail ${view==="board"?"with-board-detail":""}`:panel&&view==="chat"?"":"no-panel";
    if(!detail){
      $("#inspector").innerHTML=`<div class="panel-pad"><div class="ins-head"><h2>任务</h2>${iconButton("panel","panel","收起任务面板")}</div>
      ${g.asked?decision():""}${[2,1,0,3].map(batch).join("")}${g.tasks.length?"":'<p class="muted">暂无任务</p>'}</div>`;
      return;
    }
    const t=detail;
    $("#inspector").innerHTML=`<div class="panel-pad drawer"><div class="ins-head">${btn("back",I("arrow-right",15)+" 返回"+(view==="board"?"看板":"任务"),"back")}<small>#${t.id}</small></div>
      <h2 class="detail-title">${esc(t.title)}</h2><div class="owner-line">${tile(M[t.owner],"av--sm")} ${t.owner} · ${M[t.owner].role} ${E(M[t.owner].engine,{size:14})}</div>
      <p class="outcome">${esc(t.outcome)}</p>${g.asked&&t.id===14?btn("reply",I("reply",14)+" 回复 be2","primary"):""}${t.blocked?flag("blocked"):""}
      <div class="detail-track">${track(t.stage===3?4:t.stage,{lg:true})}</div>
      <nav class="detail-tabs" aria-label="任务详情">${["进展","变更","消息"].map(n=>`<button data-detail-tab="${n}" aria-pressed="${detailTab===n}">${n}</button>`).join("")}</nav>${detailBody(t)}</div>`;
  }
  function paintBoard(){
    $("#center").className="";
    $("#center").innerHTML=`<div class="board">${STAGES.map((n,i)=>{
      const ts=g.tasks.filter(t=>t.stage===i);
      return `<section class="board-column"><h2>${I(stageIcons[i],17)}${n}<small>${ts.length}</small></h2>${ts.map(t=>goTask(t.id,`<strong>${esc(t.title)}</strong>${g.asked&&t.id===14?flag("needs"):t.blocked?flag("blocked"):""}<footer><small>#${t.id}</small>${tile(M[t.owner],"av--sm")}</footer>`,"board-card")).join("")}</section>`;
    }).join("")}</div>`;
  }
  const option=(v,current)=>`<option ${v===current?"selected":""}>${esc(v)}</option>`;
  function paintSettings() {
    $("#center").className="";
    const s=g.settings;
    const field=(label,description,control)=>`<label class="field"><span>${label}${description?`<small>${description}</small>`:""}</span>${control}</label>`;
    $("#center").innerHTML=`<div class="settings"><form id="settings-form"><header class="settings-heading"><h2>群设置</h2><small role="status" id="saved"></small><button type="submit" class="primary">保存设置</button></header><h3>项目</h3>
      ${field("群名","",`<input name="name" required maxlength="40" value="${esc(g.name)}">`)}
      ${field("主要工作目录","成员默认从这里开始",`<input class="code" name="path" required value="${esc(s.path)}">`)}
      ${field("成员间接力上限","你不发言时，成员最多互相唤醒的次数",`<input name="budget" type="number" required min="1" max="999" value="${s.budget}">`)}
      ${field("完成时通知","",`<input name="notify" type="checkbox" ${s.notify?"checked":""}>`)}
      <h3>负责人</h3>${field("引擎","切换后开始新会话",`<span class="engine-select"><span id="engine-mark">${E(s.engine)}</span><select name="engine">${Object.entries(engines).map(([k,[label]])=>`<option value="${k}" ${k===s.engine?"selected":""}>${label}</option>`).join("")}</select></span>`)}
      ${field("模型","",`<select name="model">${engines[s.engine].slice(1).map(v=>option(v,s.model)).join("")}</select>`)}
      ${field("推理强度","",`<select name="effort">${efforts(s.engine,s.model).map(v=>option(v,s.effort)).join("")}</select>`)}
      ${field("自定义提示","每轮附加到负责人的系统提示",`<textarea rows="2" name="prompt">${esc(s.prompt)}</textarea>`)}
      </form></div>`;
  }
  function efforts(engine,model){
    if(engine==="agy")return ["低","中","高"];
    if(engine==="claude")return ["低","中","高","很高","最高"];
    return model==="gpt-6.2-astra"?["低","中","高","很高"]:["极低","低","中","高","很高"];
  }
  function render() {
    paintRail(); paintHead();
    if(view==="chat")paintChat(); else if(view==="board")paintBoard(); else paintSettings();
    paintPanel();
  }
  function setView(v){
    if(view==="chat")scrollTop=$(".chat-scroll")?.scrollTop||0;
    view=v; detail=null; render();
  }
  function switchProject(p){
    g=p; g.unread=0; view="chat"; detail=null; folds=new Set(); scrollTop=0;
    if(!g.tasks.length)panel=false;
    render();
  }
  function showTask(id,el){
    const t=g.tasks.find(x=>x.id===Number(id)); if(!t)return;
    pendingFocus=el; detail=t; detailTab=el?.classList.contains("receipt")?"变更":"进展";
    paintPanel(); $("#inspector").scrollTop=0; $(".back").focus({preventScroll:true});
  }
  function back() {
    detail=null; paintPanel();
    if(pendingFocus?.isConnected)pendingFocus.focus({preventScroll:true}); else $("#surface [data-task]")?.focus({preventScroll:true});
  }
  function openDialog(title,body) {
    opener.innerHTML=`<header><h2 id="dialog-title">${title}</h2>${iconButton("dismiss","close","关闭")}</header>${body}`;
    opener.setAttribute("aria-labelledby","dialog-title");
    if(!opener.open)opener.showModal();
    (opener.querySelector("input")||opener.querySelector("button")).focus();
  }
  function results(term) {
    const hits=[];
    groups.forEach((p,i)=>{
      if(p.name.toLowerCase().includes(term))hits.push(`<button class="item" data-project="${i}">${I(p.icon,15)}${esc(p.name)}<small>项目群</small></button>`);
      p.tasks.filter(t=>(`#${t.id} ${t.title}`).toLowerCase().includes(term)).forEach(t=>hits.push(`<button class="item" data-hit="${i}/${t.id}">${I("tasks",15)}${esc(t.title)}<small>${esc(p.name)} · #${t.id}</small></button>`));
    });
    return hits.join("")||'<p class="muted">没有匹配结果</p>';
  }
  function team(){
    if(!g.members.includes(teamMember))teamMember="lead";
    const m=M[teamMember], t=g.tasks.find(t=>t.owner===teamMember&&t.stage===1);
    openDialog("项目团队",g.members.map(n=>`<button class="item" data-member="${n}" aria-pressed="${teamMember===n}">${tile(M[n],"av--sm")}${n}<small>${M[n].role}</small></button>`).join("")+
      `<div class="member-log"><h3>${teamMember} · 运行记录</h3><div class="owner-line">${E(m.engine)}${engines[m.engine][0]}</div><p>${t?`14:06 · 开始处理 #${t.id} ${esc(t.title)}`:"当前没有运行中的任务。"}</p></div>`);
  }
  function refreshDock(focus=false){
    if(view!=="chat")return;
    $(".dock").innerHTML=compose(); resizeDraft(); if(focus)$("#draft").focus();
  }
  function resizeDraft(){
    const el=$("#draft"); if(!el)return;
    el.style.height="auto"; el.style.height=Math.min(92,el.scrollHeight)+"px";
  }
  function reply(){
    g.reply=14; g.to="be2"; detail=null;
    if(view!=="chat"){setView("chat");}else{paintPanel();}
    if(!openWide()){panel=false;paintHead();paintPanel();}
    refreshDock(true);
  }
  function send(){
    const text=g.draft.trim();
    if(!text&&!g.files.length)return;
    const p=g, to=p.to, task=p.reply;
    p.extra.push({boss:true,text:[text,...p.files.map(f=>`📎 ${f}`)].filter(Boolean).join("\n"),when:whenNow(),to,task});
    if(task===14&&p.asked){
      p.asked=false;
      const t=p.tasks.find(t=>t.id===14);
      t.note="已收到你的决定"; t.outcome=`旧表保留策略已收到回复：${text}`;
    }
    p.draft="";p.reply=null;p.to="lead";p.files=[];p.typing=to;
    scrollTop=1e8;render();$("#draft").focus();
    const delivery=(p.delivery||0)+1;p.delivery=delivery;
    setTimeout(()=>{
      if(delivery===p.delivery)p.typing="";
      p.extra.push({name:to,when:whenNow(),task,text:task===14?"收到，我按这条决定继续迁移。":"收到，我来跟进。"});
      if(g===p&&view==="chat"){
        const sc=$(".chat-scroll"); const bottom=sc.scrollHeight-sc.scrollTop-sc.clientHeight<50;
        sc.querySelector(".transcript").insertAdjacentHTML("beforeend",msg(to,whenNow(),esc(p.extra.at(-1).text)));
        if(bottom)sc.scrollTop=sc.scrollHeight;
        if(!p.typing)$(".typing").replaceChildren();
      }
    },1800);
  }
  document.addEventListener("click",ev=>{
    const b=ev.target.closest("button"); if(!b)return;
    if(b.hasAttribute("data-project")){if(opener.open)opener.close();switchProject(groups[+b.dataset.project]);return;}
    if(b.dataset.task){showTask(b.dataset.task,b);return;}
    if(b.dataset.hit){const [p,id]=b.dataset.hit.split("/");opener.close();switchProject(groups[+p]);showTask(id);return;}
    if(b.dataset.view){setView(b.dataset.view);return;}
    if(b.dataset.fold){const f=+b.dataset.fold;if(folds.has(f))folds.delete(f);else folds.add(f);paintPanel();$(`[data-fold="${f}"]`).focus({preventScroll:true});return;}
    if(b.dataset.detailTab){detailTab=b.dataset.detailTab;paintPanel();$(`[data-detail-tab="${detailTab}"]`).focus();return;}
    if(b.dataset.to){g.to=b.dataset.to;if(g.to!=="be2")g.reply=null;opener.close();refreshDock(true);return;}
    if(b.dataset.member){teamMember=b.dataset.member;team();$(`[data-member="${teamMember}"]`).focus();return;}
    switch(b.dataset.act){
      case "theme": document.documentElement.dataset.theme=document.documentElement.dataset.theme==="paper"?"graphite":"paper";paintRail();$("[data-act=theme]").focus({preventScroll:true});break;
      case "panel": panel=!panel;detail=null;paintPanel();paintHead();$("[data-act=panel]").focus({preventScroll:true});break;
      case "reply": reply();break;
      case "back": back();break;
      case "team": team();break;
      case "settings": setView("settings");break;
      case "mention": openDialog("发给谁",g.members.map(n=>`<button class="item" data-to="${n}">${tile(M[n],"av--sm")}${n}<small>${M[n].role}</small></button>`).join(""));break;
      case "attach": $("#files").click();break;
      case "clearfiles":g.files=[];refreshDock(true);break;
      case "cancelreply":g.reply=null;g.to="lead";refreshDock(true);break;
      case "dismiss":opener.close();break;
      case "search":openDialog("搜索",`<input id="query" aria-label="搜索项目或任务" placeholder="项目名、任务或编号"><div id="results">${results("")}</div>`);break;
      case "new":openDialog("新建项目群",`<form id="new-group"><label>项目名称<input name="name" required maxlength="40" placeholder="项目名"></label><button class="primary">创建</button></form>`);break;
      case "send":send();break;
    }
  });
  document.addEventListener("input",ev=>{
    if(ev.target.id==="query")$("#results").innerHTML=results(ev.target.value.trim().toLowerCase());
    if(ev.target.id==="draft"){
      g.draft=ev.target.value;$("[data-act=send]").disabled=!g.draft.trim()&&!g.files.length;resizeDraft();
    }
    if(ev.target.form?.id==="settings-form")$("#saved").textContent="";
  });
  document.addEventListener("change",ev=>{
    if(ev.target.id==="files"){g.files.push(...Array.from(ev.target.files,f=>f.name));ev.target.value="";refreshDock(true);}
    if(ev.target.closest("#settings-form")&&["engine","model"].includes(ev.target.name)){
      const f=ev.target.form.elements, id=f.engine.value;
      if(ev.target.name==="engine"){
        f.model.innerHTML=engines[id].slice(1).map(v=>option(v,engines[id][1])).join(""); $("#engine-mark").innerHTML=E(id);
      }
      const e=f.model.value==="gpt-6.2-sol"||f.model.value==="Gemini 4 Flash"?"中":"高";
      f.effort.innerHTML=efforts(id,f.model.value).map(v=>option(v,e)).join("");
    }
  });
  document.addEventListener("submit",ev=>{
    ev.preventDefault(); const f=ev.target.elements;
    if(!f.name.value.trim()){f.name.focus();return;}
    if(ev.target.id==="new-group"){
      const p=project(f.name.value.trim(),"folder");groups.push(p);opener.close();switchProject(p);
    }else if(ev.target.id==="settings-form"){
      g.name=f.name.value.trim();
      for(const k of ["path","engine","model","effort","prompt"])g.settings[k]=f[k].value;
      g.settings.budget=Number(f.budget.value);g.settings.notify=f.notify.checked;
      paintHead();paintRail();$("#saved").textContent="已保存";
    }
  });
  document.addEventListener("keydown",ev=>{
    if(ev.isComposing||ev.keyCode===229)return;
    if(ev.key==="Enter"&&!ev.shiftKey&&ev.target.id==="draft"){ev.preventDefault();send();}
    if(ev.key.toLowerCase()==="k"&&(ev.ctrlKey||ev.metaKey)){ev.preventDefault();$("[data-act=search]").click();}
    if(ev.key==="Escape"&&!opener.open){if(detail)back();else if(view==="settings")setView("chat");}
  });
  const theme=new URLSearchParams(location.search).get("theme");
  if(theme==="paper")document.documentElement.dataset.theme=theme;
  paintFrame();render();
})();
