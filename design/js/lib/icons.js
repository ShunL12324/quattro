// The app's icons: the 「银雕」 set (vega, design-next/icons.js at 61b3a6b), ported into the current
// look. A 24-unit grid; each drawing is [label, still body, moving part, motion, stroke weight,
// body attributes]. The moving part (.part) carries the action that icon-motion.js plays; some
// glyphs add a translucent relief face, and fine etching appears from 18 px. Colour is only
// currentColor (the theme's tokens), with no gradients or ids, so a parsed drawing can be copied
// anywhere.
(() => {
const drawings = {
  search:['搜索','M17.4 9.9a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2.2 5.3 2.1 2.1','m16.5 17.9 1.4-1.4 3.7 3.7-1.4 1.4ZM5.9 9.9a4 4 0 0 1 4-4','glint',1.58],
  add:['添加','M4 12h16','M12 4v16','turn',2],
  close:['关闭','M4 4 20 20','M4 20 20 4','tilt',2],
  min:['最小化','','M4 12h16','down'],
  max:['最大化','M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5q0-1 1-1Z','M4 4h16','open'],
  leftPanel:['群列表','M6 4h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V7q0-3 3-3ZM10.5 4v16','M6.7 8.2v4.6M6.7 15.8v.1','left'],
  rightPanel:['工作面板','M6 4h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V7q0-3 3-3ZM13.5 4v16','M17.3 8.2v4.6m0 3v.1','right'],
  more:['更多','M4 12h.3m15.4 0h.3','M12 12h.3','up',3],
  wifi:['远程连接','M9 14a5 5 0 0 1 6 0M12 18h.1','M3 8a14 14 0 0 1 18 0M6 11a10 10 0 0 1 12 0','up'],
  remote:['设备','M10 17H5a2.5 2.5 0 0 1-2.5-2.5V6A2.5 2.5 0 0 1 5 3.5h11A2.5 2.5 0 0 1 18.5 6v1M2.5 13H10M5 20h6M8 17v3','M15 9.5h5q1.5 0 1.5 1.5v8q0 1.5-1.5 1.5h-5q-1.5 0-1.5-1.5v-8q0-1.5 1.5-1.5Zm2 8h1','lift'],
  gear:['设置','M12 2.4q1.3 0 2 1.1l.6.9q.5.8 1.4.8h1.5q1.4 0 2.2 1.5l.9 1.6q.6 1 0 2.2l-.3.6q-.5.9 0 1.8l.3.6q.6 1.2 0 2.2l-.9 1.6q-.8 1.5-2.2 1.5H16q-.9 0-1.4.8l-.6.9q-.7 1.1-2 1.1t-2-1.1l-.6-.9q-.5-.8-1.4-.8H6.5q-1.4 0-2.2-1.5l-.9-1.6q-.6-1 0-2.2l.3-.6q.5-.9 0-1.8l-.3-.6q-.6-1.2 0-2.2l.9-1.6q.8-1.5 2.2-1.5H8q.9 0 1.4-.8l.6-.9q.7-1.1 2-1.1Z','M15.6 12a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 1 1 7.2 0Z','gear'],
  update:['更新','M20.3 7.2A9.6 9.6 0 1 0 21.5 13.4M20.3 2.4v4.8h-5.2','M9 13.1 12 10l3 3.1M12 10v6.5','up'],
  folder:['文件夹','M3.2 18.6 2.4 6.3Q2.2 4 4.6 4H9l2.8 2.5H17q2 0 2 1.8v1.4','M3.2 18.3 5 11.5q.4-1.6 2-1.6h13q2.2 0 1.6 2.2l-1.8 6.2q-.5 1.7-2.4 1.7H5q-1.9 0-1.8-1.7ZM8 13h4','flap',1.55],
  pin:['置顶','M3.3 20.7 9.2 14.8','M12.1 5.6q-.5-.6.1-1.3l1.3-1.2q.7-.7 1.5 0l6 6q.7.7 0 1.5l-1.2 1.2q-.7.7-1.4 0l-1-1-2.6 4.9-.1 3.1-1.1.8-9.1-9.1.9-1.1 3.2-.2 4.7-2.5Z','pin',1.5],
  branch:['变更','M6 8v7M8.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM6 15l3.5 3.5L6 22l-3.5-3.5Z','M18 2.5 21.5 6 18 9.5 14.5 6ZM18 9.5v1q0 3-3 3h-2q-4 0-4 4.5','lift'],
  book:['资料库','M12 6.7C9.4 4.7 5 4.2 3 4.5V18q5.6-.4 9 2.2 3.4-2.6 9-2.2V4.5q-5.6-.3-9 2.2v13.5M6.2 9l2.6.5m-2.6 2.9 2.6.5','M15.2 5.1v7.5l1.9-1.5 1.3.7V4.5','up'],
  tasks:['任务','M8.3 4.5h-2q-2.3 0-2.3 2.3v12q0 2.3 2.3 2.3h5M16 4.5h1.2q2.3 0 2.3 2.3V9M9.8 2.8h4.4q1.8 0 1.8 1.8v1.8H8V4.6q0-1.8 1.8-1.8ZM8 10.7h6m-6 4h2','M13 17.5 16 20l5.5-7','tick'],
  invite:['邀请成员','M11.8 7.2a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2.4 18.6q.5-4.7 5.8-4.7 5.2 0 6.2 4.4.3 1.7-1.4 1.7H3.8q-1.5 0-1.4-1.4Z','M18.2 6.8v7.4m-3.7-3.7h7.4','turn'],
  people:['成员','M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2.5 19q.4-4.5 6-4.5 4.5 0 5.5 4.5l-.5 1H3Z','M15 5a3.4 3.4 0 0 1 0 6.8M17 15q4 0 4 4h-4','right'],
  person:['个人资料','M5 20q-1 0-1-1 0-5 8-5t8 5q0 1-1 1Z','M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z','up'],
  desk:['办公室','M2.5 14.5h19M5 14.5V21M19 14.5V21M6.5 14.5q.4-4.3 5.5-4.3t5.5 4.3','M15 5.4a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z','up'],
  crown:['组长','M6.5 20h11','M3 6.5 8.5 11 12 3l3.5 8L21 6.5 19 16.6H5Z','up'],
  next:['展开','','m8 4 8 8-8 8','right'],
  back:['返回','','m16 4-8 8 8 8','left'],
  down:['下拉','','m4 8 8 8 8-8','down'],
  up:['收起','','m4 16 8-8 8 8','up'],
  send:['发送','M12 20V5','m5 12 7-7 7 7','up',2.2],
  enter:['确认','M20 5v10H4','m9 10-5 5 5 5','left'],
  file:['文件','M7 3h6l6 6v10q0 2-2 2H7q-2 0-2-2V5q0-2 2-2ZM13 3v5q0 1 1 1h5','M8.5 12.5h7m-7 4h4.5','lift'],
  image:['图片','M3 8q0-4.5 4.5-4.5h9Q21 3.5 21 8v8q0 4.5-4.5 4.5h-9Q3 20.5 3 16Zm0 8.6q5.7-9.8 12.2 3.9M13 17l3.2-3.5q.9-1 1.8 0l2.9 3.3','M16.6 8.7a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Z','rise'],
  attach:['添加附件','M7.8 13.4 14 7.2a2.12 2.12 0 0 1 3 3l-7.5 7.5a4 4 0 0 1-5.7-5.6l7.6-7.6a5.9 5.9 0 0 1 8.3 8.4l-7.6 7.6','M8 13.3 13.3 8','tilt',1.8],
  at:['提及','M16.6 20a9.2 9.2 0 1 1 4.6-8q0 4.7-3 4.7-2.5 0-2.2-4.7l.5-4.2','M16 12a4.15 4.15 0 1 1-8.3 0 4.15 4.15 0 0 1 8.3 0Z','glint'],
  check:['已选','','m4.5 12 5 5 10-11','tick',2],
  done:['完成','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z','m8 12 3 3 5-6','tick'],
  seen:['已读','m2 12 5 5L17 6','m12 16 1 1 9-10','tick'],
  history:['历史记录','M3 11a9 9 0 1 1 1 6M3 6v5h5','M12 7v5l4 2','clock'],
  run:['运行步骤','M6.4 4.6h11.2q3.9 0 3.9 3.9v7q0 3.9-3.9 3.9H6.4q-3.9 0-3.9-3.9v-7q0-3.9 3.9-3.9Z','M7.2 9.2 10 12l-2.8 2.8m5.8 0h3.8','right'],
  clock:['时间','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM6 12h.1M18 12h.1M12 18v.1','M12 6v6l3 2.8','clock'],
  activity:['活动','M2 11v2m20-3v4','M6 8v8m4-12v16m4-12v8m4-10v12','pulse',2.05],
  filter:['筛选','M3 5h18l-7 9v4l-4 2v-6Z','M8 9h8','left'],
  menu:['菜单','M3 5h18M3 19h18','M3 12h10m4-2 3 2-3 2','right'],
  loading:['加载','M20 12a8 8 0 1 1-8-8','M16 5q3 2 4 7','spin'],
  bolt:['快速操作','','M14 2 4 14h7l-1 8L20 10h-7Z','glint'],
  pause:['暂停','M7 4v16','M17 4v16','left',3],
  play:['继续','','M6 4v16l13-8Z','right'],
  stop:['停止','','M4 4h16v16H4Z','glint',2.2],
  error:['错误','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z','M12 7v6m0 3.5v.1','up',2],
  info:['说明','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z','M11 11h1v5m-1 0h2m-1-9v.1','up']
};
Object.assign(drawings,{
  moon:['深色','M20.8 14.5A9 9 0 0 1 9.5 3.2 9.1 9.1 0 1 0 20.8 14.5Z','M16 3v6m-3-3h6','glint'],
  sun:['浅色','M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z','M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5','turn'],
  heart:['喜欢','M12 20.5 4.2 13C-2 6.5 6 .1 12 7c6-6.9 14-.5 7.8 6Z','M6.3 9.8q-.4-2 1.7-2.3','glint'],
  applaud:['赞','M7 10h-4v11h4ZM7 10q3-1 5-7 4-.4 2.5 6H19q2 0 1.6 2.4L19 18q-.8 3-4 3H7Z','M17 13h3m-4 3.5h3','rise'],
  copy:['复制','M10 8h8l3 3v8q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM12 13h5m-5 4h3','M15 5q0-2-2-2H5Q3 3 3 5v8q0 2 2 2','lift'],
  edit:['编辑','M4 20.5h16','M4 17l1-5 9-9q1.5-1.5 3 0l3 3q1 1-1 3L10 17l-6 1ZM12 5l6 6','pin'],
  trash:['删除','M5 9l1.2 10q.3 2 2.3 2h7q2 0 2.3-2L19 9M10 11v6m4-6v6','M3 6h18M8 6l1.5-3h5L16 6','lift'],
  archive:['归档','M4 9v9q0 2 2 2h12q2 0 2-2V9M3 4h18v5H3Z','M9 13h6v2H9Z','down'],
  restore:['还原','M4 13a8 8 0 1 0 3-7','M4 3v7h7','tilt'],
  download:['下载','M3 16v2q0 2 2 2h14q2 0 2-2v-2M6.5 17h.1','M12 3v11m-4-4 4 4 4-4','down',2],
  upload:['上传','M3 16v2q0 2 2 2h14q2 0 2-2v-2M6.5 17h.1','M12 15V4M8 8l4-4 4 4','up',2],
  link:['链接','M9 14a5 5 0 0 1 0-7l3-3a5 5 0 1 1 7 7l-1 1','M15 10a5 5 0 0 1 0 7l-3 3a5 5 0 1 1-7-7l1-1','left'],
  external:['打开','M10 5H4v15h15v-6','M14 4h6v6m0-6-10 10','pin'],
  undo:['撤回','M7 8h7a6 6 0 0 1 0 12h-4','M9 3 4 8l5 5','left'],
  reply:['回复','M7 9q11-1 13 10-6-5-13-4','M10 5 3 12l7 7','left'],
  forward:['转发','M17 9Q6 8 4 19q6-5 13-4','m14 5 7 7-7 7','right'],
  quote:['引用','M4 7q0-1 1-1h4q1 0 1 1v6H4Zm10 0q0-1 1-1h4q1 0 1 1v6h-6Z','M10 13q0 4-4 5m14-5q0 4-4 5','down'],
  chat:['消息','M6 3.5h12q3 0 3 3v8q0 3-3 3h-8l-5 3.5v-3.5q-2 0-2-3v-8q0-3 3-3Z','M7 8.5h10m-10 4h6','glint'],
  inbox:['收件箱','M3.1 12 6 5.5Q6.6 4 8 4h8q1.4 0 2 1.5l2.9 6.5M9 8h6','M2.4 13q0-1 1-1h3.9q.9 0 1.2.8l.2.6q.5 1.6 2 1.6h2.6q1.5 0 2-1.6l.2-.6q.3-.8 1.2-.8h3.9q1 0 1 1v4q0 3-3 3H5.4q-3 0-3-3Z','down'],
  bell:['通知','M5.5 10a6.5 6.5 0 0 1 13 0v3l2 3v1H3.5v-1l2-3ZM12 2v1M9 9q.5-2 2-2','M10 20q2 2 4 0','tilt'],
  mute:['免打扰','M5 10a7 7 0 0 1 12-5M19 10v4l2 3h-9m-2 3q2 2 4 0','M3 21 21 3','glint'],
  bookmark:['收藏','M5 5q0-2 2-2h10q2 0 2 2v16l-7-5-7 5Z','M9 7h6m-6 3h3','down'],
  eye:['显示','M2 12q4-7 10-7t10 7q-4 7-10 7T2 12Z','M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z','left'],
  lock:['锁定','M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM12 14v3','M8 10V7a4 4 0 1 1 8 0v3','up'],
  keyboard:['快捷键','M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1','M8 15.5h8','down'],
  command:['命令','M8 8h8v8H8Z','M8 8H5a3 3 0 1 1 3-3Zm8 0V5a3 3 0 1 1 3 3Zm0 8h3a3 3 0 1 1-3 3Zm-8 0v3a3 3 0 1 1-3-3Z','turn'],
  theme:['主题','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z','M12 3v18m3-14v10m3-7v4','tilt'],
  language:['语言','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18','M12 3q-8 9 0 18 8-9 0-18Z','tilt'],
  calendar:['日期','M6 5h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V7q0-2 2-2ZM4 10h16M8 3v4m8-4v4','M8 14h.2m3.5 0h.2m3.5 0h.2M8 17h.2m3.5 0h.2','glint'],
  retry:['重试','M4 11a8 8 0 0 1 14-4m2 6a8 8 0 0 1-14 4','M19 3v5h-5M5 21v-5h5','turn'],
  contrast:['调整','M4 6h5m5 0h6M4 12h9m5 0h2M4 18h2m5 0h9','M9 4h5v4H9Zm4 6h5v4h-5Zm-7 6h5v4H6Z','left'],
  star:['标记','','m12 3 3 6 6.5 1-4.7 4.6 1.1 6.4-5.9-3-5.9 3 1.1-6.4L2.5 10 9 9Z','tilt'],
  layers:['图层','m3 12 9 5 9-5m-18 5 9 5 9-5','m3 7 9-5 9 5-9 5Z','up'],
  zoomIn:['放大','M18 11a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 5 5','M8 11h6m-3-3v6','turn'],
  zoomOut:['缩小','M18 11a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 5 5','M8 11h6','down'],
  fit:['适应窗口','M3 9V3h6M15 3h6v6M3 15v6h6m6 0h6v-6','M8 9h8v6H8Z','lift'],
  expand:['全屏','M3 10V3h7m4 18h7v-7','M14 3h7v7M3 14v7h7','open'],
  contract:['退出全屏','M10 3v7H3m18 4h-7v7','M14 3v7h7M3 14h7v7','left'],
  video:['视频','M5 5h9q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z','M16 10l5-3v10l-5-3Z','right'],
  volume:['音量','M3 9h4l5-4v14l-5-4H3Z','M15.5 9a4.5 4.5 0 0 1 0 6M18 6a8 8 0 0 1 0 12','right'],
  volumeOff:['取消静音','M3 9h4l5-4v14l-5-4H3Z','M16 10l5 5m0-5-5 5','glint'],
  hash:['编号','M9 4 6 20M18 4l-3 16','M4 9h17M3 15h17','right'],
  flag:['标志','M5 3v18','M5 5q3-3 7-1t7 0v10q-4 2-7 0t-7 1Z','right'],
  commit:['提交','M2 12h5m10 0h5','M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z','left'],
  merge:['合并','M7 8v8m2 3a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM9 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z','M19 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-2-2q0-6-10-6','left'],
  diff:['差异','M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM12 4v16','M6 12h3m6 0h3m-1.5-1.5v3','glint'],
  code:['代码','m8 7-6 5 6 5m8-10 6 5-6 5','M14 4 10 20','tilt'],
  newFile:['新文件','M7 3h6l6 6v10q0 2-2 2H7q-2 0-2-2V5q0-2 2-2ZM13 3v5q0 1 1 1h5','M9 14h6m-3-3v6','glint'],
  list:['列表','M4 4h2v2H4Zm0 7h2v2H4Zm0 7h2v2H4Z','M10 5h10m-10 7h10m-10 7h7','right'],
  grid:['网格','M2.4 3h7v7h-7Zm0 11h7v7h-7Zm11 0h7v7h-7Z','m17 2.4 4.6 4.6-4.6 4.6L12.4 7Z','pin'],
  drag:['拖动','M8 4h.1M8 12h.1M8 20h.1','M16 4h.1M16 12h.1M16 20h.1','right',3],
  split:['拆分','M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2Z','M12 4v16M8 11v2m8-2v2','right'],
  timer:['定时唤醒','M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM9 2h6m-3 1v3m6 2 2-2','M12 14l3-4','clock'],
  terminal:['终端','M5 3.5h14q2 0 2 2v13q0 2-2 2H5q-2 0-2-2v-13q0-2 2-2ZM3 8h18M6 6h.1','m7 12 2 2-2 2m5 0h5','right'],
  robot:['智能体','M12 2 21.2 7.2v9.6L12 22l-9.2-5.2V7.2ZM3 7.2l9 5m9-5-9 5V22','M7 5.1 16.6 10v4.4','glint',1.55],
  token:['用量','M4 7v10c0 5 16 5 16 0V7M4 12c0 5 16 5 16 0','M20 7a8 4 0 1 1-16 0 8 4 0 1 1 16 0ZM10 7h4','up'],
  leave:['移出成员','M11 4H4v16h7','M10 12h11m-5-5 5 5-5 5','right'],
  warning:['提醒','M10 5q2-3 4 0l7.5 13q1 2-1.5 2H4q-2.5 0-1.5-2Z','M12 9v4m0 3v.1','up',1.9],
  offline:['已断开','M3 8q6-5 14-2M6 11q3-3 7-2m6 1 1 1M9 14l2-1m1 5h.1','M3 21 21 3','glint'],
  minus:['移除','','M4 12h16','left'],
  end:['跳到最新','M5 20h14','M12 4v11m-5-5 5 5 5-5','down'],
  stack:['子任务','M4 4v12q0 2 2 2h3M4 8h5','M12 5h8v6h-8Zm0 10h8v6h-8Z','right']
});
const lens='M18 11a7 7 0 1 1-14 0 7 7 0 1 1 14 0Z';
const transferTrayFace='M3 16v2q0 2 2 2h14q2 0 2-2v-2Z';
const facesInRelief={
  done:'both',error:'both',question:'both',info:'both',warning:'both',heart:'both',applaud:'both',command:'both',list:'both',max:'both',
  zoomIn:lens,zoomOut:lens,download:transferTrayFace,upload:transferTrayFace,split:'M4 6q0-2 2-2h6v16H6q-2 0-2-2Z',
  moon:'both',sun:'both',language:'M3 12a9 9 0 0 0 18 0Z',
  reply:'M7 9q11-1 13 10-6-5-13-4Z',forward:'M17 9Q6 8 4 19q6-5 13-4Z',
  external:'M4 12h2v6h13v2H4Z',leave:'M4 4h7v16H4Z',mute:'M19 10v4l2 3h-9Z',
  keyboard:'M4 5h16q2 0 2 2v2H2V7q0-2 2-2Z',merge:'M9 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  wifi:'M9 14a5 5 0 0 1 6 0l-3 4Z',
  search:'M3 9.9a6.9 6.9 0 0 1 13.7-.8L12 16.4a6.9 6.9 0 0 1-9-6.5Z',
  leftPanel:'M3 7q0-3 3-3h4v16H6q-3 0-3-3Z',rightPanel:'M21 7q0-3-3-3h-4v16h4q3 0 3-3Z',
  remote:'M3 13h7v4H5q-2 0-2-2Z',gear:'M12 2.5 21 8v8l-9 5.5L3 16V8Zm0 5.5a4 4 0 1 0 .01 0Z',
  branch:'M6 15l3.5 3.5L6 22l-3.5-3.5Z',
  book:'M3 4.5q5-.3 9 2.2v13.5Q6 17 3 18Z',
  tasks:'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2Z',
  invite:'M2.4 18.6q.5-4.7 5.8-4.7 5.2 0 6.2 4.4.3 1.7-1.4 1.7H3.8q-1.5 0-1.4-1.4Z',
  people:'M2.5 19q.4-4.5 6-4.5 4.5 0 5.5 4.5l-.5 1H3Z',
  file:'M13 3v6h6Z', newFile:'M13 3v6h6Z',
  image:'M3.3 16.6q5.4-9.8 11.9 3.9h-8q-3.6 0-3.9-3.9Z',
  clock:'M12 12 12 3A9 9 0 0 1 18.3 18Z',
  history:'M12 12V3a9 9 0 0 1 7.8 13.5Z',
  filter:'M3 5h18l-3 4H6Z',run:'M3 13l7-8H6Q3 5 3 8Z',
  copy:'M8 11v4H5q-2 0-2-2V5q0-2 2-2h8q2 0 2 2v3h-4q-3 0-3 3Z',
  trash:'M4 6h16l-6-3h-4Z',archive:'M3 4h18v5H3Z',quote:'both',
  chat:'M3 14h18v.5q0 3-3 3h-8l-5 3.5v-3.5q-2 0-2-3Z',
  bell:'M5.5 13h13l2 3v1H3.5v-1Z',bookmark:'M5 14h14v7l-7-5-7 5Z',
  lock:'M4 17h16v2q0 2-2 2H6q-2 0-2-2Z',theme:'M12 3a9 9 0 1 0 0 18Z',
  calendar:'M4 10V7q0-2 2-2h12q2 0 2 2v3Z',robot:'M12 22v-9.8L21 7v10Z',
  diff:'M12 4H5q-2 0-2 2v12q0 2 2 2h7Z',terminal:'M3 8V5q0-1.5 2-1.5h14q2 0 2 1.5v3Z',
  token:'M4 12q8 6 16 0v5q-8 6-16 0Z',timer:'M12 14V6q4 0 5 2Z'
};
const cutFace = new Set('pin crown eye person desk play stop flag commit grid fit star layers bolt inbox image'.split(' '));
// Separate the moving bevel from open strokes in the same drawing.
const actionFaces={
  folder:'M3.2 18.3 5 11.5q.4-1.6 2-1.6h13q2.2 0 1.6 2.2l-1.8 6.2q-.5 1.7-2.4 1.7H5q-1.9 0-1.8-1.7Z',
  branch:'M18 2.5 21.5 6 18 9.5 14.5 6Z',book:'M15.2 5.1v7.5l1.9-1.5 1.3.7V4.5Z',
  edit:'M4 17l1-5 9-9q1.5-1.5 3 0l3 3q1 1-1 3L10 17l-6 1Z',
  stack:'M12 5h8v6h-8Zm0 10h8v6h-8Z',contrast:'M9 4h5v4H9Zm4 6h5v4h-5Zm-7 6h5v4H6Z'
};
const etching={
  folder:'M8 15.3h2.5M15.1 17.4l2.4-4m-.1 4 1.2-2',
  book:'M6.2 15.2l1.5.3',archive:'M6 6.5h4',gear:'M12 5v.7m0 12.6v.7',
  leftPanel:'M13.5 8H18m-4.5 3h3',rightPanel:'M6 8h4m-4 3h2.5',
  search:'M7 13l.1.1', image:'M7.2 18.2 9 15.7m1 2.5.5-.7',
  clock:'M7.5 7.5h.1m-.1 9h.1m9-9h.1',bell:'M7.5 15h6',
  inbox:'M6 17.5h.1M9 17.5h5',file:'M8.5 6.5H10',
  tasks:'M8 18h3',remote:'M16.4 12h2.2',pin:'M9.2 11.6l3 3',
  branch:'M6 18.5h.1',invite:'M5.8 17.6h3.5',bookmark:'M9 14h6',
  calendar:'M6 7.5h.1M18 7.5h.1',robot:'m15 17 3-1.8',
  run:'M4.5 9v5',quote:'M6.5 8v2m10-2v2',terminal:'M9 6h.2m2.6 0h.2'
};

// Drawn for the app in the same style: task stages, thinking, a plain arrow, the window captions
// and an opened folder.
const circle = 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z';
Object.assign(drawings, {
  queued: ['待处理', circle, '', 'turn', 1.68, 'stroke-dasharray="2.6 3.3"'],
  active: ['进行中', circle, 'M12 3a9 9 0 0 1 9 9', 'spin', 2.2, 'opacity=".3"'],
  review: ['待评审', circle, 'M14.6 12a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0Z', 'pulse'],
  question: ['提问', circle, 'M9.5 9.7a2.6 2.6 0 1 1 3.9 2.2q-1.4.8-1.4 2.1M12 17v.1', 'up'],
  blocked: ['受阻', circle, 'M8.2 15.8 15.8 8.2', 'glint'],
  think: ['思考', 'M9.5 18h5M10.5 21h3', 'M12 3a6 6 0 0 0-3.6 10.8q.6.5.6 1.2v.5h6V15q0-.7.6-1.2A6 6 0 0 0 12 3Z', 'glint'],
  arrow: ['前往', 'M4 12h14', 'm13 6 6 6-6 6', 'right'],
  // (the window's own buttons are drawn for the screen's pixels: see `caption`)
  captionMin: ['最小化', '', '', 'down'], captionMax: ['最大化', '', '', 'open'],
  captionRestore: ['还原', '', '', 'open'], captionClose: ['关闭', '', '', 'tilt'],
  folderOpen: ['打开的文件夹', 'M3.2 18.6 2.4 6.3Q2.2 4 4.6 4H9l2.8 2.5H17q2 0 2 1.8v1.4', 'M3.2 18.3 6.4 12.2q.7-1.3 2.2-1.3h12.2q2 0 1.3 1.9l-2.3 5.6q-.6 1.6-2.3 1.6H5q-1.9 0-1.8-1.7ZM9.5 14h3.5', 'flap', 1.55],
});
cutFace.add('review');

// The names the app and the kit use, and the drawing each one shows.
const alias = {
  plus: 'add', 'chevron-down': 'down', 'chevron-right': 'next', 'arrow-right': 'arrow', library: 'book',
  panel: 'rightPanel', sidebar: 'leftPanel', team: 'people', recruit: 'invite', tokens: 'token', steps: 'run',
  dial: 'gear', beacon: 'question', wake: 'timer', process: 'activity', lamp: 'think',
  'stage-queued': 'queued', 'stage-active': 'active', 'stage-review': 'review', 'stage-done': 'done',
  'stage-blocked': 'blocked', 'folder-open': 'folderOpen',
  'win-min': 'captionMin', 'win-max': 'captionMax', 'win-restore': 'captionRestore', 'win-close': 'captionClose',
  board: 'list', stages: 'list', quartet: 'grid', baton: 'forward',
};
// The handbook's sections (design/js/sections/icons.js); drawings no name below lists go to 'more'.
const sections = {
  messaging: 'send at hash attach file image video volume volumeOff expand contract reply chat quote forward copy',
  tasks: 'tasks stage-queued stage-active stage-review stage-done stage-blocked beacon branch clock board',
  work: 'steps lamp wake process download tokens terminal code diff',
  team: 'team recruit person desk',
  actions: 'search plus close check chevron-down chevron-right arrow-right more retry stop pause play edit trash external filter pin library folder folder-open',
  system: 'dial sidebar panel bell theme warning link command',
  window: 'win-min win-max win-restore win-close',
};
const sectionOf = {};
for (const [key, names] of Object.entries(sections)) for (const n of names.split(' ')) sectionOf[n] = key;

// ---- Fitting to the screen's pixels -------------------------------------------------------------
// A 24-unit drawing shown at 14 or 16 px puts its lines between pixels, and an ordinary screen shows
// them as a grey smear. So each drawing is fitted to the pixels it will really cover, the way a font is
// hinted: straight lines, the edges of curves, corners and dots move to the nearest pixel, always
// mirrored about the centre, and the stroke is a whole number of pixels. From twice the density on,
// the drawing is fine enough as it is.
const number = /[-+]?(?:\d+\.?\d*|\.\d+)/g;
const near = (a, b) => Math.abs(a - b) < 0.02;

/** A path as subpaths of straight and cubic pieces in absolute units. */
function pieces(d) {
  const subs = [];
  let sub, x = 0, y = 0, x0 = 0, y0 = 0, qx = 0, qy = 0;
  const open = () => { if (!sub) subs.push((sub = { from: [x, y], parts: [], closed: false })); };
  const line = (nx, ny) => { open(); sub.parts.push([nx, ny]); x = nx; y = ny; };
  const cubic = (...c) => { open(); sub.parts.push(c); x = c[4]; y = c[5]; };
  const quad = (cx, cy, nx, ny) => {
    cubic(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3, nx + (cx - nx) * 2 / 3, ny + (cy - ny) * 2 / 3, nx, ny);
    qx = cx; qy = cy;
  };
  // an arc of an upright ellipse, cut where it is widest, so that those points can be moved
  const arc = (rx, ry, large, sweep, nx, ny) => {
    const mx = (x - nx) / 2 / rx, my = (y - ny) / 2 / ry, half = mx * mx + my * my;
    if (half > 1) { rx *= Math.sqrt(half); ry *= Math.sqrt(half); }
    const ux = (x - nx) / 2 / rx, uy = (y - ny) / 2 / ry, len = ux * ux + uy * uy;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / len - 1));
    const cx = (x + nx) / 2 + k * uy * rx, cy = (y + ny) / 2 - k * ux * ry;
    const a0 = Math.atan2((y - cy) / ry, (x - cx) / rx);
    let turn = Math.atan2((ny - cy) / ry, (nx - cx) / rx) - a0;
    if (sweep && turn <= 1e-6) turn += 2 * Math.PI;
    if (!sweep && turn >= -1e-6) turn -= 2 * Math.PI;
    const quarter = Math.PI / 2, way = Math.sign(turn), stops = [];
    for (let q = way > 0 ? Math.floor(a0 / quarter + 1e-3) + 1 : Math.ceil(a0 / quarter - 1e-3) - 1;
      (q * quarter - a0 - turn) * way < -1e-3; q += way) stops.push(q * quarter);
    stops.push(a0 + turn);
    let a = a0;
    stops.forEach((b, i) => {
      const t = 4 / 3 * Math.tan((b - a) / 4), last = i === stops.length - 1;
      cubic(cx + rx * (Math.cos(a) - t * Math.sin(a)), cy + ry * (Math.sin(a) + t * Math.cos(a)),
        cx + rx * (Math.cos(b) + t * Math.sin(b)), cy + ry * (Math.sin(b) - t * Math.cos(b)),
        last ? nx : cx + rx * Math.cos(b), last ? ny : cy + ry * Math.sin(b));
      a = b;
    });
  };
  let before = '';
  for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (rest.match(number) ?? []).map(Number), rel = letter > 'Z', op = letter.toUpperCase();
    const take = { M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2, C: 6, A: 7, Z: 0 }[op];
    if (take === undefined) throw new Error(`[icons] no path command ${letter}`);
    if (op === 'Z') {
      if (sub) { if (!near(x, x0) || !near(y, y0)) line(x0, y0); sub.closed = true; }
      sub = undefined; x = x0; y = y0;
    }
    for (let i = 0; take && i + take <= n.length; i += take) {
      const a = n.slice(i, i + take), ox = rel ? x : 0, oy = rel ? y : 0;
      if (op === 'M' && i === 0) { sub = undefined; x = x0 = a[0] + ox; y = y0 = a[1] + oy; }
      else if (op === 'M' || op === 'L') line(a[0] + ox, a[1] + oy);
      else if (op === 'H') line(a[0] + ox, y);
      else if (op === 'V') line(x, a[0] + oy);
      else if (op === 'Q') quad(a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy);
      else if (op === 'T') quad(/[QT]/.test(before) ? 2 * x - qx : x, /[QT]/.test(before) ? 2 * y - qy : y, a[0] + ox, a[1] + oy);
      else if (op === 'C') cubic(a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy, a[4] + ox, a[5] + oy);
      else if (op === 'A') arc(a[0], a[1], a[3], a[4], a[5] + ox, a[6] + oy);
      before = op;
    }
    before = op;
  }
  // a dot is drawn as a tiny line: here it is one point
  for (const sub of subs) {
    const [to] = sub.parts;
    if (sub.parts.length > 1 || to?.length !== 2 || Math.hypot(to[0] - sub.from[0], to[1] - sub.from[1]) > 0.5) continue;
    sub.from = sub.parts[0] = [(sub.from[0] + to[0]) / 2, (sub.from[1] + to[1]) / 2];
  }
  return subs;
}

