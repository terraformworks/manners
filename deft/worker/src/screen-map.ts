import type { View } from './native.ts';
type Box = [number, number, number, number];
export interface Target {
  ref: string;
  source: 'ax' | 'ocr';
  label: string;
  role: string;
  enabled: boolean;
  bounds?: Box;
  alternates?: string[];
}
function box(v: unknown): v is Box {
  return Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0;
}
function overlaps(a: Box, b: Box) {
  const area =
    Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return area / Math.min(a[2] * a[3], b[2] * b[3]) >= 0.65;
}
export function screenMap(view: View): Target[] {
  if (!view.snapshot) return [];
  const targets: Target[] = (view.elements ?? []).map((e) => ({
    ref: view.snapshot + '#ax' + e.id,
    source: 'ax',
    role: e.role,
    label: e.title || e.description || e.value || '',
    enabled: e.enabled !== false,
    bounds: box(e.bounds) ? e.bounds : undefined,
  }));
  const frame = view.frame,
    size = view.nativeSize;
  if (!frame || !size || !size.every((n) => n > 0)) return targets;
  for (const [i, row] of (view.ocr ?? []).entries()) {
    const o = row as { text: string; bounds: Box };
    if (!box(o.bounds) || typeof o.text !== 'string') continue;
    const [x, y, w, h] = o.bounds,
      b: Box = [
        frame.x + (x * frame.width) / size[0],
        frame.y + (y * frame.height) / size[1],
        (w * frame.width) / size[0],
        (h * frame.height) / size[1],
      ];
    const matches = targets.filter((t) => t.source === 'ax' && t.bounds && overlaps(t.bounds, b));
    if (matches.length === 1 && matches[0].label !== o.text)
      (matches[0].alternates ??= []).push(o.text);
    targets.push({
      ref: view.snapshot + '#ocr' + i,
      source: 'ocr',
      role: 'text',
      label: o.text,
      enabled: false,
      bounds: b,
    });
  }
  return targets;
}
// OCR is supporting evidence. It cannot authorize a protected press.
export function resolveTarget(ref: string, view: View): Target | undefined {
  if (!view.snapshot || view.identity?.modal || !ref.startsWith(view.snapshot + '#ax')) return;
  return screenMap(view).find((t) => t.ref === ref && t.enabled && t.source === 'ax');
}
