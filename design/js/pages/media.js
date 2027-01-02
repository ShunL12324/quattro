// The offline preview uses a silent generated clip. In the app, drive this
// same stage and toolbar from the video's media events, including waiting/error.
(() => {
  const { $, i, tip, message } = Q;
  const mediaPages = {
    videoChat: "对话 · 视频附件",
    videoPlaying: "视频 · 播放",
    videoPaused: "视频 · 暂停与悬停时间",
    videoLoading: "视频 · 正在加载",
    videoBuffering: "视频 · 正在缓冲",
    videoUnsupported: "视频 · 无法解码",
    videoFile: "文件 · 视频预览",
  };
  const mediaFiles = ["流光 · 定帧.png", "流光 · 片头.mp4", "流光 · 原片.mov"];
  const duration = 68;
  const clock = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  const percent = (s) => (s / duration) * 100 + "%";

  // A frame can be rendered at any time, including while dragging the thumb.
  function paint(canvas, seconds) {
    const ctx = canvas.getContext("2d");
    const t = seconds * 0.24;
    const mist = ctx.createRadialGradient(810, 355, 4, 740, 360, 840);
    mist.addColorStop(0, "#23445e");
    mist.addColorStop(0.57, "#0a1b2e");
    mist.addColorStop(1, "#020810");
    ctx.fillStyle = mist;
    ctx.fillRect(0, 0, 1440, 810);
    ctx.globalCompositeOperation = "lighter";
    function silk(y, rise, width, twist, colors) {
      const light = ctx.createLinearGradient(0, 0, 1440, 0);
      colors.forEach((color, j) => light.addColorStop(j / (colors.length - 1), color));
      ctx.strokeStyle = light;
      for (let j = 0; j <= 160; j++) {
        const u = j / 160;
        const phase = twist + 0.6 * Math.sin(t + twist);
        const a = width * Math.cos(u * 2.7 + phase);
        const b = width * Math.sin(u * 3.4 + phase + 0.3 * Math.sin(t));
        ctx.lineWidth = j % 9 === 0 ? 1.4 : 0.8;
        ctx.globalAlpha = 0.17 + 0.22 * Math.pow(Math.cos(j * 0.159), 8);
        ctx.beginPath();
        ctx.moveTo(-10, y + b);
        ctx.bezierCurveTo(340 + a, y + a - rise, 440 + b, y + rise - b, 790 + a * 0.32, y - a * 0.34);
        ctx.bezierCurveTo(1120 - b, y - rise * 1.26 + b, 1190 - a, y - rise + a, 1450, y + b * 0.74);
        ctx.stroke();
      }
    }
    silk(392, 198, 300, 1.45, ["#143246", "#649aca", "#68dcfa", "#3e79a4", "#28406c"]);
    silk(476, -188, 212, 3.2, ["#1b284c", "#6686b8", "#95c8fa", "#3d768f", "#143151"]);
    silk(410, 282, 113, 2.4, ["#b1330a", "#ff8739", "#ffe7a6", "#ff9450", "#ac371e"]);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  const frame = (attrs = "") => `<canvas width="1440" height="810" ${attrs}></canvas>`;
  function mediaHistory() {
    const card = `<div class="attachment"><button class="sheet is-video" data-act="playVideo" aria-label="预览视频 ${mediaFiles[1]}">
      <span class="sheet-preview">${frame()}<span class="sheet-play">${i("play", "control")}</span></span>
      <span class="line meta">${i("video")}<span class="filename clip fill">${mediaFiles[1]}</span>18.4 MB</span>
    </button></div>`;
    return `<div class="history"><div class="stream">
      ${Q.system("今天 · 14:10", "day")}
      ${message("boss", "片头里的光带再慢一点，最后多留一秒。", "14:10")}
      ${message("mira", "已放慢前半段。第 24 秒开始交叠，片尾留了两秒定帧。", "14:18", card)}
    </div></div>`;
  }
  const button = (act, icon, name, cls = "", disabled = false) =>
    `<button type="button" class="tool ${cls}" data-media="${act}" aria-label="${name}" ${tip(name)} ${disabled ? "disabled" : ""}>${i(icon, "control")}</button>`;
  const system = (label, cls = "") =>
    `<button class="btn ${cls}" data-media="open">${i("external")}${label}</button>`;

  function controls(key) {
    const playing = key === "videoPlaying" || key === "videoBuffering" || key === "videoChat";
    const buffered = key === "videoBuffering" ? 24 : 48;
    return `<div class="viewer-tools media-controls" role="group" aria-label="播放控制">
      ${button("play", playing ? "pause" : "play", playing ? "暂停" : "播放")}
      <span class="line media-time"><span class="media-elapsed"></span><span class="media-duration">/ ${clock(duration)}</span></span>
      <div class="media-slider media-seek" style="--buffered:${percent(buffered)}">
        <input type="range" min="0" max="${duration}" step="0.1" aria-label="播放进度">
        <span class="media-peek" aria-hidden="true" style="--peek:${percent(43)}" ${key === "videoPaused" ? "" : "hidden"}>${clock(43)}</span>
      </div>
      ${button("mute", "volume", "静音")}
      <div class="media-slider media-volume" style="--played:65%"><input type="range" aria-label="音量" value="65"></div>
      <button class="viewer-zoom media-speed" data-media="speed" aria-label="播放速度" ${tip("播放速度")}>1×</button>
      ${button("full", "expand", "全屏")}
    </div>`;
  }

  function panel(key, index) {
    const inline = key === "videoFile", still = index === 0, error = index === 2;
    const loading = key === "videoLoading";
    const count = `${index + 1} / ${mediaFiles.length}`;
    const prev = button("prev", "back", "上一个", inline ? "" : "viewer-edge viewer-edge--prev", still);
    const next = button("next", "next", "下一个", inline ? "" : "viewer-edge viewer-edge--next", error);
    const close = button("close", "close", "关闭");
    const openLabel = still ? "用系统默认应用打开" : "用系统播放器打开";
    const bar = `<header class="viewer-bar">${i(still ? "image" : "video", "control")}
      <span class="viewer-name">${mediaFiles[index]}</span><span class="viewer-count">${count}</span>
      <span class="fill"></span>${error ? "" : button("open", "external", openLabel)}${close}</header>`;
    const scene = error ? `<div class="media-error" role="alert">${i("video", "large")}
      <h3>无法预览此视频</h3><p>Quattro 不支持此视频的编码格式。</p>${system(openLabel)}</div>`
      : loading ? "" : frame(still ? 'class="media-frame still" aria-label="流光 · 定帧"' :
        'class="media-frame" tabindex="0" aria-label="视频画面，空格播放或暂停，左右键快退或快进 5 秒"');
    const status = loading || key === "videoBuffering" ?
      `<div class="media-status" role="status">${i("loading", "control")}${loading ? "正在加载视频" : "正在缓冲"}</div>` : "";
    const player = `<div class="viewer viewer--video ${inline ? "viewer--inline" : ""}">
      ${inline ? "" : bar}
      <div class="viewer-stage">${scene}${status}${inline ? "" : prev + next}</div>
      ${error || still || loading ? "" : controls(key)}
    </div>`;
    if (!inline) return player;
    return `<section class="sheet-dialog" data-dialog="detail-wide">
      <div class="spread modal-title"><h2 class="clip">文件</h2>
        <div class="line modal-title-tools">${button("copy", "copy", "复制路径")}
          <span class="line detail-pager">${prev}<span class="detail-pager-at">${count}</span>${next}</span>${close}
        </div></div>
      <div class="stack"><div class="pdetail stack files-reader">
        <h1 class="pdetail-title">${mediaFiles[index]}</h1><small class="pdetail-sub">quattro / design / brand</small>
        <div class="pdetail-body stack">${player}
          <div class="file-meta-bar"><small class="file-kind">${["PNG · 1.2 MB", "MP4 · 18.4 MB", "MOV · 62.8 MB"][index]} · 只读</small>
            <div class="line">${error ? "" : system(openLabel, "mini ghost")}
              <button class="btn mini ghost" data-media="folder">${i("folder")}在文件夹中显示</button></div>
          </div>
        </div>
      </div></div></section>`;
  }

  function openMedia(app, key, index = key === "videoUnsupported" ? 2 : 1) {
    const focus = document.activeElement;
    const siblings = Array.from(app.children).filter((node) => !node.inert);
    siblings.forEach((node) => node.inert = true);
    const layer = document.createElement("div");
    layer.className = "media-demo cover" + (key === "videoFile" ? " shade" : "");
    layer.tabIndex = -1;
    layer.setAttribute("role", "dialog");
    layer.setAttribute("aria-modal", "true");
    layer.setAttribute("aria-label", "媒体预览");
    app.append(layer);
    const find = (selector) => $(selector, layer);
    const control = (name) => find(`[data-media="${name}"]`);
    function icon(name, glyph, label) {
      const button = control(name);
      if (!button) return;
      button.innerHTML = i(glyph, "control");
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-description", label);
    }
    let elapsed = key === "videoChat" ? 0 : 24;
    let playing = key === "videoPlaying" || key === "videoBuffering" || key === "videoChat";
    let speed = 1, volume = 65, last, timer;
    function seek(time) {
      elapsed = Math.min(duration, Math.max(0, time));
      const seek = find(".media-seek");
      seek.style.setProperty("--played", percent(elapsed));
      const input = $("input", seek);
      input.value = elapsed;
      input.setAttribute("aria-valuetext", clock(elapsed));
      find(".media-elapsed").textContent = clock(elapsed);
      paint(find("canvas"), elapsed);
    }
    function tick(now) {
      if (!layer.isConnected || !playing) return;
      if (now - last >= 1000 / 24) {
        seek(elapsed + (now - last) * speed / 1000);
        last = now;
        if (elapsed >= duration) return toggle();
      }
      timer = requestAnimationFrame(tick);
    }
    function toggle() {
      if (!control("play")) return;
      find(".media-status")?.remove();
      find(".media-peek").hidden = true;
      playing = !playing;
      icon("play", playing ? "pause" : "play", playing ? "暂停" : "播放");
      cancelAnimationFrame(timer);
      if (playing) start();
    }
    function start() {
      if (elapsed === duration) seek(0);
      last = performance.now();
      timer = requestAnimationFrame(tick);
    }
    function render() {
      layer.innerHTML = panel(key, index);
      if (control("play")) {
        seek(elapsed);
        if (playing && key !== "videoBuffering") start();
        const rail = find(".media-seek input");
        const peek = find(".media-peek");
        rail.onpointermove = (event) => {
          const r = rail.getBoundingClientRect();
          const thumb = parseFloat(getComputedStyle(rail).getPropertyValue("--media-thumb"));
          const ratio = Math.min(1, Math.max(0, (event.clientX - r.left - thumb / 2) / (r.width - thumb)));
          peek.style.setProperty("--peek", ratio * 100 + "%");
          peek.textContent = clock(ratio * duration);
          peek.hidden = false;
        };
        rail.onpointerleave = () => peek.hidden = true;
        rail.oninput = () => seek(rail.valueAsNumber);
        const sound = find(".media-volume input");
        sound.oninput = () => {
          if (sound.valueAsNumber) volume = sound.valueAsNumber;
          sound.parentElement.style.setProperty("--played", sound.value + "%");
          if (sound.valueAsNumber) icon("mute", "volume", "静音");
          else icon("mute", "volumeOff", "取消静音");
        };
        if (key === "videoChat") {
          sound.value = 0;
          sound.oninput();
        }
        find(".viewer").onfullscreenchange = () => {
          if (document.fullscreenElement) icon("full", "contract", "退出全屏");
          else icon("full", "expand", "全屏");
        };
      } else if (find("canvas")) paint(find("canvas"), 12);
      layer.focus({ preventScroll: true });
    }
    function move(delta) {
      if (!mediaFiles[index + delta]) return;
      cancelAnimationFrame(timer);
      index += delta;
      key = key === "videoFile" ? key : "videoReady";
      playing = false;
      elapsed = 0;
      speed = 1;
      render();
    }
    function close() {
      cancelAnimationFrame(timer);
      layer.remove();
      siblings.forEach((node) => node.inert = false);
      focus?.focus({ preventScroll: true });
    }
    layer.onclick = (event) => {
      event.stopPropagation();
      const target = event.target;
      const action = target.closest("[data-media]")?.dataset.media;
      if (action === "close" || target === layer) return close();
      if (action === "next" || action === "prev") return move(action === "next" ? 1 : -1);
      if (action === "play" || target.matches("canvas")) return toggle();
      if (target.matches(".viewer-stage") && key !== "videoFile" && !document.fullscreenElement) return close();
      if (action === "full") {
        if (document.fullscreenElement) document.exitFullscreen();
        else find(".viewer").requestFullscreen();
      }
      if (action === "mute") {
        const sound = find(".media-volume input");
        sound.value = sound.valueAsNumber ? 0 : volume;
        sound.oninput();
      }
      if (action === "speed") {
        const rates = [1, 1.25, 1.5, 2, 0.5];
        speed = rates[(rates.indexOf(speed) + 1) % rates.length];
        control("speed").textContent = speed + "×";
      }
      if (["open", "copy", "folder"].includes(action)) {
        Q.feedback(app, "仅预览", find(".modal-title, .viewer-bar"));
      }
    };
    layer.onkeydown = (event) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        if (document.fullscreenElement) document.exitFullscreen();
        else close();
      }
      if (event.key === " " && !event.target.closest("button")) {
        event.preventDefault();
        if (!event.repeat) toggle();
      }
      if (!["ArrowLeft", "ArrowRight"].includes(event.key) || event.target.matches(".media-volume input")) return;
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (control("play") && event.target.matches(".media-frame, .media-seek input")) seek(elapsed + 5 * direction);
      else if (!document.fullscreenElement) move(direction);
    };
    render();
  }

  function bindMedia(app, key) {
    paint($(".sheet-preview canvas", app), 0);
    if (key !== "videoChat") openMedia(app, key);
  }
  Object.assign(Q, { mediaPages, mediaFiles, mediaHistory, openMedia, bindMedia });
})();
