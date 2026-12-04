(() => {
  "use strict";

  // Each print has a ground, solid ink, and a second block for feather markings.
  const tones = [
    ["#CBD8DD", "#253944", "#7294A3"],
    ["#CAD9D2", "#253D38", "#77988A"],
    ["#D7D3E0", "#373347", "#9089A3"],
    ["#D9DADD", "#30343C", "#89919C"],
  ];
  const leadTone = ["#374853", "#ECF1F2", "#9AB3BE"];
  const forms = [];
  const drawings = new Map();

  function form(id, name, tone, draw, role = "member") {
    forms.push(Object.freeze({ id, name, tone, role }));
    drawings.set(id, draw);
  }

  // Curved, overlapping masses meet under the cheek so a small head tilt stays seamless.
  // The wing, bill or crest sets the silhouette; a low eye and a single pin of light set the expression.
  const part = (name, origin, shapes) =>
    `<g class="av-${name}" style="transform-box:fill-box;transform-origin:${origin}">${shapes}</g>`;
  const head = shapes => part("head", "50% 82%", shapes);
  const wing = shapes => part("wing", "70% 30%", shapes);

  form("tern", "Arctic tern", 0, ({i, m, g, eye}) =>
    part("tail", "88% 65%", i("M28 42 C18 44 9 39 4 35 Q1 33 3 38 Q6 45 15 49 Q10 49 6 48 Q3 47 5 50 Q12 57 24 55 L34 51Z")) +
    i("M12 42 C13 30 25 27 34 28 C47 28 54 36 53 44 C52 53 44 58 31 58 C21 58 12 53 12 42Z") +
    wing(m("M12 45 C20 33 32 30 39 34 C37 44 23 49 12 48 Q9 48 12 45Z") +
      i("M15 45 Q25 43 33 37 Q28 43 17 46Z")) +
    head(i("M27 33 C26 21 31 11 41 10 C50 8 57 15 56 23 Q57 26 61 27 Q64 29 60 30 L54 31 C49 41 36 42 29 37Z") +
      m("M27 26 C28 15 34 10 42 10 Q54 9 56 22 Q50 24 46 20 C40 17 35 22 33 27 Q29 30 27 26Z M54 26 Q59 26 61 28 Q59 30 53 30Z") +
      eye(47.4,24.8,3.05)), "lead");

  form("puffin", "Puffin", 0, ({i, m, g, eye}) =>
    i("M9 48 C9 37 19 31 30 31 C44 32 51 40 51 51 Q50 60 33 61 C18 62 8 58 9 48Z") +
    wing(m("M11 51 C11 44 15 39 21 39 Q24 39 23 44 Q20 54 14 57 Q10 58 11 51Z")) +
    head(i("M10 32 C8 18 17 7 31 7 C43 6 51 14 51 25 Q57 26 60 32 Q62 37 56 39 L47 39 C42 46 32 50 22 46 Q12 42 10 32Z") +
      g("M16 29 C15 20 22 14 30 15 C35 14 40 17 45 22 L44 32 C41 39 34 45 29 46 C23 45 17 38 16 29Z") +
      m("M46 22 C51 22 58 26 60 32 Q62 37 56 38 L43 37 Q44 29 46 22Z") +
      g("M50 24 Q54 28 54 34 Q52 31 50 30Z") + eye(34.5,26,3.35)));

  form("owl", "Barn owl", 2, ({i, m, g, eye}) =>
    i("M10 50 C9 39 18 32 33 32 C48 32 56 41 54 51 Q53 60 33 61 Q11 61 10 50Z") +
    wing(m("M13 44 Q22 44 24 55 Q16 56 13 50Z M51 44 Q49 53 41 55 Q41 49 45 46Z")) +
    head(i("M5 28 C4 15 13 7 24 8 Q30 8 33 10 C41 5 52 8 56 14 C62 22 60 35 53 42 C43 52 22 53 12 44 Q6 39 5 28Z") +
      g("M11 27 C10 17 16 12 23 13 Q29 13 33 18 Q40 11 47 14 C55 17 56 27 52 33 C48 40 36 46 32 47 C24 44 13 37 11 27Z") +
      m("M29 33 Q32 30 35 32 Q35 36 32.5 38 Q30 37 29 33Z") + eye(22.5,28,3.8) + eye(42,27.3,3.65)));

  form("hoopoe", "Hoopoe", 1, ({i, m, g, eye}) =>
    i("M8 45 C8 35 17 29 29 29 C43 28 53 38 51 49 Q49 60 32 61 C19 62 7 57 8 45Z") +
    wing(m("M9 46 Q15 37 27 38 Q32 39 29 44 Q24 54 14 55 Q8 55 9 46Z") +
      g("M11 45 Q19 46 26 42 L24 46 Q17 50 10 48Z")) +
    head(i("M19 30 Q8 28 5 24 C2 20 6 17 11 19 L17 21 C9 15 8 11 11 9 Q14 6 23 15 C19 8 19 4 22 4 Q26 3 31 13 C30 6 32 4 35 6 Q40 10 40 17 C49 16 54 22 53 30 Q58 33 61 40 Q62 44 59 42 Q55 37 49 36 C43 45 31 47 23 41 Q17 37 19 30Z") +
      m("M8 22 Q15 23 23 28 Q16 27 10 25Z M14 12 Q22 16 27 23 Q18 19 14 12Z M24 8 Q29 13 31 20 Q26 15 24 8Z") +
      m("M28 32 C29 25 34 21 41 21 Q49 21 50 27 C47 35 37 39 31 37 Q28 36 28 32Z") + eye(42.5,28.8,3.1)));

  form("curlew", "Curlew", 3, ({i, m, g, eye}) =>
    i("M4 46 C5 38 12 36 18 30 C26 23 38 26 44 34 C52 46 43 55 34 57 C20 61 8 56 4 50 Q2 48 4 46Z") +
    wing(m("M8 44 C14 35 24 33 30 35 C32 40 21 49 12 49 Q5 49 8 44Z") +
      g("M11 46 Q19 44 25 39 Q21 45 13 47Z")) +
    head(i("M22 29 C22 19 28 10 38 10 C47 9 52 15 52 22 C57 24 61 32 61 42 Q61 45 59 45 Q58 45 58 42 C57 34 53 29 48 28 C43 36 34 40 27 36 Q22 34 22 29Z") +
      m("M27 25 C27 19 32 14 38 15 Q46 14 48 20 Q48 25 44 28 C35 28 33 34 29 33 Q26 31 27 25Z") + eye(40.5,22.6,3.15)));

  form("pelican", "Pelican", 1, ({i, m, g, eye}) =>
    i("M7 46 C6 36 14 29 25 31 C32 31 39 38 44 41 Q56 45 55 50 C53 58 38 61 26 60 C16 60 8 55 7 46Z") +
    wing(m("M10 45 Q14 43 21 47 Q30 54 40 52 Q33 58 20 54 Q12 52 10 45Z")) +
    head(i("M7 29 C6 16 14 7 25 8 C34 8 40 13 40 21 Q48 23 59 25 Q63 25 62 29 C60 38 52 45 43 45 C33 46 27 40 23 37 C16 39 9 36 7 29Z") +
      g("M12 25 C11 18 16 12 23 13 Q33 12 35 20 Q31 23 29 29 Q21 35 15 31 Q12 29 12 25Z") +
      m("M29 27 Q42 30 60 28 C57 38 49 43 41 42 Q32 41 29 33Z") +
      g("M32 24 Q45 27 61 26 Q53 30 34 27Z") + eye(25.5,21.9,3.15)));

  form("quail", "Quail", 2, ({i, m, g, eye}) =>
    i("M6 46 C6 35 14 27 25 27 C35 24 46 28 52 38 C59 51 49 59 33 60 C19 62 6 59 6 46Z") +
    wing(m("M9 45 C11 38 20 33 27 35 Q32 37 28 43 Q22 52 14 53 Q8 53 9 45Z")) +
    m("M32 49 Q35 47 37 49 Q36 53 33 53Z M41 46 Q44 44 46 46 Q45 50 42 50Z") +
    head(i("M25 30 C24 21 30 15 38 14 Q39 7 45 5 C51 3 56 6 54 10 Q52 15 47 13 Q44 10 42 15 C49 16 52 20 53 25 Q59 27 58 30 Q55 32 51 32 C47 39 38 43 30 38 Q25 35 25 30Z") +
      m("M30 27 Q30 19 39 19 Q48 18 50 26 Q46 30 38 32 Q32 33 30 27Z") +
      g("M28 31 Q35 37 44 33 Q39 40 32 37Z") + eye(43,25.2,3)));

  form("hummingbird", "Hummingbird", 0, ({i, m, g, eye}) =>
    part("tail","75% 10%",i("M19 40 Q27 37 32 45 L21 59 Q17 63 17 57 L18 53 L11 57 Q7 59 9 54Z")) +
    i("M9 37 C9 27 18 21 28 22 C40 22 48 32 45 41 C42 52 28 56 19 50 Q9 46 9 37Z") +
    wing(m("M23 41 C12 37 6 27 5 19 Q4 14 9 16 C18 19 27 28 29 36 Q30 42 23 41Z") +
      g("M10 20 Q20 26 24 35 Q17 29 10 20Z")) +
    head(i("M23 27 C22 17 29 10 38 10 C46 9 50 15 50 21 L60 19 Q63 18 63 20 Q62 22 60 22 L49 26 C46 36 35 41 27 35 Q23 32 23 27Z") +
      m("M27 28 C28 22 33 17 39 17 Q45 16 48 21 Q46 28 39 31 L31 37 Q26 35 27 28Z") + eye(42,21.7,3)));

  form("kiwi", "Kiwi", 1, ({i, m, g, eye}) =>
    i("M4 41 C4 29 10 18 22 16 C34 14 45 23 46 36 C48 48 39 56 26 57 C13 59 3 53 4 41Z") +
    wing(m("M8 40 C10 30 16 23 23 22 Q18 28 15 38 Q12 44 9 45 Q7 45 8 40Z M15 44 Q19 33 25 30 Q22 40 18 45 Q14 49 15 44Z")) +
    head(i("M26 34 C26 25 32 19 41 19 C51 19 55 27 54 35 L61 49 Q62 52 60 52 Q59 52 58 50 L48 39 C43 45 35 46 30 41 Q26 38 26 34Z") +
      m("M31 31 Q33 23 42 24 Q49 24 51 30 Q49 36 42 38 Q32 41 31 35Z") + eye(45.5,30.8,3.2)));

  form("toucan", "Toucan", 2, ({i, m, g, eye}) =>
    i("M7 46 C7 36 13 27 23 28 C35 27 42 36 42 47 Q42 58 32 60 C18 63 7 58 7 46Z") +
    wing(m("M8 49 Q9 40 17 35 Q20 34 20 38 Q18 50 12 55 Q8 57 8 49Z")) +
    head(i("M8 30 C7 18 13 10 23 10 Q30 9 34 14 C40 12 53 9 59 14 C65 20 62 32 54 36 Q46 40 35 34 C32 42 24 47 17 44 Q8 40 8 30Z") +
      g("M13 29 C13 21 18 16 24 17 Q31 17 34 22 L32 30 C30 36 24 43 20 43 Q13 39 13 29Z") +
      m("M34 17 C40 15 49 13 55 14 Q49 21 52 29 Q46 34 34 30Z") +
      g("M36 29 Q44 31 51 28 Q47 32 40 32Z") + eye(25.2,24.3,3.25)));

  form("swan", "Mute swan", 3, ({i, m, g, eye}) =>
    i("M5 39 Q5 36 9 38 L14 41 C19 30 32 31 38 38 Q44 45 47 41 C50 38 47 34 42 30 L48 23 C57 31 60 41 55 49 C48 61 25 62 13 54 Q5 49 5 39Z") +
    wing(m("M13 42 C18 36 27 37 33 42 Q38 47 45 46 C39 54 20 55 13 46 Q11 44 13 42Z") +
      g("M16 43 Q24 48 34 48 Q25 51 17 46Z")) +
    head(i("M37 32 C31 27 27 20 30 13 C32 7 39 5 45 7 C51 8 54 13 54 18 L59 21 Q62 24 59 25 Q53 25 49 22 Q44 25 41 23 Q39 25 46 30 L49 34 Q46 39 42 37Z") +
      m("M33 18 C33 12 39 9 44 10 Q50 11 51 16 Q48 20 43 20 Q37 19 35 22 Q33 22 33 18Z") + eye(45.5,16.2,2.85)));

  form("fantail", "Fantail", 1, ({i, m, g, eye}) =>
    part("tail","70% 90%",i("M30 45 C18 45 6 37 5 31 Q4 27 8 27 C1 20 3 16 9 18 Q11 18 13 20 C7 10 12 6 19 13 L22 16 C19 5 25 3 31 11 L34 16 C34 6 40 6 43 13 Q45 17 44 23 Q50 14 53 20 C57 28 45 44 35 46Z") +
      m("M9 23 Q20 29 29 39 Q16 33 9 23Z M16 13 Q27 22 32 36 Q23 26 16 13Z M28 11 Q34 20 35 32 Q30 20 28 11Z M41 14 Q43 24 38 32 Q40 23 41 14Z")) +
    i("M16 48 C17 39 27 34 39 35 Q54 36 54 47 Q54 58 40 60 C28 62 15 58 16 48Z") +
    wing(m("M18 48 Q23 41 33 42 Q36 43 33 47 Q26 54 20 53 Q16 53 18 48Z")) +
    head(i("M32 39 C32 31 37 26 45 26 Q55 26 56 35 Q61 36 61 38 Q61 40 56 40 Q51 49 42 49 Q32 48 32 39Z") +
      g("M35 41 Q45 46 52 39 Q49 47 42 47 Q37 47 35 41Z") +
      m("M38 36 Q39 30 46 30 Q52 30 53 35 Q50 40 43 41 Q38 41 38 36Z") + eye(47.6,35.2,2.95)));

  form("penguin", "Emperor penguin", 0, ({i, m, g, eye}) =>
    i("M10 44 C9 32 19 25 32 25 C45 25 53 34 54 45 Q55 61 33 61 Q10 61 10 51Z") +
    m("M18 46 Q19 34 31 33 C43 32 48 41 47 50 Q46 58 33 59 Q19 60 18 52Z") +
    wing(i("M15 30 Q20 30 20 35 Q18 46 11 51 Q7 54 6 49 Q6 37 15 30Z M48 31 Q51 29 54 34 Q60 42 58 48 Q57 51 54 49 Q48 45 46 37Z")) +
    head(i("M12 24 C11 13 20 6 32 6 C45 5 54 14 53 25 Q52 38 34 40 Q15 39 12 28Z") +
      g("M17 25 C16 18 21 15 26 17 Q31 19 32 26 Q35 17 42 17 Q50 18 48 27 Q46 35 34 37 Q21 37 18 30Z") +
      m("M29 29 Q33 26 37 29 Q37 31 33 33 Q30 32 29 29Z") + eye(24,25.8,2.9) + eye(41.7,25,2.85)));

  form("cormorant", "Cormorant", 3, ({i, m, g, eye}) =>
    part("wing","50% 80%",i("M28 47 C15 48 7 39 5 28 Q3 20 6 18 Q9 17 14 24 Q21 30 31 34 Q37 36 42 35 Q50 33 56 28 Q60 25 60 30 C60 39 51 47 40 48Z") +
      m("M8 23 Q13 33 24 38 Q14 37 10 31Z M56 31 Q51 38 43 41 Q48 36 56 31Z")) +
    i("M20 43 C19 32 25 25 34 25 C42 24 48 34 47 45 Q46 58 35 60 C25 61 21 54 20 43Z") +
    m("M27 39 Q31 34 37 36 Q44 39 40 48 Q38 53 34 54 Q28 52 27 45Z") +
    head(i("M24 25 C23 14 29 7 38 8 Q48 8 50 17 Q54 18 57 17 Q60 16 59 20 Q59 24 55 25 L48 25 Q45 33 35 34 Q24 34 24 25Z") +
      m("M28 23 Q28 15 37 14 Q46 13 48 19 Q45 25 40 27 Q30 30 28 23Z") + eye(41.5,20,2.95)));

  form("woodpecker", "Woodpecker", 2, ({i, m, g, eye}) =>
    m("M7 8 Q9 5 13 5 Q16 24 14 35 Q13 48 16 59 L10 59 Q7 45 9 32 Q10 18 7 8Z") +
    part("tail","35% 15%",i("M28 43 Q34 40 39 45 L48 56 Q50 61 46 60 Q34 56 28 49Z")) +
    i("M18 39 C18 29 26 23 36 24 Q50 25 51 39 Q52 51 40 56 C30 59 18 52 18 45Z") +
    wing(m("M33 39 Q38 33 46 34 C49 40 44 49 37 52 Q33 53 32 50 Q30 44 33 39Z") +
      g("M35 42 L44 39 Q43 43 36 45Z M34 47 L41 45 Q40 48 35 50Z")) +
    head(i("M16 22 Q19 20 22 17 C26 9 36 8 45 10 Q49 10 53 8 Q57 7 56 10 Q54 14 49 17 C53 24 49 33 42 36 Q28 42 21 32 Q19 29 19 27 L13 26 Q10 25 12 24Z") +
      m("M25 17 Q31 11 42 13 Q48 14 52 12 Q48 18 39 17Z") +
      g("M23 24 Q26 18 33 18 Q40 18 42 23 Q41 29 31 34 Q25 34 23 30Z") + eye(29.4,24.4,3.1)));

  form("shoebill", "Shoebill", 0, ({i, m, g, eye}) =>
    i("M10 49 C10 38 20 34 33 34 C47 33 55 41 55 51 Q54 61 34 61 Q11 61 10 51Z") +
    wing(m("M14 46 Q19 47 23 54 Q16 54 14 50Z M49 46 Q50 52 43 55 Q44 49 49 46Z")) +
    head(i("M6 30 C6 20 11 13 20 12 Q15 7 19 7 Q24 6 29 11 Q32 5 36 5 Q39 5 38 10 C48 8 56 14 58 24 C61 39 51 49 35 51 C21 53 6 46 6 30Z") +
      g("M10 28 C10 23 13 20 17 21 Q25 21 27 29 Q27 35 20 36 Q11 35 10 28Z M38 29 C39 22 45 19 50 21 Q56 22 55 28 Q54 34 46 35 Q39 35 38 29Z") +
      eye(19.5,28.4,3.25) + eye(46.1,27.8,3.15) +
      m("M21 36 C21 30 26 26 33 26 C40 25 46 30 47 37 Q48 44 42 48 Q38 51 35 54 Q33 55 31 52 C25 50 19 46 21 36Z") +
      g("M32 30 Q34 28 35 32 L36 43 Q35 47 34 47 Q34 39 32 33Z")));

  form("roadrunner", "Roadrunner", 1, ({i, m, g, eye}) =>
    part("tail","90% 75%",i("M24 37 C16 33 10 25 5 20 Q1 17 2 22 Q3 29 13 39 Q8 37 7 39 Q7 42 17 47 L29 48Z") +
      m("M6 24 Q14 32 23 38 Q15 37 8 29Z")) +
    i("M15 44 C16 35 24 30 35 30 C48 28 55 37 53 46 Q50 57 35 58 Q23 59 16 52 Q13 48 15 44Z") +
    wing(m("M17 42 C21 36 29 35 36 36 Q40 37 36 41 Q27 51 20 50 Q15 50 17 42Z") +
      g("M20 46 Q27 43 32 39 Q29 45 22 47Z")) +
    head(i("M29 30 C27 24 31 17 35 15 Q31 12 29 9 Q28 6 32 7 L40 10 Q37 6 40 5 Q44 5 48 11 Q49 7 52 10 Q55 14 54 21 L60 24 Q63 26 61 28 Q57 30 52 29 Q46 39 36 38 Q29 37 29 30Z") +
      g("M32 26 Q35 22 41 20 Q48 17 52 21 Q53 28 44 30 Q38 30 34 33 Q31 33 32 26Z") + eye(45.5,24.3,3.05)));

  const FORMS = Object.freeze(forms);
  function svg(formId, toneIndex) {
    const f = forms.find(item => item.id === formId) || forms[0];
    const n = Number.isInteger(toneIndex) ? toneIndex : f.tone;
    const [ground, ink, mid] = f.role === "lead" ? leadTone : tones[((n % tones.length) + tones.length) % tones.length];
    const fill = color => d => `<path fill="${color}" d="${d}"/>`;
    const [pupil, light] = f.role === "lead" ? [ground, ink] : [ink, ground];
    const eye = (x, y, r) => part("eye", "50% 65%",
      `<circle cx="${x}" cy="${y}" r="${r}" fill="${pupil}"/><circle cx="${x-r*.31}" cy="${y-r*.33}" r="${r*.24}" fill="${light}"/>`);
    const body = drawings.get(f.id)({ i: fill(ink), m: fill(mid), g: fill(ground), eye });
    return `<svg xmlns="http://www.w3.org/2000/svg" data-bird="${f.id}" viewBox="0 0 64 64" width="100%" height="100%" role="img" aria-label="${f.name}${f.role === "lead" ? ", team lead" : ""}" style="display:block;border-radius:32%;overflow:hidden"><rect width="64" height="64" rx="20.48" fill="${ground}"/>${body}</svg>`;
  }

  // The background and body stay planted. Each gesture has a pivot inside its own print block.
  const gestures = {
    tern: ["tail", 8], puffin: ["head", 5], owl: ["head", -7], hoopoe: ["head", 6],
    curlew: ["head", 5], pelican: ["head", -5], quail: ["wing", 7],
    hummingbird: ["wing", -11], kiwi: ["head", 7], toucan: ["head", -5],
    swan: ["head", 5], fantail: ["tail", -9], penguin: ["wing", -5],
    cormorant: ["wing", 4], woodpecker: ["head", -7], shoebill: ["head", 4],
    roadrunner: ["tail", 9],
  };
  const active = new WeakMap();
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  function stop(el) {
    const state = active.get(el);
    if (!state) return;
    active.delete(el);
    el.removeAttribute("data-aviary-motion");
    for (const animation of state.animations) animation.cancel();
  }

  // play(el, "typing") loops until play(el, "stop") or the returned cleanup is called.
  function play(el, kind = "hover") {
    if (!el?.matches?.("svg[data-bird]")) return;
    if (kind === "stop" || kind === "idle" || reduce?.matches) return stop(el);
    const previous = active.get(el);
    if (previous?.kind === "typing") return previous.cleanup;
    stop(el);
    const gesture = gestures[el.dataset.bird];
    const face = el.querySelector(".av-head");
    if (!gesture || !face?.animate) return;
    const animations = [];
    if (kind === "typing") {
      animations.push(face.animate([
        { transform: "none", offset: 0 },
        { transform: "translateY(1.5px) rotate(2deg)", offset: .24 },
        { transform: "none", offset: .52 },
        { transform: "none", offset: 1 },
      ], { duration: 1500, iterations: Infinity, easing: "ease-in-out" }));
    } else {
      const [partName, angle] = gesture;
      const moving = el.querySelector(`.av-${partName}`);
      animations.push(moving.animate([
        { transform: "none", offset: 0 },
        { transform: `rotate(${angle}deg)`, offset: .36 },
        { transform: `rotate(${-angle * .16}deg)`, offset: .78 },
        { transform: "none", offset: 1 },
      ], { duration: 470, easing: "ease-in-out" }));
      for (const eye of el.querySelectorAll(".av-eye")) {
        animations.push(eye.animate([
          { transform: "scaleY(1)" }, { transform: "scaleY(.14)" }, { transform: "scaleY(1)" },
        ], { duration: 145, delay: 120, easing: "ease-in-out" }));
      }
    }
    const state = { kind, animations, cleanup: () => { if (active.get(el) === state) stop(el); } };
    active.set(el, state);
    el.setAttribute("data-aviary-motion", kind);
    if (kind !== "typing") animations[0].addEventListener("finish", state.cleanup, { once: true });
    return state.cleanup;
  }
  reduce?.addEventListener("change", event => {
    if (event.matches) document.querySelectorAll("svg[data-aviary-motion]").forEach(stop);
  });
  window.QAvatarsAstra = Object.freeze({ FORMS, svg, play });
})();
