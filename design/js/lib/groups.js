/* Group marks 「折银」 (vega, design-next/marks.js at q/699-marks c8ce1a5, option A picked by the boss):
   16 folded-metal figures × 4 finishes, drawn as self-contained SVG. A group's mark comes from a
   stable key (its id, or a computer-and-group key), never its name: 16 consecutive ids never repeat a
   figure, the 17th onwards changes finish. Small sizes (≤ 24 px) drop the finest facets.
   - svg(key, size = 20, light = false): the markup (gradient ids unique per call), for the kit pages;
   - url(key, size = 20, light = false): the same as a data URL, cached, for images and CSS. */
window.QGroupMarks = (() => {
  let serial = 0;
  function identity(key) {
    let id = Number.isSafeInteger(key) && key > 0 ? key - 1 : 0;
    if (!(Number.isSafeInteger(key) && key > 0))
      for (const ch of String(key))
        id = (Math.imul(id, 31) + ch.codePointAt(0)) >>> 0;
    return { index: id % 16, finish: Math.floor(id / 16) % 4 };
  }
  function drawing(size) {
    const pre = "qm" + ++serial + "-";
    const defs = [];
    function ramp(colors, xy = [0, 0, 0, 1]) {
      const id = pre + defs.length;
      defs.push(
        `<linearGradient id="${id}" x1="${xy[0]}" y1="${xy[1]}" x2="${xy[2]}" y2="${xy[3]}">${colors.map((c, i) => `<stop offset="${i / (colors.length - 1)}" stop-color="${c}"/>`).join("")}</linearGradient>`,
      );
      return `url(#${id})`;
    }
    const svg = (body) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" stroke="none" aria-hidden="true"><defs>${defs.join("")}</defs><g stroke="none">${body}</g></svg>`;
    return { svg, ramp, pre };
  }
  const path = (d, c, o = 1) => `<path d="${d}" fill="${c}" opacity="${o}"/>`;
  const repeat = (n, f) =>
    Array.from(
      { length: n },
      (_, i) => `<g transform="rotate(${(360 * i) / n} 32 32)">${f(i)}</g>`,
    ).join("");
  const alloys = [
    "fbfdff dae2eb a5b3c6 717e94 414e65 273348",
    "fff6e6 f2c697 d89768 a46342 6b3b2d 442521",
    "e5fffe 99e1db 55bab9 347f88 22515e 153140",
    "f7f2ff d6c5fa a392de 7466af 534884 332853",
    "fffae5 f4dd9d d6b365 a47c39 735221 463819",
    "f1f8ff b9d9ff 7aabe4 4679ba 2a4d87 1d3358",
    "f2fff2 b4debd 86bc9f 538e78 356251 1a4039",
    "fff4f5 f1bcc5 d58e9c 995768 703851 452337",
  ].map((row) => row.split(" ").map((x) => "#" + x));
  const metalNames = [
    "北辰",
    "赤狐",
    "扇贝",
    "悬阶",
    "双峰",
    "飞燕",
    "光圈",
    "方晶",
    "弦月",
    "霹雳",
    "海钻",
    "蝶翼",
    "书页",
    "新叶",
    "焰心",
    "回环",
  ];
  function metal(key, size, light) {
    const { index, finish } = identity(key);
    const { svg, ramp } = drawing(size);
    const tint =
      ([0, 1, 2, 3, 4, 5, 6, 7, 3, 4, 5, 7, 0, 6, 1, 2][index] + finish * 3) %
      8;
    const c = alloys[tint];
    const p = (...n) => n.map((i) => c[i]);
    const faces = [
      ramp(light ? p(1, 2, 3) : p(0, 1, 2), [0.2, 0, 0.8, 1]),
      ramp(light ? p(2, 3, 4) : p(1, 2, 3), [0, 0, 0.75, 1]),
      ramp(light ? p(3, 4, 5) : p(2, 3, 4), [0.25, 0, 0.6, 1]),
      ramp(light ? p(3, 1, 2) : p(2, 0, 1), [1, 0, 0, 1]),
      ramp(light ? p(4, 3, 2) : p(3, 2, 1), [0, 0, 1, 0.7]),
      ramp(p(3, 5, 4), [0, 0, 1, 1]),
    ];
    const f = (i, d) => path(d, faces[i]);
    const edge = (d) =>
      `<path d="${d}" fill="none" stroke="${c[0]}" opacity=".55" stroke-width=".85"/>`;
    const art = [
      () =>
        repeat(
          4,
          (i) =>
            f([0, 1, 3, 1][i], "M32 1 32 32 22 22Z") +
            f([2, 2, 4, 2][i], "M32 1 42 22 32 32Z") +
            edge("M32 3V32"),
        ),
      () =>
        f(2, "M4 5 25 18H39L60 5 55 38 32 59 9 38Z") +
        f(0, "M4 5 32 25 60 5 43 32 32 52 21 32Z") +
        f(1, "M4 5 24 35 9 38Z") +
        f(3, "M60 5 40 35 55 38Z") +
        f(3, "M9 38 24 35 32 55Z") +
        f(1, "M55 38 40 35 32 55Z") +
        f(
          5,
          "M26 51H38L32 59Z" +
            (size <= 24
              ? ""
              : " M16 28 24 31 25 35 20 34Z M48 28 40 31 39 35 44 34Z"),
        ) +
        f(1, "M32 25 52 11 32 43Z"),
      () =>
        '<g transform="translate(11.5 0) scale(.64 1)">' +
        f(2, "M12 53 32 33 52 53 32 59Z") +
        Array.from(
          { length: size <= 24 ? 5 : 7 },
          (_, j) =>
            `<g transform="rotate(${size <= 24 ? (j - 2) * 30 : (j - 3) * 21} 32 56)">${f(1, size <= 24 ? "M32 56 19 15Q24 4 32 5Q40 4 45 15Z" : "M32 56 23 15Q26 4 32 5Q38 4 41 15Z")}${f(3, size <= 24 ? "M32 56 19 15Q24 4 32 5Z" : "M32 56 23 15Q26 4 32 5Z")}${edge("M32 6V50")}</g>`,
        ).join("") +
        "</g>",
      () =>
        [2, 1, 0]
          .map(
            (j) =>
              `<g transform="translate(0 ${j * 9})">${f(2, "M4 21 32 35 60 21V28L32 42 4 28Z")}${f(1, "M4 21 32 7 60 21 32 35Z")}${f(3, "M32 7 32 35 4 21Z")}${edge("M4 21 32 35 60 21")}</g>`,
          )
          .join(""),
      () =>
        f(4, "M24 52 45 16 62 52Z") +
        f(0, "M45 16 49 52 24 52Z") +
        f(1, "M2 52 26 7 47 52Z") +
        f(3, "M2 52 26 7 22 39Z") +
        f(2, "M26 7 47 52 22 39Z") +
        f(0, "M2 52 22 39 47 52Z") +
        edge("M26 8 22 39 46 52"),
      () =>
        f(2, "M5 48 23 25 59 8 37 52 29 41 16 56 17 40Z") +
        f(0, "M2 11 26 22 59 8 29 41Z") +
        f(3, "M2 11 26 22 29 41Z") +
        f(1, "M29 41 59 8 37 52Z") +
        f(4, "M29 41 16 56 22 34Z") +
        edge("M3 12 29 41 58 9"),
      () =>
        repeat(
          6,
          (i) =>
            f(
              [3, 0, 1, 2, 1, 4][i],
              "M32 3A29 29 0 0 1 57.115 17.5L33.046 20.046 22.17 25.117Z",
            ) +
            f([1, 1, 2, 4, 2, 2][i], "M32 3 33.046 20.046 22.17 25.117Z") +
            edge("M32 3 22.17 25.117"),
        ),
      () =>
        f(2, "M32 2 59 17V47L32 62 5 47V17Z") +
        f(0, "M32 2 59 17 32 32 5 17Z") +
        f(1, "M5 17 32 32V62L5 47Z") +
        f(5, "M32 17 45 24.5 32 32 19 24.5Z") +
        f(3, "M32 32 45 24.5V40L32 47Z") +
        f(2, "M19 24.5 32 32V47L19 40Z") +
        edge("M5 17 32 32 59 17M32 32V61"),
      () =>
        f(4, "M42 5A28 28 0 1 0 59 43Q22 50 42 5Z") +
        f(3, "M42 5A28 28 0 0 0 9 45Q14 15 42 5Z") +
        f(0, "M9 45Q18 55 59 43Q23 63 9 45Z") +
        f(0, "M48 11Q50 23 60 25Q50 27 48 39Q46 27 36 25Q46 23 48 11Z"),
      () =>
        f(2, "M28 3H54L38 25H58L14 62 26 38H7Z") +
        f(0, "M28 3H54L7 38Z") +
        f(1, "M7 38 38 25H58L26 38Z") +
        f(3, "M26 38 58 25 14 62Z") +
        edge("M7 38 54 3M26 38 57 25"),
      () =>
        f(1, "M3 24 15 9H49L61 24 32 57Z") +
        f(3, "M3 24 15 9 22 24ZM42 24 49 9 61 24Z") +
        f(0, "M15 9H49L42 24H22Z") +
        f(1, "M22 24 32 9 42 24Z") +
        f(2, "M42 24 61 24 32 57Z") +
        f(3, "M22 24H42L32 57Z") +
        edge("M3 24H61M22 24 32 57 42 24"),
      () =>
        [0, 1]
          .map(
            (j) =>
              `<g transform="translate(${64 * j} 0) scale(${1 - j * 2} 1)">${f(1 + j, "M32 33Q16 28 9 48Q15 65 32 39Z")}${f(3 - j, "M32 33Q24 12 3 8Q1 41 32 39Z")}${f(1 + j, "M3 8Q1 41 32 39Z")}${f(3 - j, "M9 48 32 39Q13 59 9 48Z")}</g>`,
          )
          .join(""),
      () =>
        f(2, "M3 15 32 26 61 15V48L32 58 3 48Z") +
        f(1, "M8 7Q27 9 32 19Q37 9 56 7V42Q42 42 32 53Q22 42 8 42Z") +
        f(3, "M8 7Q27 9 32 19V53Q22 42 8 42Z") +
        f(0, "M32 19 56 7 32 53Z") +
        edge("M32 19V53"),
      () =>
        f(2, "M7 54Q-2 11 56 5Q64 57 10 56Z") +
        f(0, "M7 54Q-2 11 56 5Q18 29 7 54Z") +
        f(3, "M56 5Q24 32 23 54L10 56Z") +
        f(1, "M56 5 23 54Q52 48 56 5Z") +
        edge("M8 54Q25 25 56 5"),
      () =>
        f(
          1,
          "M28 2Q51 15 41 35Q49 31 51 22Q68 51 33 61Q-6 54 13 22L17 35Q30 23 28 2Z",
        ) +
        f(3, "M28 2Q51 15 41 35Q32 41 33 61Q9 48 28 24Q32 15 28 2Z") +
        f(2, "M33 61Q12 50 32 32Q30 43 42 45Q53 48 33 61Z"),
      () =>
        repeat(
          4,
          (j) =>
            f([3, 1, 2, 4][j], "M4 22V13Q4 4 13 4H41L55 18H21L9 29Z") +
            f([1, 2, 4, 2][j], "M4 22 18 36V18L4 13Z") +
            edge("M12 4 26 18H54"),
        ),
    ];
    return svg(art[index]());
  }

  const urls = new Map();
  /** The figure for a key at a size, in the light or the dark finish, as a cached data URL. */
  function url(key, size = 20, light = false) {
    const { index, finish } = identity(key);
    const detail = size <= 24 ? 24 : 64;
    const k = `${index}.${finish}.${detail}.${light ? 1 : 0}`;
    let u = urls.get(k);
    if (!u) urls.set(k, (u = "data:image/svg+xml," + encodeURIComponent(metal(key, detail, light))));
    return u;
  }
  const svg = (key, size = 20, light = false) => metal(key, size, light);
  return { svg, url, names: metalNames, identity };
})();
