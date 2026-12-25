// Member portraits: the 「银雕」 silver forms. Eight are vega's (design-next/make-forms.mjs at
// 61b3a6b); ten more were made with the same generator and light for #card-535, so a group of up
// to 16 members never repeats one. Each is pre-rendered for the dark and the light theme
// (design/img/forms); design/css/identity.css shows the theme's image, with no per-row filters.
(() => {
  const FORMS = {
    knot: { cn: "结", kind: "lead" },
    // the user: a person of design/people in a fox hood, which no member can have
    you: { cn: "狐", kind: "boss" },
    petals: { cn: "瓣" }, twist: { cn: "绞" }, orbit: { cn: "轨" }, frame: { cn: "框" },
    drop: { cn: "滴" }, ruffle: { cn: "皱" }, cross: { cn: "十" }, clover: { cn: "三叶" },
    crown: { cn: "冠" }, eight: { cn: "八" }, chain: { cn: "链" }, band: { cn: "带" },
    propeller: { cn: "桨" }, heart: { cn: "心" }, beads: { cn: "珠" }, coil: { cn: "簧" },
  };
  for (const form of Object.values(FORMS)) form.kind ??= "member";
  const FORM_IDS = Object.keys(FORMS);
  const MEMBER_IDS = FORM_IDS.filter((id) => FORMS[id].kind === "member");
  // Earlier portrait names (the felt troupe, and the birds before it) keep meaning one form each.
  const troupe = {
    director: "knot", hare: "petals", chipmunk: "twist", lamb: "orbit", butterfly: "frame",
    poodle: "drop", tapir: "ruffle", frog: "cross", dragonfly: "clover", bat: "crown",
    squirrel: "eight", hedgehog: "chain", fox: "band", badger: "propeller", leopard: "heart",
    seal: "beads", bear: "coil",
  };
  const birds = {
    tern: "director", hummingbird: "hare", kiwi: "hedgehog", puffin: "bat", owl: "badger",
    hoopoe: "chipmunk", quail: "lamb", fantail: "butterfly", swan: "poodle", toucan: "tapir",
    pelican: "frog", cormorant: "dragonfly", curlew: "squirrel", roadrunner: "fox",
    woodpecker: "leopard", penguin: "seal", shoebill: "bear",
  };
  const current = (id) => troupe[birds[id] || id] || id;
  function memberHash(id) {
    let hash = 7;
    for (const c of String(id)) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
    return hash;
  }
  function assign(id, { lead = false, taken = [] } = {}) {
    if (lead) return { form: "knot" };
    const used = new Set(Array.from(taken, current));
    const unused = MEMBER_IDS.filter((key) => !used.has(key));
    const pool = unused.length ? unused : MEMBER_IDS;
    return { form: pool[memberHash(id) % pool.length] };
  }
  /** A portrait's markup: an element the stylesheet paints with the form for the current theme. */
  const portrait = (id) => {
    const form = FORMS[current(id)] ? current(id) : MEMBER_IDS[0];
    return `<i class="form" data-form="${form}" aria-hidden="true"></i>`;
  };
  const pulsePhase = (name) => memberHash(name) % 4;
  window.QAvatars = { FORMS, FORM_IDS, MEMBER_IDS, assign, portrait, pulsePhase };
})();
