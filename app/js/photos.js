// Shrinks site photos to about 200 KB so 20 people fit in the free storage plan.
const MAX_SIDE = 1600;
const TARGET_BYTES = 220 * 1024;

export async function loadImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { /* fall back */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

const toBlob = (canvas, q) => new Promise(r => canvas.toBlob(r, 'image/jpeg', q));

export async function compressPhoto(file) {
  const img = await loadImage(file);
  const w = img.width, h = img.height;
  let scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  let blob;
  for (let attempt = 0; attempt < 6; attempt++) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.75, 0.6, 0.45]) {
      blob = await toBlob(canvas, q);
      if (blob.size <= TARGET_BYTES) return blob;
    }
    scale *= 0.8;
  }
  return blob;
}
