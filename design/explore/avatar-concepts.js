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
  const flick = art => group('flick', art);
  const detail = art => group('fine', art);
  function eyes(x, y, distance, rx = 2.4, color = ink) {
    const eye = cx => group('lid', oval(cx,y,rx,rx*1.35,color) +
      (rx >= 2.4 ? oval(cx-.55,y-1,rx*.3,rx*.32,'#fff') : ''));
    return group('gaze', eye(x) + eye(x+distance));
  }

  // Felt appliqué: cut edge, inset fabric, and a few large running stitches.
  function puppet(i) {
    const stitch = (d,c=ivory) => detail(`<path d="${d}" fill="none" stroke="${c}" stroke-width="1.5" stroke-dasharray="2.4 3.5"/>`);
    const nose = (x,y,w) => p(`M${x-w} ${y}q0 -3 ${w} -3t${w} 3q-1 4 -${w} 5q-4 -1 -${w} -5Z`,ink,ink,1);
    const foot = c => p('M24 66Q20 73 19 80Q39 87 65 80Q62 70 54 66Z',c)+stitch('M24 78Q41 83 60 78');
    const antlers = line('M29 33Q20 22 22 7M22 20Q13 18 11 11M24 27Q10 27 7 20M54 30Q66 19 63 5M64 19Q74 16 76 10M61 25Q73 27 80 20',ink,7)+
      line('M29 33Q20 22 22 7M22 20Q13 18 11 11M24 27Q10 27 7 20M54 30Q66 19 63 5M64 19Q74 16 76 10M61 25Q73 27 80 20','#b6c4bd',4.7);
    switch (i) {
      case 0: return antlers+foot(indigo)+
        p('M24 37Q10 28 6 34Q7 47 21 48Q19 62 29 67Q32 76 47 76Q64 76 65 64Q68 56 63 45Q78 44 81 32Q72 27 59 36Q52 22 40 26Q30 25 24 37Z','#91aaa6')+
        p('M26 59Q28 49 43 51Q60 49 64 59Q69 73 51 75Q30 77 26 66Z','#d2d8c9')+
        stitch('M29 62Q28 53 43 54Q60 52 62 62')+eyes(32,46,22)+oval(37,59,2.8,2.2,ink)+oval(53,58,2.8,2.2,ink)+smile(42,67)+
        flick(p('M39 26L34 18Q40 16 45 22L48 16Q54 16 51 23L48 28Z',mint))+flat('M35 76L42 79L35 82L29 79Z',ivory);
      case 1: return foot(teal)+
        p('M22 43Q4 14 12 10Q21 5 34 35Q34 7 45 4Q55 5 48 36Q60 37 64 47Q72 56 63 66Q56 76 38 76Q15 77 14 62Q11 52 22 43Z',mint)+
        flat('M24 37Q12 20 14 16Q18 12 29 36Z','#83adac')+flick(flat('M39 34Q39 15 45 10Q49 11 43 35Z','#83adac'))+
        p('M38 43Q46 35 55 42Q61 51 54 56Q43 60 38 54Z','#8eb5b1','none')+
        eyes(30,50,20)+nose(41,60,3.3)+smile(40,66)+stitch('M20 63Q23 72 36 72')+detail(line('M19 59L12 58M21 63L14 65','#688881',1.8));
      case 2: return foot(plum)+
        p('M20 38C4 32 11 21 18 22Q14 8 28 13Q36 2 45 12Q57 5 62 18Q73 17 72 31Q86 37 77 49Q83 61 69 63Q63 76 48 72Q35 81 22 73Q10 71 13 60Q1 51 11 44Z',lilac)+
        p('M26 37Q39 29 52 36Q66 39 65 53Q65 61 59 63Q54 74 40 70Q25 71 23 59Q17 50 26 37Z','#d8ccde')+
        flick(p('M21 35Q18 29 23 24Q21 16 30 18Q33 12 39 18Q48 13 50 22Q60 21 58 29Q57 36 49 34Q44 42 36 35Q27 42 21 35Z','#a292b8'))+
        eyes(34,46,20)+nose(46,57,5)+smile(44,65)+stitch('M19 46Q13 51 18 56M66 38Q73 41 72 47M28 66Q33 71 39 68');
      case 3: return foot(plum)+
        p('M28 48Q21 32 5 28Q2 45 5 64Q12 54 19 65Q22 58 29 65L58 64Q65 53 71 62Q75 52 84 57Q85 36 79 24Q65 31 59 46Z','#82779e')+
        stitch('M8 35L12 51M79 31L74 49')+
        p('M23 44Q14 29 22 13Q32 16 38 30Q45 26 53 30Q59 17 70 13Q75 30 63 43Q72 59 61 68Q47 81 29 70Q15 63 23 44Z',lilac)+
        flat('M24 21Q21 31 28 38L33 32Z','#9587aa')+flick(flat('M65 21L56 33L61 37Q68 31 65 21Z','#9587aa'))+
        eyes(34,48,20,3)+nose(44,57,3.5)+smile(41,63,8)+flat('M43 65L45 69L47 65Z',ivory)+stitch('M27 60Q29 67 36 68');
      case 4: return foot(teal)+
        p('M19 39Q10 28 19 20Q26 17 31 28Q40 20 49 25Q51 12 61 15Q72 18 65 32Q70 38 69 45Q69 52 78 57Q86 63 78 69Q66 78 55 65Q48 77 31 74Q11 72 12 57Q12 45 19 39Z','#a9c7c3')+
        flat('M50 26Q57 22 62 31L65 39Q57 50 60 59L64 68Q56 66 55 62L48 70Q42 63 43 50Q42 35 50 26Z','#758a9a')+
        eyes(33,45,21,2.6)+flick(p('M73 56Q84 58 80 66Q77 71 70 68L69 64Q74 64 73 56Z',indigo))+
        smile(43,62)+stitch('M16 55Q15 68 29 69M53 31Q46 43 48 56');
      default: return foot(indigo)+
        p('M17 39Q9 28 18 20Q26 16 33 28Q43 23 53 28Q61 16 69 21Q78 29 69 42Q74 49 70 56L74 61L66 62Q64 73 47 78Q29 76 22 68L12 65L16 60Q9 48 17 39Z','#bac7d1')+
        flat('M18 38Q22 30 29 30Q22 44 42 62L37 69Q17 59 18 38ZM58 31Q67 30 69 41Q72 52 52 67L47 62Q62 45 58 31Z','#536476')+
        eyes(28,46,31,3,ivory)+p('M34 59Q42 51 50 57Q57 63 48 69Q37 73 31 66Z','#dce0d7','none')+
        nose(43,62,5)+smile(40,70)+stitch('M18 52Q24 60 31 62')+flick(flat('M32 29Q32 22 39 20L38 26L44 22L45 28Z',ivory));
    }
  }
  function smile(x,y,w = 6) {
    return group('lips', p(`M${x} ${y}q${w*.45} 2 ${w} -1q${-w*.37} 5 ${-w} 1Z`,ink,ink,1.25));
  }

  // Tide-pool animals use fluid contours, a pale underside and a dark iris inside a pale eye.
  function seaEye(x,y,r) {
    return group('lid',oval(x,y,r,r*1.08,ivory,ink,1.6)+
      group('gaze',oval(x+1,y+.3,r*.55,r*.72,ink)+oval(x,y-1,r*.18,r*.2,'#fff')));
  }
  function tide(i) {
    switch (i) {
      case 0: return p('M21 51Q16 44 17 34Q17 13 39 10Q62 7 69 28Q73 40 64 50Q67 60 74 53Q80 44 83 50Q86 64 74 68Q66 71 58 64Q60 72 66 73Q71 74 67 79Q55 85 46 70Q43 84 33 81Q26 79 31 75Q37 70 36 64Q26 75 15 70Q3 65 6 53Q9 45 13 53Q16 62 22 58Q26 55 21 51Z','#92a5d5')+
        flat('M23 32Q25 17 40 15Q57 13 63 28Q52 21 42 27Q32 34 23 32Z','#b6c9e4')+
        flat('M8 57Q13 67 24 62Q30 60 33 54Q32 66 20 68Q10 68 8 57ZM61 58Q69 64 79 54Q76 68 66 64Z','#cbcae3')+
        seaEye(33,42,6)+seaEye(53,40,6)+smile(41,51,7)+
        flick(p('M34 18Q30 11 32 5Q40 7 42 12Q46 4 52 5Q50 14 42 18Z',mint))+
        detail(oval(23,43,2,1.4,lilac)+oval(61,41,2,1.4,lilac)+oval(22,64,2,1.2,ivory)+oval(72,61,2,1.3,ivory));
      case 1: return p('M13 60Q11 51 22 44Q17 28 24 25Q30 24 34 36Q29 16 36 14Q43 14 46 31Q43 11 51 13Q57 14 55 32Q62 16 67 22Q71 27 63 41Q74 32 77 39Q80 45 68 56Q63 70 43 73Q24 77 10 72Q3 67 13 60Z','#97bcb1')+
        p('M9 63Q17 55 29 57Q40 56 47 48Q51 44 53 49Q55 59 66 56Q57 70 40 72Q19 77 9 71Q3 68 9 63Z','#c8dfc4')+
        flick(p('M16 52Q11 43 12 34Q15 29 19 34L23 49ZM27 49Q24 36 28 31Q34 27 34 35L33 47Z',lilac))+
        seaEye(19,57,4.4)+seaEye(32,54,4.8)+smile(20,65)+detail(line('M39 23L42 34M52 21L51 34M63 27L59 37','#dce8cd',2.4));
      case 2: return p('M48 49Q52 66 66 69Q81 74 76 81Q73 85 73 80Q75 76 64 74Q44 70 36 54Z',indigo)+
        p('M7 51Q15 37 26 32Q34 27 36 20Q38 14 44 21Q48 13 53 19L56 25Q73 28 83 43Q86 47 79 47Q64 44 58 52Q52 67 42 67Q30 63 22 55Q17 51 9 56Q3 58 7 51Z','#85b8ce')+
        flat('M9 51Q23 39 33 49Q42 61 50 54Q57 45 66 43Q74 41 81 44Q66 43 59 50Q49 70 38 62Q27 56 22 51Q18 48 9 54Z','#d1e3dc')+
        seaEye(36,35,5)+seaEye(51,33,5)+smile(42,42)+
        flick(flat('M39 20Q36 15 39 12Q43 12 45 20Z',mint))+detail(line('M20 43L26 39M61 35L67 37','#b9d9df',2.6));
      case 3: return p('M32 41Q20 38 19 46L25 48Q15 48 17 55L27 57Q20 62 24 65L35 59Z','#b6c3e0')+
        p('M34 25Q34 19 30 16Q30 12 37 14Q33 5 40 8L46 13Q49 5 54 8L53 16Q66 18 66 32L76 34Q82 35 78 41Q75 45 63 44Q56 49 49 45Q54 57 50 65Q45 74 51 75Q58 77 59 70Q59 65 55 67Q52 70 52 66Q54 59 61 62Q69 66 64 75Q57 86 43 80Q29 73 35 60Q38 54 33 48Q24 36 34 25Z','#a9b8d4')+
        flat('M42 48Q50 53 48 63Q43 76 51 78Q42 79 40 71Q38 66 42 61Q46 56 42 48Z','#dcdce7')+
        seaEye(53,28,6)+oval(74,37,1.5,1.4,ink)+smile(57,39)+
        flick(p('M35 20Q29 17 28 10Q35 11 40 16Z',mint))+detail(line('M34 35L37 33M35 40L38 38M40 58L44 59',ivory,2.3));
      case 4: return p('M24 47Q18 32 29 22Q42 10 58 19Q74 25 69 43Q67 53 57 60Q64 63 71 58Q77 54 78 59Q78 65 69 68Q80 65 80 71Q78 78 62 77Q48 81 34 75Q15 76 9 69Q5 64 13 62Q21 61 24 47Z','#acbdc9')+
        flat('M21 60Q28 55 31 45Q40 40 51 47Q63 50 62 40Q66 52 54 61Q51 67 59 72Q40 81 26 69L16 67Z','#dbe1d8')+
        seaEye(40,34,5)+seaEye(58,32,4.7)+p('M46 41Q50 38 56 39Q58 40 53 44Q50 46 46 41Z',ink)+smile(47,48)+
        flick(p('M36 58Q27 59 24 65Q22 70 28 69Q39 67 45 60Z',blue))+
        detail(line('M41 43L33 42M41 46L34 48M59 41L67 39M59 44L67 44','#627b82',1.6));
      default: return p('M24 41Q21 50 26 59Q30 66 24 72Q20 76 24 78Q36 76 35 63Q33 50 38 47L44 46Q39 55 43 64Q48 74 41 80Q38 84 44 83Q56 79 52 65Q48 55 55 49Q53 58 61 65Q67 71 61 76Q59 80 64 79Q75 74 70 65Q61 54 66 44Z','#99a7c9')+
        p('M10 45Q11 26 26 16Q40 6 55 13Q71 17 78 36Q82 46 73 49Q65 48 62 52Q54 57 46 52Q36 59 29 53Q21 57 17 52Q8 53 10 45Z','#c4b7d7')+
        flat('M14 40Q19 21 38 15Q50 12 56 17Q36 16 27 29Q22 36 14 40Z','#e0d7e5')+
        p('M12 46Q23 40 30 46Q38 39 47 46Q55 40 63 45Q69 40 77 42Q78 51 67 48Q62 57 53 51Q44 58 37 52Q28 59 21 51Q13 55 12 46Z','#a39cbe',ink,1.5)+
        seaEye(35,34,5)+seaEye(52,32,5)+smile(42,40,5)+flick(flat('M57 17Q64 17 67 23Q60 23 57 17Z',mint));
    }
  }

  // The three open arcs use the logo's break angles. The fourth stroke serves each object.
  function dial(x,y,r,c,tail) {
    return `<g transform="translate(${x} ${y}) scale(${r/20}) translate(-32 -32)">`+
      line('M36.16 51.56A20 20 0 0 1 13.21 38.84M12.05 30.6A20 20 0 0 1 30.6 12.05M38.84 13.21A20 20 0 0 1 51.56 36.16',c,5.5)+
      flick(line('M38.36 38.36L51.8 51.8',tail,5.5))+'</g>';
  }
  function workshop(i) {
    const shoe = (x,y,c) => p(`M${x} ${y}q-3 3 -4 7q4 4 13 0l-1 -8Z`,c);
    switch (i) {
      case 0: return p('M34 68L50 49L33 29L39 24L61 48Q63 51 60 54L46 70Z',blue)+
        p('M18 73Q26 66 41 66Q55 66 63 73L65 79Q43 85 15 79Z',indigo)+
        oval(55,51,7,7,mint,ink)+dial(55,51,4,indigo,ink)+
        p('M22 50Q13 42 18 25L15 20Q13 14 21 10Q27 6 31 12L33 15Q48 12 57 24L65 33Z',blue)+
        p('M19 46Q34 32 61 29Q68 29 67 34Q55 47 27 52Q20 53 18 50Z',ivory)+
        eyes(31,31,16,2.8)+smile(39,38)+flick(line('M62 39V56',ink,2.8)+oval(62,57,2.5,4,mint,ink,1.3))+
        detail(line('M20 73Q38 77 59 72','#8f9fc0',1.5));
      case 1: return shoe(23,71,teal)+shoe(60,71,teal)+
        p('M11 51Q9 23 31 18Q55 12 61 37L60 49L69 46L76 36L81 38L80 64Q78 73 67 73L24 74Q10 73 11 62Z','#88beb6')+
        oval(36,39,16,16,'#dee8da',ink)+dial(36,39,11,teal,ink)+oval(36,39,4,4,'#778b96')+
        p('M53 44L67 44L75 33L80 36L77 48L60 53Z',ivory)+eyes(29,62,18,2.4)+smile(35,68)+
        detail(line('M69 46L73 46M74 41L77 42',indigo,1.4));
      case 2: return shoe(22,68,plum)+shoe(59,68,plum)+
        line('M40 16V10M33 9H49',ink,4)+
        p('M10 33Q4 24 15 17Q24 12 29 21Z',lilac)+p('M57 19Q64 10 75 19Q84 26 77 33Z',lilac)+
        oval(44,47,30,30,lilac,ink)+oval(44,47,24,24,'#e6e3ec',ink,1.8)+
        dial(44,47,19,plum,indigo)+eyes(35,44,15,2.6)+smile(38,53)+detail(line('M44 31V33M27 47H29M45 62V64','#978daa',1.6));
      case 3: return p('M16 48Q10 46 9 38Q5 30 8 26Q12 23 14 30L16 36L19 33Q24 33 21 39L23 47Z',indigo)+
        p('M26 34Q30 27 38 27H56Q64 27 66 38L76 63Q83 78 68 79H20Q7 78 12 66Z','#8cb3cb')+
        p('M17 26Q21 11 44 11Q71 10 76 24L76 31Q74 37 62 35Q57 33 59 27Q44 21 30 27Q32 33 27 36Q18 40 13 34Z',indigo)+
        oval(45,60,15,13,'#c9dce4',ink,1.8)+dial(45,60,9,indigo,teal)+eyes(34,39,20,2.3)+smile(42,44)+
        detail(line('M19 72H28M60 72H68','#637f98',1.5));
      case 4: return shoe(24,69,plum)+shoe(56,69,plum)+
        p('M10 36Q10 29 17 28L28 27L32 17Q34 14 39 15L53 15Q57 15 60 26H69Q77 26 78 34V65Q76 73 67 73H21Q11 73 10 66Z','#9d9eb9')+
        p('M11 40H76V63Q75 70 67 70H22Q12 70 12 64Z','#78849f','none')+
        oval(47,52,18,18,ivory,ink)+oval(47,52,13,13,'#8296ad')+dial(47,52,10,'#d6dedf',ink)+
        p('M17 34Q17 31 20 31H29Q32 31 32 34V36H17Z',mint)+eyes(36,28,14,2.2)+smile(41,34,5)+
        detail(line('M17 48V62M21 48V62','#bcc9d1',1.5));
      default: return shoe(29,71,teal)+shoe(56,71,teal)+
        p('M53 36Q59 13 74 17Q88 21 77 41L66 52L59 47Q76 34 75 26Q70 16 62 39Z','#a3c5af')+
        p('M28 46L13 34L10 29L5 33L9 43L27 63Q31 75 47 75Q69 76 70 61L65 37Q48 28 29 38Z','#abc9b8')+
        p('M26 35Q34 25 50 27Q65 27 68 35Q54 43 26 38Z','#d8e5d9')+
        oval(45,27,4.5,4.5,teal,ink)+dial(57,60,7,teal,indigo)+eyes(35,48,17,2.8)+smile(39,57)+
        flick(p('M4 31Q2 28 6 25L12 22Q16 22 17 27L11 35Z',mint))+detail(line('M6 28L8 27M10 25L12 24',teal,1.3));
    }
  }

  // Profiles share a jaw and a jacket block. Hair, collars and instruments are cut separately.
  function musician(i) {
    const skins = ['#debbac','#be968c','#e5c8b2','#a98275','#e5c6b8','#bf9787'];
    const coats = [indigo,teal,plum,'#789cae','#768d84','#7682b0'];
    const skin = skins[i], coat = coats[i];
    const hair = ['#e0ded7','#424c5b','#696072','#46414c','#8896a3','#494454'][i];
    const back = [
      'M15 43Q7 33 17 23Q12 11 28 13Q32 2 48 8Q62 2 63 17Q76 18 66 37L58 51Z',
      'M14 45Q7 33 14 24Q9 15 23 15Q27 3 37 10Q50 0 54 13Q67 10 65 25Q74 37 59 51Z',
      'M14 46Q4 48 6 57Q12 69 22 60L59 50Q74 41 66 22Q54 3 30 11Q12 13 14 46Z',
      'M16 39Q12 21 25 17Q34 9 45 14Q55 8 59 20Q70 23 61 46Z',
      'M15 45Q13 20 29 14Q49 3 62 24Q73 39 62 58L15 60Z',
      'M14 42Q5 31 15 24Q13 12 26 14Q31 5 44 12Q52 6 60 16Q69 16 66 31L59 51Z'
    ][i];
    const fringe = [
      'M15 37Q11 23 23 21Q22 9 36 12Q43 3 53 11Q60 7 63 13Q61 23 51 26L53 18Q44 29 33 28L36 21Q29 33 20 31L20 39Z',
      'M14 32Q8 23 18 22Q13 13 25 15Q29 5 39 12Q50 4 54 16Q65 14 64 24Q59 32 52 27Q43 34 39 25Q29 32 25 26L20 38Z',
      'M15 36Q10 18 28 13Q51 5 60 21Q45 26 33 20Q31 32 21 33L19 44Z',
      'M15 34Q11 18 30 15Q49 5 60 22L61 30Q48 31 38 21Q32 30 20 30L20 39Z',
      'M14 42Q12 17 30 12Q53 6 63 29L57 33L52 22L50 31L43 31L39 21L37 32L24 32L22 45Z',
      'M14 39Q9 26 20 18Q33 9 54 16Q69 15 66 24Q57 34 44 26Q35 34 29 26Q26 34 20 33L20 41Z'
    ][i];
    const face = p('M17 33Q18 20 37 19Q55 17 60 29L61 36Q68 41 62 45L59 46Q55 57 41 58Q26 58 22 48Q13 49 14 41Q14 37 18 38Z', skin);
    const jacket = p('M19 61Q25 55 35 55L46 54Q58 54 64 62L70 77Q61 83 41 83Q22 83 13 77Z',coat);
    const collar = i===0 ? p('M29 56L38 59L46 55L41 75Z',ivory) +
      p('M31 58L37 60L43 57L43 63L37 62L32 65Z',ink) :
      p('M27 57L36 63L42 58L48 55L43 66L36 64L31 68Z',ivory,ink,1.5);
    const glasses = i===1 ? oval(36,37,7,6,'none',ink,2)+oval(53,36,7,6,'none',ink,2)+line('M43 36Q45 34 46 36M19 34L29 36') : '';
    const hand = (x,y) => oval(x,y,4,4.3,skin,ink,1.7);
    const instruments = [
      () => flick(line('M61 58L81 38',ink,5)+line('M61 58L81 38',ivory,2.6)+p('M48 70Q53 68 57 60L64 62Q61 75 54 78Z',coat)+hand(61,59)) +
        p('M16 70Q9 70 6 63Q5 59 9 61L13 65Q11 57 15 60L21 67Z',skin),
      () => p('M48 50Q52 44 59 48Q65 45 68 50Q72 55 65 61Q60 65 67 68Q76 73 71 81Q65 88 53 84Q40 85 39 77Q38 71 46 66Q52 62 46 58Q43 55 48 50Z','#9fc6b7')+
        p('M54 69L62 27L66 28L60 69Z',indigo)+oval(65,25,3.8,5.8,mint,ink)+
        line('M60 33L64 34M62 30L67 31',ink,2.6)+p('M53 77L59 78L57 83L53 82Z',indigo,ink,1)+
        detail(line('M51 63q3 -1 0 4t-1 4M62 62q3 -1 0 4t-1 4',teal,1.6)+line('M55 77L64 30',ivory,.9))+
        flick(line('M25 63L75 73',ink,3.6)+line('M25 62L75 72',ivory,1.4)+hand(33,64)),
      () => p('M37 59Q33 50 42 49Q48 47 52 52Q53 58 59 54Q67 52 69 58Q71 67 61 68Q59 63 54 67Q42 74 36 68Q31 63 37 59Z','#9ebba5')+
        p('M48 60L76 45L80 48L51 63Z',indigo)+oval(78,45,5,3,mint,ink)+detail(line('M41 65L47 62M56 57L74 48',ivory,1.2))+
        flick(line('M31 79L64 39',ink,3.8)+line('M32 79L64 40',ivory,1.5)+hand(36,72)),
      () => p('M19 10Q30 5 41 12Q54 10 59 19L69 23Q65 29 49 26L27 20L16 24Q12 16 19 10Z',blue)+
        flick(line('M47 49L80 57',ink,6)+line('M47 49L80 57',mint,3.5)+hand(59,54)+hand(72,57))+
        detail(line('M65 51L64 55M77 54L76 57',ivory,1.5)),
      () => p('M43 76Q60 65 67 35Q69 29 73 32Q78 35 77 42L73 78Q64 84 48 84Z',mint)+
        p('M52 75Q66 65 69 45L68 74Z','#546f75')+detail(line('M60 69V75M64 61V75M67 53V74',ivory,1.2))+
        flick(hand(54,68)+line('M52 66L57 63',skin,2.8)),
      () => p('M46 62Q52 59 52 67L52 71Q52 77 58 76Q65 75 61 67L55 55Q51 44 59 40L77 35Q76 47 64 52Q62 54 66 61Q79 80 62 83Q45 86 44 73Z','#a6c4d3')+
        p('M55 39Q63 31 78 30Q84 31 78 37Q67 44 58 44Z',ivory)+
        p('M46 66L45 61Q45 56 48 56L50 65L53 64L50 54Q50 51 53 52L58 66Q57 72 51 73Z',blue,ink,1.5)+flick(hand(57,68))+
        line('M46 62Q44 56 49 51',ivory,2.8)
    ];
    return p(back,hair)+jacket+collar+face+p(fringe,hair)+eyes(36,37,16,2.35)+
      detail(line('M31 31Q34 29 38 30M50 30L55 30','#5c535b',1.7)+line('M46 38L47 42L45 43','#846e6a',1.5))+
      smile(42,48)+glasses+instruments[i]();
  }

  const concepts = [
    {id:'ensemble',name:'室内乐团',en:'Camera Ensemble',art:musician,cover:'#d5dfeb',coverInk:'#35445d',sample:[1,0,4],
      desc:'从四重奏出发。指挥举起 Q 的斜棒，声部由发型、持琴姿势和乐器外轮廓辨认。',
      names:['指挥','大提琴','小提琴','长笛','竖琴','大号'],
      rest:'弦乐再添中提琴、低音提琴。木管加入单簧管、双簧管、巴松。铜管加入圆号、长号、小号。键盘与打击乐加入手风琴、手鼓、马林巴。'},
    {id:'seasons',name:'四季布偶剧',en:'Four Seasons Theatre',art:puppet,cover:'#d6e2d8',coverInk:'#354e4a',sample:[1,0,3],
      desc:'四季各有四位布偶演员。鹿角团长领场，角色用毛毡剪影、拼布和疏针脚区分。',
      names:['林鹿团长','春芽兔','夏绣球犬','秋夜蝠','夏雨貘','冬霜獾'],
      rest:'春班补花栗鼠、羊羔、蝴蝶。夏班补青蛙、蜻蜓。秋班补松鼠、刺猬、狐狸。冬班补雪豹、海豹、北极熊。每班四位，林鹿团长单列。'},
    {id:'workshop',name:'开环工坊',en:'Open Loop Works',art:workshop,cover:'#dfdbea',coverInk:'#4b455c',sample:[1,0,3],
      desc:'把 Q 的三段圆弧和 45° 斜棒装进日用品。圆弧成为卷芯、表盘和镜头，斜棒成为各自的小机关。',
      names:['领班台灯','胶带座','双铃钟','拨盘电话','取景相机','细嘴水壶'],
      rest:'再画唱机、卷尺、轮式裁刀、手摇卷笔刀、缝纫机、磁带机、落地扇、线轴、节拍器、地球仪和圆规。让每个圆环承担一种真实功能。'},
    {id:'tidepool',name:'潮池来客',en:'Tide Pool Society',art:tide,cover:'#d4e2e5',coverInk:'#34515a',sample:[2,0,3],
      desc:'一座潮池里的小队。触腕、翼鳍和卷尾构成轮廓，乳白眼圈与浅色腹面把不同物种画成一家。',
      names:['冠腕队长','海蛞蝓','蝠鲼','海马','港海豹','月水母'],
      rest:'可加入螃蟹、龙虾、寄居蟹、海星、扇贝、海胆、比目鱼、河豚、旗鱼、海象和锤头鲨。缩小时优先保留钳、棘、壳扇或头型。'}
  ];
  const roles = ['负责人','研发','调研','写作','设计','运营'];
  const avatar = (c,i,size) => `<svg class="avatar s${size}" width="${size}" height="${size}" viewBox="0 0 88 88" aria-hidden="true" focusable="false" stroke-linecap="round" stroke-linejoin="round">${c.art(i)}</svg>`;
  const choices = document.getElementById('choices'), panel = document.getElementById('detail');
  let chosen = '';
  try { chosen = localStorage.getItem('quattro-avatar-concept') || ''; } catch {}
  let typing = false;
  function board(c,dark) {
    const matrix = [88,28,20].map(size => `<tr><th scope="row"><span>${size}</span> px</th>${c.names.map((_,i)=>
      `<td>${avatar(c,i,size)}</td>`).join('')}</tr>`).join('');
    return `<article class="board ${dark?'graphite':'paper'}"><div class="board-title"><h3>${dark?'石墨':'纸白'}</h3><code>${dark?'#222222':'#F5F5F5'}</code></div>
      <div class="matrix-scroll"><table><thead><tr><th scope="col">尺寸</th>${c.names.map((n,i)=>`<th scope="col">${n}<small>${roles[i]}</small></th>`).join('')}</tr></thead>
      <tbody>${matrix}</tbody></table></div>
      <div class="contexts"><div><h4>群聊</h4><div class="message">${avatar(c,0,28)}<div><strong>${c.names[0]}</strong><p>初稿到了，我们一起过一遍。</p></div></div>
      <div class="presence">${avatar(c,2,20)}<span data-presence></span></div></div>
      <div><h4>任务</h4><div class="task-head"><strong>整理用户访谈</strong><span>#024</span></div><div class="task-owner">${avatar(c,2,20)} ${c.names[2]}<i></i> 进行中</div></div></div></article>`;
  }
  function updateMotion(c) {
    panel.classList.toggle('typing', typing);
    const button = panel.querySelector('[data-motion]');
    button.setAttribute('aria-pressed', String(typing));
    button.textContent = typing ? '停止输入' : '模拟输入';
    panel.querySelectorAll('[data-presence]').forEach(n => n.textContent = c.names[2]+(typing?' 正在输入…':' 在线'));
  }
  function show() {
    const c = concepts.find(x => '#'+x.id === location.hash) || concepts[0];
    typing = false;
    choices.innerHTML = concepts.map(item =>
      `<a class="choice" href="#${item.id}" aria-current="${c===item}" style="--cover:${item.cover};--cover-ink:${item.coverInk}">
      <span class="cover">${item.sample.map((n,k)=>avatar(item,n,k===1?68:49)).join('')}</span>
      <span class="choice-info"><b>${item.name}</b><small lang="en">${item.en}</small><span class="saved" title="已选定">${chosen===item.id?'✓':''}</span></span></a>`).join('');
    panel.innerHTML = `<div class="detail-head"><div><h2 id="concept-name">${c.name}</h2><p>${c.desc}</p></div><div class="actions"><button data-motion aria-pressed="false">模拟输入</button><button data-pick aria-pressed="${chosen===c.id}">${chosen===c.id?'✓ 已选定':'选定此方案'}</button></div></div>
      <p class="hint">悬停头像可看表情，模拟输入可看连续动作。</p>${board(c,true)}${board(c,false)}
      <details><summary>扩展至 16 位成员 + 负责人</summary><p>${c.rest}</p></details>`;
    panel.querySelector('[data-motion]').onclick = () => { typing = !typing; updateMotion(c); };
    panel.querySelector('[data-pick]').onclick = e => {
      chosen = c.id;
      try { localStorage.setItem('quattro-avatar-concept', chosen); } catch {}
      choices.querySelectorAll('.saved').forEach((n,i)=> n.textContent = concepts[i]===c?'✓':'');
      e.currentTarget.textContent = '✓ 已选定';
      e.currentTarget.setAttribute('aria-pressed','true');
    };
    updateMotion(c);
  }
  window.addEventListener('hashchange', () => {
    const navFocused = choices.contains(document.activeElement);
    show();
    if (navFocused) choices.querySelector('[aria-current="true"]').focus({preventScroll:true});
  });
  show();
})();