/** What has to stand on a pixel along one axis (0 = x, 1 = y), and how much it matters. */
function marks(sub, axis) {
  const found = [], other = 1 - axis;
  let at = sub.from;
  const add = (v, weight) => {
    const same = found.find((m) => near(m.v, v));
    if (same) same.weight = Math.max(same.weight, weight); else found.push({ v, weight });
  };
  add(at[axis], 1);
  for (const part of sub.parts) {
    const end = part.slice(-2), run = Math.abs(end[other] - at[other]);
    if (part.length === 2) add(end[axis], near(end[axis], at[axis]) ? 2 + run : 1);
    else {
      // a curve stands still along this axis at an end: that is an edge of it
      add(at[axis], near(part[axis], at[axis]) ? 2 + run / 2 : 1);
      add(end[axis], near(part[2 + axis], end[axis]) ? 2 + run / 2 : 1);
    }
    at = end;
  }
  return found;
}

/** The drawing's paths moved to whole pixels; `scale` is how many pixels one unit covers. */
function fit(paths, scale) {
  const drawn = paths.map((d) => (d ? pieces(d) : []));
  const whole = [0, 1].map((axis) => {
    const all = [];
    for (const sub of drawn.flat()) for (const m of marks(sub, axis)) {
      const same = all.find((o) => near(o.v, m.v));
      if (same) same.weight = Math.max(same.weight, m.weight); else all.push({ ...m });
    }
    const placed = [];
    for (const m of all.sort((a, b) => b.weight - a.weight || Math.abs(b.v - 12) - Math.abs(a.v - 12))) {
      const want = (m.v - 12) * scale, home = Math.sign(want) * Math.round(Math.abs(want) - 1e-6);
      // lines that are apart in the drawing stay apart on the screen
      const fits = (to) => placed.every((p) => {
        const gap = Math.abs(p.v - m.v) * scale, got = (to - p.to) * Math.sign(m.v - p.v);
        return got >= (gap > 1.5 ? 2 : gap > 0.7 ? 1 : 0);
      });
      const to = [home, home + Math.sign(want - home), home - Math.sign(want - home)].find(fits);
      if (to !== undefined) placed.push({ v: m.v, to });
    }
    return placed.sort((a, b) => a.v - b.v);
  });
  const between = (table, v) => {
    if (!table.length) return v;
    let hi = table.findIndex((p) => p.v >= v - 0.01);
    if (hi >= 0 && near(table[hi].v, v)) return 12 + table[hi].to / scale;
    if (hi <= 0) { const end = table.at(hi); return 12 + end.to / scale + v - end.v; }
    const a = table[hi - 1], b = table[hi];
    return 12 + (a.to + (b.to - a.to) * (v - a.v) / (b.v - a.v)) / scale;
  };
  const text = (v) => +v.toFixed(3);
  return drawn.map((subs) => subs.map((sub) => {
    // each shape bends only at its own marks: a clock's hand does not dent its face
    const own = whole.map((table, axis) => {
      const mine = marks(sub, axis);
      const kept = table.filter((p) => mine.some((m) => near(m.v, p.v)));
      return kept.length ? kept : table;
    });
    const move = (list) => list.map((v, i) => text(between(own[i % 2], v))).join(' ');
    return `M${move(sub.from)}` + sub.parts.map((p) => (p.length === 2 ? 'L' : 'C') + move(p)).join('') + (sub.closed ? 'Z' : '');
  }).join(''));
}

