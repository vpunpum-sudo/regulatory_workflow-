/**
 * Annotation layers (AT-35): shapes drawn over a PDF page or an image, stored beside the file.
 * Coordinates are fractions of the page (0..1), so a layer fits any zoom and screen size.
 */
import { ValidationError } from '../engine/errors.js';

export type Shape =
  | { type: 'rect' | 'highlight'; x: number; y: number; w: number; h: number; color?: string }
  | { type: 'line'; points: number[]; color?: string }
  | { type: 'text'; x: number; y: number; text: string; color?: string };

export interface Layer { pages: Array<{ page: number; shapes: Shape[] }> }

const MAX_SHAPES = 500;
const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const COLOR = /^#[0-9a-f]{6}$/i;

export function validateLayer(raw: unknown): Layer {
  const bad = (m: string): never => { throw new ValidationError(`annotation layer: ${m}`); };
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Layer).pages)) bad('pages must be a list');
  let count = 0;
  const pages = (raw as Layer).pages.map((p, i) => {
    if (!p || !Number.isInteger(p.page) || p.page < 1 || p.page > 2000) bad(`pages[${i}].page must be a page number`);
    if (!Array.isArray(p.shapes)) bad(`pages[${i}].shapes must be a list`);
    const shapes = p.shapes.map((s, j): Shape => {
      const at = `pages[${i}].shapes[${j}]`;
      if (++count > MAX_SHAPES) bad(`at most ${MAX_SHAPES} shapes`);
      if (s.color !== undefined && !(typeof s.color === 'string' && COLOR.test(s.color))) bad(`${at}.color must be #rrggbb`);
      const color = s.color ? { color: s.color } : {};
      switch (s?.type) {
        case 'rect':
        case 'highlight':
          if (![s.x, s.y, s.w, s.h].every(unit)) bad(`${at}: x, y, w, h must be between 0 and 1`);
          return { type: s.type, x: s.x, y: s.y, w: s.w, h: s.h, ...color };
        case 'line':
          if (!Array.isArray(s.points) || s.points.length < 4 || s.points.length > 2000 || s.points.length % 2 || !s.points.every(unit)) bad(`${at}.points must be x,y pairs between 0 and 1`);
          return { type: 'line', points: s.points, ...color };
        case 'text':
          if (!unit(s.x) || !unit(s.y) || typeof s.text !== 'string' || !s.text.trim() || s.text.length > 500) bad(`${at}: text needs x, y and 1-500 characters`);
          return { type: 'text', x: s.x, y: s.y, text: s.text, ...color };
        default:
          return bad(`${at}.type must be rect, highlight, line or text`);
      }
    });
    return { page: p.page, shapes };
  });
  return { pages };
}
