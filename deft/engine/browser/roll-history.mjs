const MIN_CUT = 120;
const MAX_CUT = 240;
const STEP = 6;

const isCut = (v) => Number.isSafeInteger(v) && v >= MIN_CUT && v <= MAX_CUT;

/**
 * Pure read-only helper describing a Cutroom correction preview when the cut
 * moved before the previous ±6 proposal was acted on.
 *
 * @param {{ original: number, corrected: number, generation: number, before: number, after: number }} state
 * @returns {{ title: string, text: string } | null}
 */
export function describeRollHistory(state) {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return null;
  const { original, corrected, generation, before, after } = state;

  if (!isCut(original) || !isCut(corrected) || !isCut(before) || !isCut(after)) return null;
  if (!Number.isSafeInteger(generation) || generation < 2) return null;
  const delta = after - before;
  if (original === corrected || corrected !== before || (delta !== STEP && delta !== -STEP)) return null;

  const oldAfter = original + delta;
  if (!isCut(oldAfter)) return null;

  return {
    title: `Updated proposal (${before} → ${after})`,
    text: `The cut changed from ${original} to ${corrected}. The ${original} → ${oldAfter} preview was discarded. The new proposal is ${before} → ${after}.`,
  };
}