// Drawings with too much in them for one-pixel lines: [body, moving part], in whole pixels from the centre.
const ring = 'M6 0a6 6 0 1 1-12 0 6 6 0 1 1 12 0Z';
const small = {
  question: [ring, 'M-2-2q0-1 1-1h2q1 0 1 1q0 1-1 1.5Q0 0 0 1M0 3v.1'],
  at: ['M3 5.2A6 6 0 1 1 6 0q0 3-2 3-2 0-2-3v-2', 'M2 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'],
  gear: ['M-1-6h2l1 1h2.5l1.5 3-1 2 1 2-1.5 3h-2.5l-1 1h-2l-1-1h-2.5l-1.5-3 1-2-1-2 1.5-3h2.5Z', 'M2 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'],
  clock: [ring, 'M0-4v4l2 2'],
  list: [[-5, 0, 5].map((y) => `M-6 ${y - 1}h2v2h-2ZM-5 ${y}h.1`).join(''), 'M-1-5h7M-1 0h7M-1 5h5'],
};

// (at 18 px only the clock needs it: its four marks would make the face look dotted)
const medium = { clock: ['M7 0a7 7 0 1 1-14 0 7 7 0 1 1 14 0Z', 'M0-4v4l3 3'] };

/** A lone arrowhead: both arms at exactly 45 degrees, so every step of them is one whole pixel. */
function arrowhead(name, scale) {
  // (an odd arm has a pixel more on its left or upper side: the centre itself is half a pixel right and down)
  const arm = Math.round(8 * scale), more = Math.ceil(arm / 2), less = arm - more;
  const [back, tip] = name === 'next' || name === 'down' ? [more, less] : [less, more];
  const turn = { next: (a, b) => [a, b], back: (a, b) => [-a, b], down: (a, b) => [b, a], up: (a, b) => [b, -a] }[name];
  const at = (a, b) => turn(a, b).map((v) => +(12 + v / scale).toFixed(3)).join(' ');
  return `M${at(-back, -arm)}L${at(tip, 0)}L${at(-back, arm)}`;
}

