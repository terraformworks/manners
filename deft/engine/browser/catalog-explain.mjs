const KINDS = new Set(['explain', 'plan', 'review']);
const CODE_RE = /^[A-Z]{3}-[0-9]{4}$/;
const REVISION_RE = /^R0[1-9]$/;
const UNSAFE_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const MAX_TITLE_LEN = 160;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanTitle(value) {
  if (typeof value !== 'string' || UNSAFE_RE.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value || trimmed.length > MAX_TITLE_LEN) return null;
  return trimmed;
}

/**
 * Pure helper producing annotation.mjs copy for a verified synthetic catalog record.
 * Returns { title, text, kind } or null for unsupported or malformed inputs.
 *
 * @param {{ code: string, revision: string, title: string, quantity: number }} record
 * @param {'explain'|'plan'|'review'} kind
 * @param {'quantity'|'revision'|'code'|'title'} [field] Visible field under the gesture.
 * @returns {{ title: string, text: string, kind: 'explain'|'plan'|'review' } | null}
 */
export function describeCatalogSelection(record, kind, field) {
  if (typeof kind !== 'string' || !KINDS.has(kind)) return null;
  if (!isPlainObject(record)) return null;

  const { code, revision, title, quantity } = record;
  if (typeof code !== 'string' || !CODE_RE.test(code)) return null;
  if (typeof revision !== 'string' || !REVISION_RE.test(revision)) return null;
  const safeTitle = cleanTitle(title);
  if (!safeTitle) return null;
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;

  const units = quantity === 1 ? '1 unit' : `${quantity} units`;
  const ref = `${code} (${revision})`;

  if (field !== undefined) {
    if (kind !== 'explain') return null;
    const fields = new Map([
      ['quantity', [`${units} for ${revision}`, `This count belongs to ${safeTitle} under ${code}. Other revisions can have different quantities.`]],
      ['revision', [`Revision ${revision}`, `It identifies which version of ${code} is selected. This one lists ${units} of ${safeTitle}.`]],
      ['code', [`Item code ${code}`, `The code is shared across revisions. Use ${revision} to find this exact entry for ${safeTitle} (${units}).`]],
      ['title', [safeTitle, `This is the part name for ${ref}. Its recorded quantity is ${units}.`]],
    ]);
    const copy = fields.get(field);
    return copy ? { title: copy[0], text: copy[1], kind } : null;
  }

  if (kind === 'explain') {
    return {
      title: `${code} · ${revision}`,
      text: `The catalog lists ${units} of ${safeTitle} under ${ref}.`,
      kind: 'explain',
    };
  }

  if (kind === 'plan') {
    return {
      title: `Preview for ${code} · ${revision}`,
      text: `I’d use two paragraphs. First “${safeTitle}”, then “${units}”. Nothing has changed yet.`,
      kind: 'plan',
    };
  }

  return {
    title: `Selected ${code} · ${revision}`,
    text: `The selected row is ${safeTitle} (${units}).`,
    kind: 'review',
  };
}
