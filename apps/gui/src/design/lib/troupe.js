(() => {
  'use strict';
  const ink = '#29323d', ivory = '#edf0e5', mint = '#b7dfc9', blue = '#97bedd';
  const indigo = '#526387', lilac = '#c2b4dc', teal = '#518a8a', plum = '#736789';
  const p = (d, fill, stroke = ink, width = 2.2) =>
    `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`;
  const line = (d, color = ink, width = 2) => p(d, 'none', color, width);
  const flat = (d, fill) => p(d, fill, 'none');
  const oval = (x,y,rx,ry,fill,stroke = 'none',w = 2) =>
    `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${w}"/>`;
  const group = (cls, art) => `<g class="${cls}">${art}</g>`;
  const flick = art => group('felt-flick', art);
  const detail = art => group('felt-fine', art);
  function eyes(x, y, distance, rx = 2.4, color = ink) {
    const eye = cx => group('felt-lid', oval(cx,y,rx,rx*1.35,color) +
      (rx >= 2.4 ? oval(cx-.55,y-1,rx*.3,rx*.32,'#fff') : ''));
    return group('felt-gaze', eye(x) + eye(x+distance));
  }

  function smile(x,y,w = 6) {
    return group('felt-mouth', p(`M${x} ${y}q${w*.45} 2 ${w} -1q${-w*.37} 5 ${-w} 1Z`,ink,ink,1.25));
  }

  const stitch = (d,c=ivory) => detail(`<path d="${d}" fill="none" stroke="${c}" stroke-width="1.5" stroke-dasharray="2.4 3.5"/>`);
  const nose = (x,y,w) => p(`M${x-w} ${y}q0 -3 ${w} -3t${w} 3q-1 4 -${w} 5q-4 -1 -${w} -5Z`,ink,ink,1);
  const foot = c => p('M24 66Q20 73 19 80Q39 87 65 80Q62 70 54 66Z',c)+stitch('M24 78Q41 83 60 78');
  const antlers = line('M29 33Q20 22 22 7M22 20Q13 18 11 11M24 27Q10 27 7 20M54 30Q66 19 63 5M64 19Q74 16 76 10M61 25Q73 27 80 20',ink,7)+
    line('M29 33Q20 22 22 7M22 20Q13 18 11 11M24 27Q10 27 7 20M54 30Q66 19 63 5M64 19Q74 16 76 10M61 25Q73 27 80 20','#b6c4bd',4.7);

  const drawings = {
    leopard: () =>
      p('M48 66Q62 78 73 57Q78 45 69 38Q61 32 64 23Q68 13 77 19Q87 26 81 34Q79 38 82 46Q91 68 71 78Q56 85 47 78Z','#b6c6d3')+
      flat('M65 25Q68 15 75 20Q81 22 81 28L73 26L68 31ZM74 47L82 43L84 50L76 54Z','#647789')+
      foot(indigo)+p('M18 34Q10 27 17 19Q24 13 31 23Q41 18 51 24Q56 14 63 19Q73 25 64 35Q66 42 64 50L69 57L62 58Q57 72 40 73Q24 73 16 62L10 61L15 54Q11 45 18 34Z','#c8d4db')+
      p('M25 54Q30 45 40 52Q49 45 56 51Q66 60 53 67Q39 78 27 66Q21 60 25 54Z','#e7e9e4','none')+
      flat('M18 36Q19 30 24 32L26 36L22 38ZM27 26Q32 22 36 26L34 30L29 29ZM46 29L49 25L54 26L53 32ZM59 38L63 35L63 42L58 43Z','#758a99')+
      eyes(30,43,21,2.7)+nose(41,54,4)+smile(38,62)+
      flick(flat('M17 22Q22 16 27 24L23 28Z','#8897ac'))+stitch('M26 61Q30 68 36 67'),
    seal: () =>
      p('M14 50Q11 34 23 25Q41 12 57 26Q66 36 60 50Q58 58 62 61Q70 60 74 49Q76 44 80 48Q82 55 77 62Q85 56 85 63Q81 75 66 78Q53 82 41 75Q28 79 15 74Q1 72 4 66Q6 62 13 61Z','#a2bbc9')+
      p('M17 52Q19 38 31 38Q43 39 47 49Q52 56 59 53Q55 63 64 69Q54 79 39 72Q25 79 11 69Q22 63 17 52Z','#dce3de','none')+
      eyes(27,36,18,2.7)+nose(33,45,4)+smile(30,52)+
      flick(p('M39 58Q30 54 25 61Q18 70 24 71Q35 68 42 62Z',blue))+
      stitch('M48 69Q55 74 61 71')+detail(line('M24 45L15 42M24 48L16 50M40 44L47 42M41 48L50 49','#677d88',1.7)),
    bear: () =>
      p('M19 39Q13 32 13 23Q13 13 22 12Q30 10 34 20Q43 17 51 20Q57 11 66 15Q76 20 69 33Q71 41 67 51Q74 61 67 71Q59 80 43 79Q21 81 14 69Q9 60 16 51Z','#dce1df')+
      flat('M18 23Q17 16 23 17Q28 18 28 23L23 27ZM58 23Q62 16 67 21Q70 25 65 29Z','#9eabb6')+
      p('M28 48Q27 38 40 36Q52 34 57 44Q61 56 48 60Q33 65 28 53Z','#b6c8d1','none')+
      p('M15 58Q40 68 66 54L70 63Q59 74 28 73L19 82L10 78L16 68L11 64Z',indigo)+
      p('M26 69Q40 72 52 68L57 79L45 83L42 74L24 74Z','#9eacc5',ink,1.4)+
      eyes(30,35,23,2.65)+nose(43,45,5)+smile(41,53)+stitch('M20 64Q40 70 58 62')+
      flick(p('M51 71Q62 72 71 66L76 73Q65 81 56 79Z',blue,ink,1.5)),
    chipmunk: () => foot(teal)+
      p('M11 56Q4 47 9 40Q11 34 21 37Q16 30 22 22Q27 16 34 27Q42 22 51 26Q55 12 62 15Q70 17 66 33Q78 38 79 50Q84 63 72 68Q62 80 43 74Q21 79 13 69Q7 64 11 56Z','#9bbeb0')+
      p('M12 46Q23 41 35 49L44 60Q52 63 60 53Q70 43 79 48Q85 61 69 69Q56 77 43 72Q22 78 12 67Q5 58 12 46Z','#d5e4cd',ink,1.6)+
      flat('M36 27Q42 24 45 26L42 41L37 40ZM47 26L53 27L47 40L44 40Z','#658c85')+
      eyes(32,44,24,2.8)+nose(46,54,3.5)+smile(41,61,7)+
      flick(p('M36 27Q29 20 33 17Q40 16 44 22Q45 16 51 16Q52 23 46 27Z',mint))+
      stitch('M14 53Q10 66 26 68M67 66Q75 63 76 57'),
    lamb: () => foot('#869d9c')+
      p('M29 35Q20 22 13 31Q6 42 5 60Q5 70 13 68Q23 66 28 48L60 47Q65 68 76 66Q84 63 80 51Q76 28 66 27Q61 27 57 34Z','#abc9bd')+
      flat('M10 62Q10 45 19 37Q14 49 16 57ZM70 36Q79 46 77 60L72 55Z','#75998f')+
      p('M23 41Q24 27 43 27Q62 27 65 45L62 62Q60 75 45 77Q28 76 26 66Z','#d8e4d4')+
      flick(p('M18 38Q14 29 22 25Q18 17 27 15Q30 7 39 12Q44 4 52 12Q64 8 66 21Q75 24 68 33Q70 41 61 40Q54 47 48 39Q42 44 37 38Q25 47 18 38Z','#c1d2c9'))+
      eyes(34,50,20)+nose(44,60,4)+smile(42,67)+stitch('M31 65Q34 73 43 73M25 27Q25 22 30 22'),
    butterfly: () =>
      p('M41 46Q30 12 13 8Q5 7 6 21Q5 40 18 50Q6 60 14 73Q24 86 40 65L49 63Q69 80 76 70Q84 59 69 48Q84 35 82 17Q81 5 70 11Q52 21 47 43Z','#a8c9bf')+
      p('M33 44Q20 17 12 15Q10 36 24 43Z',mint,ink,1.6)+p('M53 43Q67 18 76 16Q77 34 65 42Z',mint,ink,1.6)+
      flat('M16 61Q21 49 32 54Q33 63 21 70ZM56 54Q68 49 74 61L65 68Q59 66 56 54Z','#799a9e')+
      stitch('M12 27Q15 37 22 39M74 24Q73 34 68 37M20 64L26 58')+
      p('M34 54Q31 44 40 39Q48 34 54 44Q60 52 52 60Q52 73 44 78Q36 74 37 62Z','#dce6d5')+
      flick(line('M41 41Q40 30 33 26M46 40Q49 28 55 24',ink,2.5)+oval(33,26,2,2,teal)+oval(55,24,2,2,teal))+
      eyes(39,49,10,2.15)+smile(41,56,5)+detail(line('M41 66L48 64M42 70L47 69',teal,1.5)),
    frog: () => foot('#699193')+
      p('M16 43Q10 25 22 20Q35 14 40 28L50 27Q58 12 69 19Q78 25 73 40Q84 48 80 60Q74 75 50 74Q22 79 11 66Q2 53 16 43Z','#91bdb2')+
      p('M12 54Q23 47 42 55Q58 49 78 50Q83 63 66 70Q42 81 21 69Q13 67 12 54Z','#cde3cc',ink,1.5)+
      oval(28,34,10,11,'#d7e7ca',ink,1.7)+oval(62,32,10,11,'#d7e7ca',ink,1.7)+eyes(29,34,32,3.6)+
      group('felt-mouth',line('M23 56Q42 68 64 52',ink,2.4))+
      flick(p('M31 26Q19 26 17 18Q22 11 35 13Q42 13 42 18L34 19L39 23Z',teal))+
      stitch('M17 59Q19 66 29 66'),
    dragonfly: () =>
      p('M41 43Q25 21 10 22Q1 24 8 33Q16 43 35 47Q15 44 7 51Q2 58 12 61Q26 64 39 55L49 53Q63 60 77 54Q89 48 78 43Q65 40 54 44Q73 35 79 23Q84 12 71 15Q55 20 46 36Z','#b3c6db')+
      flat('M11 27Q20 25 33 39Q17 35 11 27ZM57 33Q64 22 74 20Q70 29 57 33Z','#dce4eb')+
      stitch('M10 55Q22 57 31 52M57 48Q68 47 76 48')+
      p('M37 52Q33 60 39 70Q44 80 54 81Q60 81 56 76Q47 66 47 53Z','#858cae')+
      p('M27 40Q23 31 31 27Q38 24 43 30Q49 21 57 26Q67 32 60 41Q63 55 45 58Q29 59 27 48Z','#c2c6dd')+
      eyes(32,37,24,3.6)+smile(41,48)+flick(p('M38 30Q33 21 37 18L43 25Q44 17 49 17L48 28Z',lilac))+
      detail(line('M39 62L45 60M40 67L46 65M44 72L49 70','#dbdbe7',1.7)),
    squirrel: () =>
      p('M30 64Q9 72 6 51Q4 37 14 32Q4 13 22 7Q43 1 51 17Q53 23 46 29Q42 20 35 25Q31 29 36 39Q49 60 30 64Z','#a79abb')+
      flat('M12 50Q12 38 22 37Q9 17 24 12Q36 8 43 17Q27 12 24 24Q22 31 29 41Q31 47 27 57Q25 44 20 45Z','#d3c8dc')+
      stitch('M14 56Q19 65 26 60M19 20Q21 15 29 15')+foot(plum)+
      p('M30 47Q27 36 32 27L41 34Q48 28 57 31L65 19Q69 21 66 37Q73 40 75 48L80 52Q84 57 76 60Q76 72 59 75Q40 79 30 68Q22 56 30 47Z','#bab0c9')+
      p('M47 54Q51 46 61 51Q69 55 76 53Q83 58 74 64Q64 76 48 70Q39 65 47 54Z','#dfd6db','none')+
      flick(p('M57 32L61 20L64 24L69 15Q70 25 65 34Z',plum))+
      eyes(47,46,18,2.7)+nose(74,55,3.3)+smile(60,63)+stitch('M46 63Q49 68 55 68'),
    hedgehog: () => foot(plum)+
      p('M14 69L6 63L11 55L4 50L12 44L6 36L18 34L13 23L26 24L25 13L36 18L42 7L50 17L60 10L63 23L74 21L71 35Q82 44 72 58Q65 72 46 76Q25 79 14 69Z','#9587a8')+
      p('M16 58Q20 45 32 43Q36 29 47 32L50 40Q60 34 64 44Q67 52 80 52Q87 56 79 62Q66 75 42 75Q24 77 16 66Z','#cdc3d6')+
      flat('M46 55Q52 46 59 49Q65 55 78 55Q82 62 67 67Q56 73 48 68Z','#e6dfe6')+
      eyes(38,50,20,2.7)+nose(79,55,4)+smile(61,63)+
      flick(flat('M24 37L22 26L31 30L34 22L39 29L34 34Z','#cbb9d5'))+
      stitch('M20 59Q23 69 35 69')+detail(line('M14 47L22 43M47 23L50 27M57 20L59 26',ivory,1.6)),
    fox: () => foot(plum)+
      p('M18 44Q10 31 13 10Q17 6 31 20L38 29L50 28Q61 12 72 9Q78 21 66 43L77 51L68 53L73 59Q58 65 46 77Q41 80 36 74Q25 64 13 61L19 56L10 53Z','#a2a4c0')+
      flat('M17 17L32 31L21 38ZM68 16L65 36L55 31Z','#706d8c')+
      p('M13 52Q24 48 34 55L43 65Q51 54 66 49L74 51L66 54L71 58Q55 65 45 76Q42 78 38 73Q27 63 16 60L21 55Z','#e0dce0','none')+
      eyes(31,44,25,2.5)+nose(43,62,4.5)+smile(40,69)+
      flick(p('M33 31L31 24L40 27L44 20L47 28L51 24L51 31Z',lilac,ink,1.4))+
      stitch('M18 56Q25 55 31 60M54 61L64 55'),
    director: () => antlers+foot(indigo)+
        p('M24 37Q10 28 6 34Q7 47 21 48Q19 62 29 67Q32 76 47 76Q64 76 65 64Q68 56 63 45Q78 44 81 32Q72 27 59 36Q52 22 40 26Q30 25 24 37Z','#91aaa6')+
        p('M26 59Q28 49 43 51Q60 49 64 59Q69 73 51 75Q30 77 26 66Z','#d2d8c9')+
        stitch('M29 62Q28 53 43 54Q60 52 62 62')+eyes(32,46,22)+oval(37,59,2.8,2.2,ink)+oval(53,58,2.8,2.2,ink)+smile(42,67)+
        flick(p('M39 26L34 18Q40 16 45 22L48 16Q54 16 51 23L48 28Z',mint))+flat('M35 76L42 79L35 82L29 79Z',ivory),
    hare: () => foot(teal)+
        p('M22 43Q4 14 12 10Q21 5 34 35Q34 7 45 4Q55 5 48 36Q60 37 64 47Q72 56 63 66Q56 76 38 76Q15 77 14 62Q11 52 22 43Z',mint)+
        flat('M24 37Q12 20 14 16Q18 12 29 36Z','#83adac')+flick(flat('M39 34Q39 15 45 10Q49 11 43 35Z','#83adac'))+
        p('M38 43Q46 35 55 42Q61 51 54 56Q43 60 38 54Z','#8eb5b1','none')+
        eyes(30,50,20)+nose(41,60,3.3)+smile(40,66)+stitch('M20 63Q23 72 36 72')+detail(line('M19 59L12 58M21 63L14 65','#688881',1.8)),
    poodle: () => foot(plum)+
        p('M20 38C4 32 11 21 18 22Q14 8 28 13Q36 2 45 12Q57 5 62 18Q73 17 72 31Q86 37 77 49Q83 61 69 63Q63 76 48 72Q35 81 22 73Q10 71 13 60Q1 51 11 44Z',lilac)+
        p('M26 37Q39 29 52 36Q66 39 65 53Q65 61 59 63Q54 74 40 70Q25 71 23 59Q17 50 26 37Z','#d8ccde')+
        flick(p('M21 35Q18 29 23 24Q21 16 30 18Q33 12 39 18Q48 13 50 22Q60 21 58 29Q57 36 49 34Q44 42 36 35Q27 42 21 35Z','#a292b8'))+
        eyes(34,46,20)+nose(46,57,5)+smile(44,65)+stitch('M19 46Q13 51 18 56M66 38Q73 41 72 47M28 66Q33 71 39 68'),
    bat: () => foot(plum)+
        p('M28 48Q21 32 5 28Q2 45 5 64Q12 54 19 65Q22 58 29 65L58 64Q65 53 71 62Q75 52 84 57Q85 36 79 24Q65 31 59 46Z','#82779e')+
        stitch('M8 35L12 51M79 31L74 49')+
        p('M23 44Q14 29 22 13Q32 16 38 30Q45 26 53 30Q59 17 70 13Q75 30 63 43Q72 59 61 68Q47 81 29 70Q15 63 23 44Z',lilac)+
        flat('M24 21Q21 31 28 38L33 32Z','#9587aa')+flick(flat('M65 21L56 33L61 37Q68 31 65 21Z','#9587aa'))+
        eyes(34,48,20,3)+nose(44,57,3.5)+smile(41,63,8)+flat('M43 65L45 69L47 65Z',ivory)+stitch('M27 60Q29 67 36 68'),
    tapir: () => foot(teal)+
        p('M19 39Q10 28 19 20Q26 17 31 28Q40 20 49 25Q51 12 61 15Q72 18 65 32Q70 38 69 45Q69 52 78 57Q86 63 78 69Q66 78 55 65Q48 77 31 74Q11 72 12 57Q12 45 19 39Z','#a9c7c3')+
        flat('M50 26Q57 22 62 31L65 39Q57 50 60 59L64 68Q56 66 55 62L48 70Q42 63 43 50Q42 35 50 26Z','#758a9a')+
        eyes(33,45,21,2.6)+flick(p('M73 56Q84 58 80 66Q77 71 70 68L69 64Q74 64 73 56Z',indigo))+
        smile(43,62)+stitch('M16 55Q15 68 29 69M53 31Q46 43 48 56'),
    badger: () => foot(indigo)+
        p('M17 39Q9 28 18 20Q26 16 33 28Q43 23 53 28Q61 16 69 21Q78 29 69 42Q74 49 70 56L74 61L66 62Q64 73 47 78Q29 76 22 68L12 65L16 60Q9 48 17 39Z','#bac7d1')+
        flat('M18 38Q22 30 29 30Q22 44 42 62L37 69Q17 59 18 38ZM58 31Q67 30 69 41Q72 52 52 67L47 62Q62 45 58 31Z','#536476')+
        eyes(28,46,31,3,ivory)+p('M34 59Q42 51 50 57Q57 63 48 69Q37 73 31 66Z','#dce0d7','none')+
        nose(43,62,5)+smile(40,70)+stitch('M18 52Q24 60 31 62')+flick(flat('M32 29Q32 22 39 20L38 26L44 22L45 28Z',ivory)),
  };

  const cast = [
    ['director','林鹿团长','director'],
    ['hare','春芽兔','spring'], ['chipmunk','青籽花栗鼠','spring'],
    ['lamb','垂铃羊羔','spring'], ['butterfly','双瓣蝶','spring'],
    ['poodle','夏绣球犬','summer'], ['tapir','夏雨貘','summer'],
    ['frog','荷帽蛙','summer'], ['dragonfly','玻璃蜻蜓','summer'],
    ['bat','秋夜蝠','autumn'], ['squirrel','卷云松鼠','autumn'],
    ['hedgehog','栗壳猬','autumn'], ['fox','霜叶狐','autumn'],
    ['badger','冬霜獾','winter'], ['leopard','环尾雪豹','winter'],
    ['seal','冰湾海豹','winter'], ['bear','围巾白熊','winter'],
  ];
  const FORMS = Object.freeze(Object.fromEntries(cast.map(([id,cn,season]) =>
    [id,Object.freeze({cn,season,lead:id==='director'})])));
  const portraits = new Map(cast.map(([id,cn]) => [id,
    `<svg xmlns="http://www.w3.org/2000/svg" data-troupe="${id}" viewBox="-4 -4 96 96" width="100%" height="100%" role="img" aria-label="${cn}" stroke-linecap="round" stroke-linejoin="round">${drawings[id]()}</svg>`]));
  const svg = id => portraits.get(id) || portraits.get('hare');

  const active = new Map();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // A page can force a mode with data-motion="full" | "reduce"; otherwise follow the OS.
  const off = (el) => { const mode = el.closest('[data-motion]')?.dataset.motion; return mode === 'reduce' || (mode !== 'full' && reduced.matches); };
  function stop(el) {
    const state = active.get(el);
    if (!state) return;
    active.delete(el);
    delete el.dataset.troupeMotion;
    state.animations.forEach(animation => animation.cancel());
  }
  function play(el, kind = 'hover') {
    if (!el?.matches?.('svg[data-troupe]')) return;
    if (kind === 'stop' || off(el)) return stop(el);
    if (kind !== 'hover' && kind !== 'typing') return;
    const current = active.get(el);
    if (current && (current.kind === 'typing' || current.kind === kind)) return current.end;
    stop(el);
    const animations = [];
    function move(selector, origin, frames, duration, repeat = 1) {
      for (const part of el.querySelectorAll(selector)) {
        part.style.transformBox = 'fill-box';
        part.style.transformOrigin = origin;
        animations.push(part.animate(frames.map(([offset,transform]) =>
          ({ offset, transform, easing: 'ease-in-out' })), { duration, iterations: repeat }));
      }
    }
    if (kind === 'typing') {
      move('.felt-mouth','50% 30%',[[0,'scaleY(1)'],[.23,'scaleY(1.65)'],[.43,'scaleY(.94)'],
        [.61,'scaleY(1.42)'],[.83,'scaleY(1)'],[1,'scaleY(1)']],1060,Infinity);
      move('.felt-gaze','center',[[0,'translate(0,0)'],[.32,'translate(-.6px,1.7px)'],
        [.57,'translate(.5px,1.9px)'],[.89,'translate(0,0)'],[1,'translate(0,0)']],1830,Infinity);
    } else {
      move('.felt-flick','50% 85%',[[0,'rotate(0deg)'],[.40,'rotate(-9deg)'],[.72,'rotate(2deg)'],[1,'rotate(0deg)']],620);
      move('.felt-lid','center',[[0,'scaleY(1)'],[.22,'scaleY(1)'],[.46,'scaleY(.12)'],[.71,'scaleY(1)'],[1,'scaleY(1)']],620);
    }
    const state = {kind, animations, end: () => { if (active.get(el) === state) stop(el); }};
    active.set(el,state);
    el.dataset.troupeMotion = kind;
    if (kind === 'hover') animations[0].addEventListener('finish',state.end,{once:true});
    return state.end;
  }
  function stopIfReduced() {
    for (const el of active.keys()) {
      if (off(el)) stop(el);
    }
  }
  reduced.addEventListener('change',stopIfReduced);
  new MutationObserver(stopIfReduced).observe(document.documentElement,{attributes:true,attributeFilter:['data-motion']});
  window.QTroupe = Object.freeze({FORMS,svg,play});
})();