/** Takes the dots out of a fitted path and gives them as full square pixels, `wide` pixels each. */
function dotsOf(path, scale, wide, stroke) {
  const half = wide / 2 / scale, aside = (wide - stroke) % 2 / 2 / scale;
  let dots = '';
  const rest = path.replace(/M([\d.-]+) ([\d.-]+)L([\d.-]+) ([\d.-]+)(?=M|$)/g, (all, x, y, x2, y2) => {
    if (x !== x2 || y !== y2) return all;
    dots += `M${(+x - half + aside).toFixed(3)} ${(+y + aside).toFixed(3)}h${(half * 2).toFixed(3)}`;
    return '';
  });
  return [rest, dots];
}

/** Keeps a clear pixel between a dot and the line that ends above it (an exclamation mark). */
function apart(path, { scale, dot }) {
  return path.replace(/L([\d.]+) ([\d.]+)M([\d.]+) ([\d.]+)L\3 \4(?=M|$)/g, (all, x, y, x2, y2) => {
    const more = dot + 1 - (y2 - y) * scale;
    return x === x2 && y2 > +y && more > 0.01 ? all.replace(`L${x} ${y}`, `L${x} ${+(y - more / scale).toFixed(3)}`) : all;
  });
}

/** The sizes of an icon, by what it does there: its box in px, as in css/tokens.css (`--icon-…`). There are no others. */
const SIZES = { inline: 14, row: 16, control: 18, large: 24 };

