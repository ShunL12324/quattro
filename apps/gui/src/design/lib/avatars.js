// Persistent member forms and motion bindings for the seasonal troupe.
(() => {
  const troupe = window.QTroupe;
  const seasons = ['spring', 'summer', 'autumn', 'winter'];
  const FORMS = Object.fromEntries(Object.entries(troupe.FORMS).map(([id, form]) =>
    [id, { ...form, tone: Math.max(0, seasons.indexOf(form.season)) }]));
  const FORM_IDS = Object.keys(FORMS);
  const MEMBER_IDS = FORM_IDS.filter(id => !FORMS[id].lead);
  // Preserve the distinction between members whose stored portraits predate the troupe.
  const legacy = new Map(Object.entries({
    tern: 'director', hummingbird: 'hare', kiwi: 'hedgehog', puffin: 'bat', owl: 'badger',
    hoopoe: 'chipmunk', quail: 'lamb', fantail: 'butterfly', swan: 'poodle', toucan: 'tapir',
    pelican: 'frog', cormorant: 'dragonfly', curlew: 'squirrel', roadrunner: 'fox',
    woodpecker: 'leopard', penguin: 'seal', shoebill: 'bear',
  }));
  function assign(id, { lead = false, taken = [] } = {}) {
    if (lead) return { form: 'director', tone: 0 };
    const used = new Set(Array.from(taken, key => legacy.get(key) || key));
    const unused = MEMBER_IDS.filter(key => !used.has(key));
    const pool = unused.length ? unused : MEMBER_IDS;
    let hash = 7;
    for (const c of String(id)) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
    const form = pool[hash % pool.length];
    return { form, tone: FORMS[form].tone };
  }
  const svg = id => troupe.svg(legacy.get(id) || id);
  const { play } = troupe;
  document.addEventListener('pointerover', e => {
    const tile = e.target.closest?.('.av');
    if (tile && !tile.contains(e.relatedTarget)) play(tile.querySelector('svg[data-troupe]'), 'hover');
  });

  // Row membership drives the loop. A removed or moved tile releases its animations.
  const typing = new Set();
  function syncRows() {
    const current = new Set(document.querySelectorAll('.typing-avs svg[data-troupe]'));
    for (const el of typing) {
      if (!current.has(el)) { play(el, 'stop'); typing.delete(el); }
    }
    for (const el of current) {
      if (!typing.has(el)) { typing.add(el); play(el, 'typing'); }
    }
  }
  function resumeRows() { typing.forEach(el => play(el, 'typing')); }
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', resumeRows);
  new MutationObserver(resumeRows).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
  const touchesPortraits = node => node.nodeType === 1 &&
    (node.matches('svg[data-troupe]') || node.querySelector('svg[data-troupe]'));
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(touchesPortraits))) syncRows();
  }).observe(document.documentElement, { childList: true, subtree: true });
  syncRows();
  window.QAvatars = { FORMS, FORM_IDS, MEMBER_IDS, assign, svg, play };
})();
