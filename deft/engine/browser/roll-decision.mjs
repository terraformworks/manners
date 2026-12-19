const MIN_CUT = 120;
const MAX_CUT = 240;
const STEP = 6;
const FPS = 30;
const TOTAL = 360;

function hasExactKeys(obj, expected) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Reflect.ownKeys(obj);
  return keys.length === expected.length && expected.every((k) => Object.hasOwn(obj, k));
}

const isValidCut = (v) => Number.isSafeInteger(v) && v >= MIN_CUT && v <= MAX_CUT;

/**
 * Pure read-only helper describing a Cutroom roll decision for annotation.mjs.
 * Validates exact keys and types; returns { title, text, kind } or null.
 *
 * @param {{ cut: number, fps: 30, total: 360 }} scene
 * @param {{ action: 'preview'|'keep'|'hold', next: number|null }} decision
 * @returns {{ title: string, text: string, kind: 'explain'|'plan'|'review' } | null}
 */
export function describeRollDecision(scene, decision) {
  if (!hasExactKeys(scene, ['cut', 'fps', 'total'])) return null;
  if (!hasExactKeys(decision, ['action', 'next'])) return null;

  const { cut, fps, total } = scene;
  const { action, next } = decision;

  if (fps !== FPS || total !== TOTAL || !isValidCut(cut)) return null;

  if (action === 'preview') {
    if (!isValidCut(next) || (next !== cut + STEP && next !== cut - STEP)) return null;
    const dir = next > cut ? 'later' : 'earlier';
    return {
      title: next > cut ? 'Let Ridge run longer' : 'Bring Afterglow in sooner',
      text: `Move the cut ${STEP} frames ${dir}, from frame ${cut} to ${next}. The music stays fixed. Preview only.`,
      kind: 'plan',
    };
  }

  if (action === 'keep') {
    if (next !== null) return null;
    return {
      title: 'Keep this cut',
      text: `Leave the cut in place at frame ${cut}. The music stays fixed.`,
      kind: 'review',
    };
  }

  if (action === 'hold') {
    if (next !== null) return null;
    const canEarlier = cut - STEP >= MIN_CUT;
    const canLater = cut + STEP <= MAX_CUT;
    let question;
    if (canEarlier && canLater) {
      question = `Should the cut move ${STEP} frames earlier to ${cut - STEP} or later to ${cut + STEP}?`;
    } else if (canLater) {
      question = `The first allowed frame is ${MIN_CUT}. Move ${STEP} frames later to ${cut + STEP}?`;
    } else {
      question = `The last allowed frame is ${MAX_CUT}. Move ${STEP} frames earlier to ${cut - STEP}?`;
    }
    return {
      title: `Paused at frame ${cut}`,
      text: question,
      kind: 'explain',
    };
  }

  return null;
}