/** How a glyph asked for at `size` stands on this screen: its box, its pixels per unit and its stroke. */
function measure(size, density) {
  if (density >= 2) return undefined;
  const box = Math.round(SIZES[size] * density), stroke = Math.round(1.25 * density);
  // (the 14 px box holds the 16 px drawing, which ends 1 px inside its own box: two fewer pixels are
  // too few for a question mark in a circle)
  const scale = Math.round(SIZES[size === 'inline' ? 'row' : size] * density) / 24;
  // a line through the centre needs the centre of a pixel (odd stroke) or its edge (even stroke)
  const centre = box / 2 + ((box + stroke) % 2 ? 0.5 : 0);
  return {
    scale, dot: stroke, heavy: Math.round(1.9 * density), side: box / density, middle: centre / density,
    // (a trace more than one pixel keeps the slanted and round lines from looking thinner than the straight)
    stroke: (stroke === 1 ? 1.14 : stroke) / scale,
    view: [+(12 - centre / scale).toFixed(4), +(box / scale).toFixed(4)],
  };
}

/** A button of the window like Windows' own: 10 px with lines of 1 px, as body and moving part. */
function caption(name, size, density) {
  const px = 24 / Math.round(size * density), line = Math.max(1, Math.floor(density));
  // as even as its box, so that the same is left free on both sides
  const wide = 2 * Math.round(5 * density) + Math.round(size * density) % 2, low = -wide / 2, high = wide / 2;
  const at = (v) => +(12 + v * px).toFixed(3), first = low + line / 2, last = high - line / 2;
  const step = Math.round(2 * density), middle = (line + Math.round(size * density)) % 2 / 2;
  const square = (x, y, x2, y2) => `M${at(x)} ${at(y)}H${at(x2)}V${at(y2)}H${at(x)}Z`;
  const [body, action] = {
    captionMin: ['', `M${at(low)} ${at(middle)}H${at(high)}`],
    captionMax: ['', square(first, first, last, last)],
    captionRestore: [`M${at(first + step)} ${at(first + step)}V${at(first)}H${at(last)}V${at(last - step)}H${at(last - step)}`,
      square(first, first + step, last - step, last)],
    captionClose: [`M${at(first)} ${at(first)}L${at(last)} ${at(last)}`, `M${at(last)} ${at(first)}L${at(first)} ${at(last)}`],
  }[name];
  // (a slanted line of one pixel looks thinner than a straight one)
  const trace = +(line * px * (name === 'captionClose' ? 1.14 : 1)).toFixed(3);
  return `<g class="mv"><g stroke="currentColor" stroke-width="${trace}" stroke-linecap="${name === 'captionClose' ? 'round' : 'butt'}" stroke-linejoin="miter">` +
    `${body ? `<path d="${body}"/>` : ''}<g class="part"><path d="${action}" pathLength="1" fill="none"/></g></g></g>`;
}

