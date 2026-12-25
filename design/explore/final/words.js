// The panel's own words, [English, Chinese].
export const W = {
  asks: ["Waiting for you", "等你"], works: ["In progress", "在做"], next: ["To do", "待开始"], done: ["Done", "已完成"], waits: ["Waiting", "等待中"], new: ["Just begun", "刚开始"], idle: ["Not begun", "未开始"],
  yours: ["Your call", "待你决定"], answer: ["Answer", "回答"], confirm: ["Confirm", "确定"], own: ["Or write your own", "或自己写"], owner: ["Owner", "负责人"], noOwner: ["No owner yet", "还没有负责人"],
  threads: ["Threads", "Thread"], tasks: ["Tasks", "任务"], changes: ["Changes", "改动"], checks: ["Checks", "检查"], passed: ["Passed", "已通过"], untried: ["Not tried", "没有试过"], changed: ["Changed", "改动"],
  files: ["Files", "文件"], commits: ["Commits", "提交"], library: ["Knowledge", "知识"], settings: ["Project settings", "项目设置"],
  nochecks: ["No checks recorded", "没有检查记录"], nofiles: ["No files changed", "没有改动文件"], openTask: ["Open the task", "打开任务"],
  rest: ["Rest of the project", "项目里的其他改动"], restSub: ["3 files not committed, 6 other threads", "3 个文件未提交，另有 6 个 thread"], loose: ["Changes outside the threads", "不属于任何 thread 的改动"], looseSub: ["3 files", "3 个文件"],
  allChanges: ["Changes in the project", "项目里的改动"], allChangesSub: ["4 branches, 3 files not committed", "4 个分支，3 个文件未提交"],
  noGoal: ["No goal written yet", "还没写目标"], noStepsIdle: ["Nobody has begun. Write in the thread and someone takes it.", "还没人开始。在 thread 里说一句，就会有人接手。"],
  members: ["Members", "成员"], addMember: ["Add a member", "添加成员"], room: ["The room", "房间"], office: ["Open the office", "打开办公室"], close: ["Close", "关闭"], main: ["Headquarters", "总部"], project: ["The whole project", "整个项目"], free: ["Free", "空闲"], officeName: ["Office", "办公室"], talk: ["Chat", "对话"],
  brief: ["Brief", "任务说明"], goal: ["Goal", "目标"], doneWhen: ["Done when", "完成标准"], words: ["Your words", "你的原话"], decisions: ["Decided", "已决定"], startFiles: ["Files to know", "相关文件"], about: ["Related", "相关任务"], byHq: ["Written by headquarters", "由总部填写"], byYou: ["Started by you", "由你开始"], edit: ["Change", "修改"], save: ["Save", "保存"], cancel: ["Cancel", "取消"], add: ["Add", "添加"],
  began: ["Began", "已开始"], failed: ["Failed", "失败"], finishedEvent: ["Finished", "已完成"], sendOwner: ["Headquarters looks for an owner. You can already go on.", "总部正在找负责人，你可以继续写。"], blank: ["What do you want done?", "想做什么？"], blankSub: ["Write it below. The lead finds somebody for it, and the work begins.", "写在下面，主管会安排人，然后开始。"], blankPanel: ["Its goal, steps and changes appear here.", "目标、步骤和改动会显示在这里。"], newThread: ["New thread", "新 thread"], search: ["Message", "消息"], now: ["just now", "刚刚"],
  asksShort: ["Has a question", "有问题"], saidLast: ["Said about it", "相关消息"], asksYou: ["Has a question for you", "有问题要问你"], nobody: ["Nobody has begun", "还没人开始"], leadNote: ["Hands out the work", "分配工作"], allFree: ["Everybody is free", "大家都空闲"], again: ["Try again", "重试"], notSaid: ["Not written yet", "还没写"], settingsShort: ["Settings", "设置"], step: ["Step", "步骤"], findOwner: ["Headquarters looks for an owner", "总部正在找负责人"], nextUp: ["Next", "下一步"],
  moreGroups: ["More threads", "更多 thread"], find: ["Find a thread", "查找 thread"], editGoal: ["Change the goal", "修改目标"], grip: ["Drag to make the office larger or smaller", "拖动调整办公室高度"], write: ["Write to this thread", "在这个 thread 里说"], writeHq: ["Write to the lead", "写给主管"], blankWrite: ["What is it about?", "是什么事？"],
  owned: ["Waits for nobody, has no owner", "没在等谁，也没人负责"],
};
export const F = {
  noSteps: (n) => [`Steps appear here once ${n} has cut up the work, with the files they change below them.`, `${n} 拆分好工作后，这里会列出步骤，下面是改动的文件。`],
  people: (l) => (l.length > 3 ? [`${l.slice(0, 2).join(", ")} and ${l.length - 2} more`, `${l.slice(0, 2).join("、")} 等 ${l.length} 人`] : [l.join(", "), l.join("、")]), said: (n) => [n === 1 ? "1 message" : `${n} messages`, `${n} 条消息`],
  threads: (n) => [n === 1 ? "1 thread" : `${n} threads`, `${n} 个 thread`], waitYou: (n) => [n === 1 ? "1 waits for you" : `${n} wait for you`, `${n} 个等你`], since: (t) => [`Since you were last here, ${t}`, `你上次离开后，${t} 起`], told: (n) => [`Changed by you. ${n} has been told`, `你改过，${n} 已知道`], quiet: (n) => [`${n} threads with nobody at work`, `${n} 个 thread 现在没人工作`],
  steps: (d, t) => [`${d} of ${t} steps`, `${t} 步完成 ${d} 步`], parts: (d, t) => [`${d} of ${t}`, `${d}/${t}`], min: (m) => (m >= 60 ? [`${Math.floor(m / 60)} h ${m % 60} min`, `${Math.floor(m / 60)} 小时 ${m % 60} 分`] : [`${m} min`, `${m} 分钟`]),
  finished: (n) => [`${n} finished`, `已完成 ${n} 步`], files: (n) => [n === 1 ? "1 file" : `${n} files`, `${n} 个文件`], passed: (n) => [n === 1 ? "1 check passed" : `${n} checks passed`, `${n} 项检查通过`], untried: (n) => [`${n} not tried`, `${n} 项没试`],
  goesOn: () => ["Answered", "已回答"], more: (n) => [`${n} more`, `还有 ${n} 个`], holds: (n) => [n === 1 ? "holds up 1 step" : `holds up ${n} steps`, `有 ${n} 步在等`], asks: (w) => [`${w} asks`, `${w} 提问`], also: (x) => [`Also changed in “${x[0]}”`, `“${x[1]}”也改了这个文件`],
  free: (n) => [`${n} free`, `${n} 人空闲`], opened: (x) => [`New thread: ${x}`, `新 thread：${x}`], done: (x) => [`Finished: ${x}`, `已完成：${x}`], failed: (x) => [`Failed: ${x}`, `失败：${x}`],
  away: (d, f) => [`While you were away: ${[d && `${d} finished`, f && `${f} failed`].filter(Boolean).join(", ")}`, `你离开期间：${[d && `${d} 个完成`, f && `${f} 个失败`].filter(Boolean).join("，")}`],
  atWork: (n) => [`${n} at work`, `${n} 人在工作`], resting: (n) => [`${n} resting`, `${n} 人空闲`], waitsFor: (x) => [`Waits for “${x[0]}”`, `等“${x[1]}”`], took: (m) => [`took ${F.min(m)[0]}`, `用时 ${F.min(m)[1]}`],
};
