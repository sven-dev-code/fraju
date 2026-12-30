export async function verkleinere(bild, max, guete) {
  const s = Math.min(1, max / Math.max(bild.width, bild.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bild.width * s); c.height = Math.round(bild.height * s);
  c.getContext('2d').drawImage(bild, 0, 0, c.width, c.height);
  return new Promise((ok, err) => c.toBlob(b => b ? ok(b) : err(new Error('Bild')), 'image/jpeg', guete));
}
// Ein Datensatz bei Firestore fasst höchstens 1 MB, deshalb wird zum Teilen eine kleinere Fassung erzeugt.
export async function zumTeilen(blob) {
  const bild = await createImageBitmap(blob);
  try {
    for (const [max, guete] of [[1600, .8], [1600, .65], [1280, .65], [1024, .6], [800, .5]]) {
      const b = await verkleinere(bild, max, guete); if (b.size < 850_000) return b;
    }
    throw new Error('Foto zu groß');
  } finally { bild.close(); }
}