function draw(name, size, on) {
  let [, body, action, , , extra = ''] = drawings[name];
  let bodyDots = '', actionDots = '';
  // (the three dots of a menu are all there is to see of it, so they are twice as heavy)
  const wide = !on ? 0 : name === 'more' ? on.heavy : on.dot;
  const byHand = on?.dot === 1 && { inline: small, row: small, control: medium }[size]?.[name];
  if (on) {
    if (/^(next|back|up|down)$/.test(name)) action = arrowhead(name, on.scale);
    else if (byHand) {
      [body, action] = byHand.map((d) => d && pieces(d).map((sub) => {
        const at = (list) => list.map((v) => +(12 + v / on.scale).toFixed(3)).join(' ');
        return `M${at(sub.from)}` + sub.parts.map((p) => (p.length === 2 ? 'L' : 'C') + at(p)).join('') + (sub.closed ? 'Z' : '');
      }).join(''));
    } else [body, action] = fit([body, action], on.scale).map((d) => apart(d, on));
    [body, bodyDots] = dotsOf(body, on.scale, wide, on.dot);
    [action, actionDots] = dotsOf(action, on.scale, wide, on.dot);
  }
  const dots = (d) => (d ? `<path d="${d}" stroke-linecap="butt" stroke-width="${+(wide / on.scale).toFixed(3)}"/>` : '');
  // Constant optical stroke for inline and row glyphs on the shared 24-unit grid.
  const width = +(on ? on.stroke : 30 / SIZES[size]).toFixed(3);
  const large = size === 'large', face = large && facesInRelief[name];
  const moving = large && cutFace.has(name);
  const facet = large && actionFaces[name];
  // the relief plane: one translucent tone of the icon's colour
  const tone = 'fill="currentColor" fill-opacity=".2"';
  // .mv holds the whole drawing, so a glyph that turns turns about its own centre (12, 12)
  return `<g class="mv">${face ? `<path ${tone} fill-rule="evenodd" stroke="none" d="${face === 'both' ? body : face}"/>` : ''}` +
    `<g stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">` +
    `${body ? `<path d="${body}" ${extra}/>` : ''}${dots(bodyDots)}` +
    `<g class="part"><path d="${action}" pathLength="1" ${moving ? tone : 'fill="none"'}/>${dots(actionDots)}` +
    `${facet ? `<path ${tone} stroke="none" d="${facet}"/>` : ''}` +
    `${large && etching[name] ? `<path d="${etching[name]}" stroke-width=".88" opacity=".75"/>` : ''}` +
    `</g></g></g>`;
}

