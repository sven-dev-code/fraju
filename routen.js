// Boulderrouten: Geometrie und Darstellung über dem Foto.
// Punkte liegen als Anteile von Breite und Höhe (0 bis 1) vor und passen so zu jeder Bildgröße.
// route = { id, name, grad, art: 'linie' | 'punkte', zuege: [[[x, y], …], …] }
const NS = 'http://www.w3.org/2000/svg';
const FARBEN = ['#ffd400', '#00c2ff', '#ff5a36', '#7dff5a', '#ff6ad5', '#ffffff'];
export const farbe = i => FARBEN[i % FARBEN.length];
export const GRADE = ['3', '4', '4+', '5', '5+', ...[6, 7, 8].flatMap(z => ['A', 'A+', 'B', 'B+', 'C', 'C+'].map(b => z + b)), '9A'];

const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };

// Weiche Kurve durch alle Punkte (Catmull-Rom als Bézier)
function pfad(p) {
  const f = v => v.toFixed(1);
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] || p[i], b = p[i], c = p[i + 1], e = p[i + 2] || c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}

// Zeichnet Routen in ein SVG, das genau über dem Bild liegt. liste: [{ route, nr, aus }], nr ab 0, aus = ausgegraut und hinter den anderen
// zoom: Im vergrößerten Bild bleiben Linien und Punkte auf dem Bildschirm gleich groß und verdecken weniger
export function zeichne(svg, bild, liste, zoom = 1) {
  const B = bild.naturalWidth || 1, H = bild.naturalHeight || 1, m = Math.max(B, H) / 100 / zoom;
  svg.setAttribute('viewBox', `0 0 ${B} ${H}`);
  svg.replaceChildren(...[...liste].sort((a, b) => !!b.aus - !!a.aus).map(({ route, nr, aus }) => {
    const g = el('g', { ...(aus && { opacity: .5 }), fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }), c = aus ? '#b9bfbb' : farbe(nr);
    const zuege = route.zuege.map(z => z.map(([x, y]) => [x * B, y * H]));
    for (const [s, w] of [['#000000b0', 1.5], [c, .8]])
      for (const z of zuege) if (z.length > 1) g.append(el('path', { d: pfad(z), stroke: s, 'stroke-width': w * m }));
    if (route.art === 'punkte') for (const [x, y] of zuege[0] || []) g.append(el('circle', { cx: x, cy: y, r: 1.1 * m, fill: c, stroke: '#000', 'stroke-width': .3 * m }));
    const start = zuege[0]?.[0];
    if (start) {
      const t = el('text', { x: start[0], y: start[1], 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 3 * m, 'font-weight': 700, 'font-family': 'system-ui,sans-serif', fill: '#000' });
      t.textContent = nr + 1;
      g.append(el('circle', { cx: start[0], cy: start[1], r: 2.3 * m, fill: c, stroke: '#000', 'stroke-width': .35 * m }), t);
    }
    return g;
  }));
}

