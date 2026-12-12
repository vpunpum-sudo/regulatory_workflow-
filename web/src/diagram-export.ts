import { toPng } from 'html-to-image';

const PAD = 32;
const TITLE_H = 56;

/**
 * The whole diagram (not only what is on screen) as a PNG data URL, at twice the screen's sharpness,
 * on white, with a title line above it. Handles and the selection outline are left out.
 */
export async function diagramPicture(viewport: HTMLElement, bounds: { x: number; y: number; width: number; height: number }, title: string): Promise<string> {
  const width = Math.ceil(bounds.width + PAD * 2);
  const height = Math.ceil(bounds.height + PAD * 2);
  const pixelRatio = 2;
  // SVG parts (paths, arrows, label backgrounds, diamonds) take their colours from style sheets, which
  // the picture does not carry: copy those onto the elements for the moment of the capture.
  const undo = inlineSvgStyles(viewport);
  const diagram = await toPng(viewport, {
    width, height, pixelRatio, backgroundColor: '#ffffff',
    style: { width: `${width}px`, height: `${height}px`, transform: `translate(${PAD - bounds.x}px, ${PAD - bounds.y}px) scale(1)` },
    filter: (el) => !(el instanceof HTMLElement && el.classList.contains('react-flow__handle')),
  }).finally(undo);
  const img = await load(diagram);
  const canvas = document.createElement('canvas');
  canvas.width = width * pixelRatio;
  canvas.height = (height + TITLE_H) * pixelRatio;
  const g = canvas.getContext('2d')!;
  g.scale(pixelRatio, pixelRatio);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, width, height + TITLE_H);
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  g.fillStyle = '#1b1f24';
  g.font = `600 20px ${font}`;
  g.textBaseline = 'middle';
  g.fillText(title, PAD, TITLE_H / 2 + 8, width - PAD * 2);
  g.drawImage(img, 0, TITLE_H, width, height);
  return canvas.toDataURL('image/png');
}

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('สร้างรูปภาพไม่สำเร็จ'));
    img.src = src;
  });
}

/** Opens the browser's print dialog with only the picture, fitted to one landscape page; "Save as PDF" makes the file. */
export function printPicture(url: string, title: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><title></title><style>
    @page { size: A4 landscape; margin: 10mm; }
    html, body { margin: 0; height: 100%; }
    body { display: flex; align-items: center; justify-content: center; }
    img { max-width: 100%; max-height: 100%; object-fit: contain; }
  </style></head><body><img alt=""></body></html>`);
  doc.close();
  doc.title = title;
  const img = doc.querySelector('img')!;
  img.onload = () => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  img.src = url;
}

const SVG_PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'font-weight'] as const;

function inlineSvgStyles(root: HTMLElement): () => void {
  const saved: Array<[SVGElement, string | null]> = [];
  for (const el of root.querySelectorAll<SVGElement>('svg path, svg polygon, svg rect, svg text, svg circle, svg polyline')) {
    const cs = getComputedStyle(el);
    saved.push([el, el.getAttribute('style')]);
    for (const p of SVG_PROPS) el.style.setProperty(p, cs.getPropertyValue(p));
  }
  return () => { for (const [el, style] of saved) { if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style); } };
}
