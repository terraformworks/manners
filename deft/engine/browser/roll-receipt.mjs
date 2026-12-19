const KEYS = ['before', 'after', 'delta', 'frames', 'originalPreserved', 'correctedPreserved'];
const isCut = (v) => Number.isSafeInteger(v) && v >= 120 && v <= 240;

export function describeRollReceipt(receipt) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const keys = Reflect.ownKeys(receipt);
  if (keys.length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(receipt, k))) return null;

  const { before, after, delta, frames, originalPreserved, correctedPreserved } = receipt;
  if (!isCut(before) || !isCut(after)) return null;
  if ((delta !== 6 && delta !== -6) || after - before !== delta) return null;
  if (frames !== 360 || originalPreserved !== true || typeof correctedPreserved !== 'boolean') return null;

  const preserved = correctedPreserved ? 'Original and corrected input preserved.' : 'Original preserved.';
  return {
    title: `Verified Blender duplicate (${before} → ${after})`,
    text: `The cut moved from frame ${before} to ${after}. All 360 frames checked. ${preserved}`,
    kind: 'review',
  };
}