// Entfernt überflüssige Punkte einer Freihandlinie (Douglas-Peucker)
function glaette(p, tol) {
  if (p.length < 3) return p;
  const [a, b] = [p[0], p.at(-1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  let max = 0, k = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const d = l ? Math.abs(dy * (p[i][0] - a[0]) - dx * (p[i][1] - a[1])) / l : Math.hypot(p[i][0] - a[0], p[i][1] - a[1]);
    if (d > max) { max = d; k = i; }
  }
  return max > tol ? [...glaette(p.slice(0, k + 1), tol).slice(0, -1), ...glaette(p.slice(k), tol)] : [a, b];
}

// Eingabe mit Finger, Stift oder Maus. hole() liefert { art, linie: Züge, punkte: Punkte }
// Ein Finger zeichnet, zwei Finger zoomen und verschieben. Am Computer zoomt das Mausrad, die rechte Maustaste verschiebt.
export const ZOOM_MAX = 8;
export function zeichenflaeche(svg, bild, hole, geaendert) {
  let zug = null, griff = -1, neu = false, vorher = null, finger = null, weg = 0, letzter = null, zoomt = null;
  const zeiger = new Map(), sicht = { k: 1, x: 0, y: 0 };
  const ort = e => { const r = svg.getBoundingClientRect(), k = v => Math.min(1, Math.max(0, v)); return [k((e.clientX - r.left) / r.width), k((e.clientY - r.top) / r.height)]; };
  const px = (a, b) => { const r = svg.getBoundingClientRect(); return Math.hypot((a[0] - b[0]) * r.width, (a[1] - b[1]) * r.height); };

  // Setzt den Ausschnitt. Das Bild füllt den Rahmen immer ganz aus.
  function setze(k, x, y) {
    const r = svg.parentElement.getBoundingClientRect();
    sicht.k = Math.min(ZOOM_MAX, Math.max(1, k));
    sicht.x = Math.min(0, Math.max(r.width * (1 - sicht.k), x)); sicht.y = Math.min(0, Math.max(r.height * (1 - sicht.k), y));
    for (const e of [bild, svg]) e.style.transform = sicht.k === 1 ? '' : `translate(${sicht.x}px,${sicht.y}px) scale(${sicht.k})`;
    geaendert();
  }
  // Zoomt so, dass die Stelle unter (cx, cy) stehen bleibt. Ohne Angabe ist das die Mitte des Rahmens.
  function zoome(k, cx, cy) {
    const r = svg.parentElement.getBoundingClientRect(), mx = (cx ?? r.left + r.width / 2) - r.left, my = (cy ?? r.top + r.height / 2) - r.top;
    const n = Math.min(ZOOM_MAX, Math.max(1, k)), f = n / sicht.k;
    setze(n, mx - (mx - sicht.x) * f, my - (my - sicht.y) * f);
  }
  const paar = () => { const [a, b] = [...zeiger.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }; };
  // Der erste Finger hat schon gezeichnet, bevor der zweite dazukam: das war nicht gemeint
  function verwerfe() {
    const z = hole();
    if (zug) z.linie.splice(z.linie.indexOf(zug), 1);
    else if (griff >= 0) { if (neu) z.punkte.splice(griff, 1); else z.punkte[griff] = vorher; }
    finger = zug = null; griff = -1;
  }
  svg.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2)) {
      if (finger !== null || zoomt) return;
      e.preventDefault(); svg.setPointerCapture(e.pointerId); zoomt = { maus: e.pointerId, x: e.clientX - sicht.x, y: e.clientY - sicht.y }; return;
    }
    if (e.button || zoomt?.maus !== undefined) return;
    e.preventDefault();
    if (finger !== null && weg > 30) return;      // mitten im Strich: Handballen oder zweiter Finger zählt nicht
    zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY }); svg.setPointerCapture(e.pointerId);
    if (zeiger.size === 2) { verwerfe(); const p = paar(); zoomt = { ...p, k: sicht.k, sx: sicht.x, sy: sicht.y }; geaendert(); return; }
    if (zeiger.size > 2 || zoomt) return;
    finger = e.pointerId; weg = 0; letzter = [e.clientX, e.clientY];
    const z = hole(), p = ort(e);
    if (z.art === 'linie') { zug = [p]; z.linie.push(zug); }
    else {
      griff = z.punkte.reduce((n, q, i) => px(p, q) < 20 && (n < 0 || px(p, q) < px(p, z.punkte[n])) ? i : n, -1);
      neu = griff < 0; if (neu) griff = z.punkte.push(p) - 1; else vorher = z.punkte[griff];
    }
    geaendert();
  });
  svg.addEventListener('pointermove', e => {
    if (zoomt?.maus === e.pointerId) return setze(sicht.k, e.clientX - zoomt.x, e.clientY - zoomt.y);
    if (zeiger.has(e.pointerId)) zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (zoomt && zeiger.size === 2 && zoomt.d) {
      const r = svg.parentElement.getBoundingClientRect(), p = paar(), k = Math.min(ZOOM_MAX, Math.max(1, zoomt.k * p.d / zoomt.d)), f = k / zoomt.k;
      return setze(k, p.x - r.left - (zoomt.x - r.left - zoomt.sx) * f, p.y - r.top - (zoomt.y - r.top - zoomt.sy) * f);
    }
    if (e.pointerId !== finger) return;
    weg += Math.hypot(e.clientX - letzter[0], e.clientY - letzter[1]); letzter = [e.clientX, e.clientY];
    const p = ort(e);
    if (zug) { if (px(p, zug.at(-1)) < 3) return; zug.push(p); } else hole().punkte[griff] = p;
    geaendert();
  });
  const ende = e => {
    if (zoomt?.maus === e.pointerId) { zoomt = null; return; }
    zeiger.delete(e.pointerId);
    // Nach dem Zoomen zeichnet der übrig gebliebene Finger nicht weiter
    if (zoomt) { if (zeiger.size) zoomt.d = 0; else zoomt = null; return; }
    if (e.pointerId !== finger) return;
    if (zug) {
      const l = hole().linie, i = l.indexOf(zug);
      if (zug.length < 2) l.splice(i, 1); else l[i] = glaette(zug, .003 / sicht.k);
    }
    finger = zug = null; griff = -1; geaendert();
  };
  svg.addEventListener('pointerup', ende); svg.addEventListener('pointercancel', ende);
  svg.addEventListener('contextmenu', e => e.preventDefault());
  svg.addEventListener('wheel', e => {
    if (e.deltaY > 0 && sicht.k === 1) return;      // ganz herausgezoomt: die Seite scrollt normal
    e.preventDefault(); if (finger === null) zoome(sicht.k * Math.exp(-Math.max(-150, Math.min(150, e.deltaY * (e.deltaMode ? 30 : 1))) * .003), e.clientX, e.clientY);
  }, { passive: false });
  return { sicht, zoome, ganz: () => { zeiger.clear(); finger = zug = zoomt = null; griff = -1; setze(1, 0, 0); } };
}