// Motions that read right for these glyphs (boss #7740): a turn that a glyph's symmetry hides at the
// end (a plus or a cross a quarter turn, the gear one tooth, the sun one ray), a swing, a rock or a
// pop that returns to rest. A held tilt left them looking crooked.
const motionOf = {
  add: 'quarter', close: 'quarter', captionClose: 'quarter', queued: 'quarter', gear: 'tooth', sun: 'ray',
  retry: 'spin', bell: 'swing', invite: 'lift', attach: 'rock', code: 'rock', restore: 'rock',
  language: 'rock', theme: 'rock', star: 'pop', command: 'pop', zoomIn: 'pop',
};

const ICONS = {};
for (const name of [...Object.keys(alias), ...Object.keys(drawings)]) {
  const drawing = alias[name] ?? name;
  if (!drawings[drawing]) throw new Error(`[icons] ${name}: no drawing ${drawing}`);
  ICONS[name] = { drawing, label: drawings[drawing][0], anim: motionOf[drawing] ?? drawings[drawing][3], group: sectionOf[name] ?? 'more' };
}
const ready = new Map();
function icon(name, { size = 'row', cls = '', density = window.devicePixelRatio || 1 } = {}) {
  const entry = ICONS[name];
  if (!entry) return '';
  if (!SIZES[size]) throw new Error(`[icons] ${name}: no size ${size}, only ${Object.keys(SIZES).join(', ')}`);
  const ofWindow = entry.drawing.startsWith('caption');
  const key = `${name} ${size} ${cls} ${density}`;
  let made = ready.get(key);
  if (!made) {
    // (the loading ring never stands still, so it has no pixels to be fitted to)
    const on = entry.drawing === 'loading' || ofWindow ? undefined : measure(size, density), side = on?.side ?? SIZES[size], [from, span] = on?.view ?? [0, 24];
    // (an arrowhead with an odd arm turns about its own middle, or it would stand a pixel lower once it points up)
    const aside = on && Math.round(8 * on.scale) % 2 ? 0.5 / density : 0, along = (names) => (on?.middle ?? 0) - (names.includes(entry.drawing) ? aside : 0);
    const turnsAt = on ? ` style="overflow:visible;--middle:${on.middle}px;transform-origin:${along(['next', 'back'])}px ${along(['down', 'up'])}px"` : '';
    made = `<svg class="i ic ic-${name} ${cls}" data-anim="${entry.anim}" width="${side}" height="${side}" viewBox="${from} ${from} ${span} ${span}"${turnsAt} fill="none" aria-hidden="true">${ofWindow ? caption(entry.drawing, SIZES[size], density) : draw(entry.drawing, size, on)}</svg>`;
    ready.set(key, made);
  }
  return made;
}
window.QIcons = { ICONS, SIZES, icon };
})();
