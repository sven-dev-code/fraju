// Aussehen der Karte. Ohne "glyphs"-Adresse zeichnet MapLibre die Schrift
// mit den Schriften des Geräts, deshalb braucht die Karte dafür kein Netz.
const F = ['sans-serif'], FB = ['Roboto Bold'];
const k = (...a) => ['match', ['get', 'kind'], ...a];
const zoom = (...a) => ['interpolate', ['exponential', 1.5], ['zoom'], ...a];
const L = (id, type, layer, extra) => ({ id, type, source: 'genau', 'source-layer': layer, minzoom: 11, ...extra });
const kind = (...v) => ['in', ['get', 'kind'], ['literal', v]];
const text = (size, extra = {}) => ({ 'text-field': ['get', 'name'], 'text-font': F, 'text-size': size, 'text-max-width': 8, ...extra });
const halo = (color, w = 1.5) => ({ 'text-color': color, 'text-halo-color': '#ffffff', 'text-halo-width': w });

const ATTR = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps Foundation</a>';

// Ebenen der genauen Karte ab Zoom 11. Die in GROB genannten zeichnet auch die Bayern-Übersicht.
const GROB = ['flaeche', 'wald', 'wasser', 'bach', 'bahn', 'strasse-rand', 'strasse', 'ort'];
const genau = [
    L('flaeche', 'fill', 'green', { filter: ['!', kind('forest')], paint: { 'fill-color': k('farm', '#f1efdf', 'orchard', '#dfeac6', 'grass', '#e2eecb', 'scrub', '#d2e2b8', 'wet', '#d3e6dc', 'urban', '#e3e1de', 'industrial', '#dcd9de', 'quarry', '#d6d0c6', 'ice', '#eaf4fa', 'pitch', '#bfe0c1', '#e2eecb') } }),
    L('wald', 'fill', 'green', { filter: kind('forest'), paint: { 'fill-color': '#b9d6ab' } }),
    L('wasser', 'fill', 'water', { filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#8cc3e4' } }),
    L('bach', 'line', 'water', { filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#6fb2da', 'line-width': zoom(8, k('river', 1, 0.3), 16, k('river', 5, 2)) } }),
    L('felsflaeche', 'fill', 'rock', { filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#9c968c', 'fill-outline-color': '#5f5a52' } }),
    L('felskante', 'line', 'rock', { filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#5f5a52', 'line-width': zoom(12, 1.2, 17, 5) } }),
    L('pfad', 'line', 'road', { filter: kind('path', 'footway', 'steps', 'bridleway', 'cycleway'), minzoom: 12, paint: { 'line-color': '#9a5b2c', 'line-width': zoom(12, 0.7, 17, 2.5), 'line-dasharray': [3, 1.5] } }),
    L('feldweg', 'line', 'road', { filter: kind('track'), minzoom: 12, paint: { 'line-color': '#a98a5f', 'line-width': zoom(12, 0.6, 17, 4) } }),
    L('bahn', 'line', 'road', { filter: kind('rail'), paint: { 'line-color': '#77777d', 'line-width': zoom(9, 0.7, 16, 2.5), 'line-dasharray': [5, 2] } }),
    L('strasse-rand', 'line', 'road', { filter: ['!', kind('path', 'footway', 'steps', 'bridleway', 'cycleway', 'track', 'rail')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#a7a49d', 'line-width': zoom(7, k(['motorway', 'trunk'], 2, 0.8), 12, k(['motorway', 'trunk'], 6, ['primary', 'secondary'], 4.5, 'tertiary', 3.4, 1.5), 17, k(['motorway', 'trunk'], 22, ['primary', 'secondary'], 17, 'tertiary', 14, 'service', 7, 11)) } }),
    L('strasse', 'line', 'road', { filter: ['!', kind('path', 'footway', 'steps', 'bridleway', 'cycleway', 'track', 'rail')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': k(['motorway', 'trunk'], '#f0a35c', ['primary', 'secondary'], '#fbdc85', '#ffffff'), 'line-width': zoom(7, k(['motorway', 'trunk'], 1.2, 0.4), 12, k(['motorway', 'trunk'], 4.4, ['primary', 'secondary'], 3.2, 'tertiary', 2.2, 0.8), 17, k(['motorway', 'trunk'], 19, ['primary', 'secondary'], 14, 'tertiary', 11.5, 'service', 5, 9)) } }),
    L('strassenname', 'symbol', 'road', { filter: ['has', 'name'], minzoom: 14.5, layout: text(11, { 'symbol-placement': 'line' }), paint: halo('#55524c') }),
    L('bachname', 'symbol', 'water', { filter: ['all', ['has', 'name'], ['==', ['geometry-type'], 'LineString']], minzoom: 11, layout: text(11, { 'symbol-placement': 'line' }), paint: halo('#2a6f9c') }),
    L('parkplatz', 'symbol', 'poi', { filter: kind('parking'), minzoom: 14, layout: { 'text-field': 'P', 'text-font': FB, 'text-size': 13 }, paint: { 'text-color': '#ffffff', 'text-halo-color': '#2563a8', 'text-halo-width': 3 } }),
    L('gipfel', 'symbol', 'poi', { filter: ['all', kind('peak'), ['has', 'name']], minzoom: 12, layout: text(11, { 'text-field': ['concat', '▲\n', ['get', 'name']] }), paint: halo('#6b4a2b') }),
    L('hoehle', 'symbol', 'poi', { filter: ['all', kind('cave'), ['has', 'name']], minzoom: 13, layout: text(11, { 'text-field': ['concat', '∩\n', ['get', 'name']] }), paint: halo('#4b4458') }),
    L('felspunkt', 'circle', 'rockname', { minzoom: 11, paint: { 'circle-radius': zoom(11, 1.8, 16, 4), 'circle-color': ['case', ['has', 'climb'], '#2b2925', '#9c968c'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1 } }),
    L('felsname', 'symbol', 'rockname', { minzoom: 13, layout: text(12, { 'text-anchor': 'top', 'text-offset': [0, 0.5], 'text-font': FB }), paint: halo('#2b2925') }),
    L('ort', 'symbol', 'place', { layout: { ...text(zoom(7, k(['city', 'town'], 12, 10), 14, k(['city', 'town'], 20, 'village', 16, 13))), 'text-font': FB, 'symbol-sort-key': k('city', 0, 'town', 1, 'village', 2, 3) }, paint: halo('#1c2a23', 2) }),
];

export const stil = {
  version: 8,
  sources: {
    uebersicht: { type: 'vector', tiles: ['fraju://uebersicht/{z}/{x}/{y}'], minzoom: 6, maxzoom: 10, attribution: ATTR },
    genau: { type: 'vector', tiles: ['fraju://genau/{z}/{x}/{y}'], minzoom: 11, maxzoom: 14, attribution: ATTR },
    abdeckung: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    meine: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
  },
  layers: [
    { id: 'grund', type: 'background', paint: { 'background-color': '#f3f4ee' } },
    ...genau.filter(l => GROB.includes(l.id)).map(l => ({ ...l, id: 'grob-' + l.id, source: 'uebersicht', minzoom: 0 })),
    { id: 'abdeckung', type: 'fill', source: 'abdeckung', minzoom: 11, paint: { 'fill-color': '#f3f4ee', 'fill-antialias': false } },
    ...genau,
    { id: 'meine-punkte', type: 'circle', source: 'meine', layout: { 'circle-sort-key': ['case', ['get', 'aus'], 0, 1] }, paint: { 'circle-radius': zoom(8, 6, 15, 10), 'circle-opacity': ['case', ['get', 'aus'], .65, 1], 'circle-stroke-opacity': ['case', ['get', 'aus'], .65, 1], 'circle-color': ['case', ['get', 'aus'], '#87908b', ['get', 'fremd'], '#1767c2', '#d3125b'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } },
    { id: 'meine-namen', type: 'symbol', source: 'meine', minzoom: 11, layout: { ...text(13), 'text-font': FB, 'text-anchor': 'bottom', 'text-offset': [0, -1], 'text-optional': true, 'symbol-sort-key': ['case', ['get', 'aus'], 1, 0] }, paint: { ...halo('#a30a43', 2), 'text-color': ['case', ['get', 'aus'], '#7b847f', ['get', 'fremd'], '#0d478a', '#a30a43'] } },
  ],
};
