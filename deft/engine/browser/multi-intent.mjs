export const FPS = 30;
export const MAX_DELTA_FRAMES = 90;
export const MIN_MARGIN_FRAMES = 6;

const MAX_TEXT_LEN = 240;
// Cc controls and every Cf format character (bidi, zero-width, BOM, soft hyphen, Unicode Tags) fail closed.
const UNSAFE_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const DEFAULT_LOCKED_TRACKS = Object.freeze(['audio', 'music', 'bed', 'soundtrack']);

const PRESET_DEFS = Object.freeze([
  Object.freeze(['Bold -30f', -30]),
  Object.freeze(['Medium -15f', -15]),
  Object.freeze(['Subtle -6f', -6]),
  Object.freeze(['Subtle +6f', 6]),
  Object.freeze(['Medium +15f', 15]),
  Object.freeze(['Bold +30f', 30]),
]);

const WORD_NUMS = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, eighteen: 18,
  twenty: 20, 'twenty four': 24, thirty: 30, 'forty five': 45, sixty: 60, ninety: 90,
});

const WORD_SECOND_FRACTIONS = Object.freeze({
  'a second': [1n, 1n],
  'one second': [1n, 1n],
  'two seconds': [2n, 1n],
  'three seconds': [3n, 1n],
  'half a second': [1n, 2n],
  'a half second': [1n, 2n],
  'half of a second': [1n, 2n],
  'one half of a second': [1n, 2n],
  'one half second': [1n, 2n],
  'a fifth of a second': [1n, 5n],
  'one fifth of a second': [1n, 5n],
  'a fifth second': [1n, 5n],
  'one fifth second': [1n, 5n],
  'two tenths of a second': [2n, 10n],
  'two tenths second': [2n, 10n],
  'a tenth of a second': [1n, 10n],
  'one tenth of a second': [1n, 10n],
  'a tenth second': [1n, 10n],
  'a third of a second': [1n, 3n],
  'one third of a second': [1n, 3n],
  'a third second': [1n, 3n],
  'two thirds of a second': [2n, 3n],
  'two thirds second': [2n, 3n],
  'a quarter of a second': [1n, 4n],
  'one quarter of a second': [1n, 4n],
  'a quarter second': [1n, 4n],
  'one quarter second': [1n, 4n],
  'three quarters of a second': [3n, 4n],
});

const FIRST = '(?:ridge|(?:the )?(?:first|opening) (?:shot|clip))';
const SECOND = '(?:afterglow|(?:the )?second (?:shot|clip))';
const CUT = '(?:(?:the )?(?:cut|edit point|split|boundary))';

const KEEP_RULES = [
  new RegExp(`^keep (?:${CUT}|it)(?: (?:where it is|as it is|in place|unchanged|fixed|here))?$`),
  new RegExp(`^leave (?:${CUT}|it) (?:where it is|as it is|alone|unchanged|untouched|in place)$`),
  new RegExp(`^(?:don't|do not) (?:move|change|shift|roll|adjust|touch) (?:${CUT}|it)$`),
  /^no change(?: needed)?$/,
];

const ABSOLUTE_RE = new RegExp(
  `^(?:(?:move|set|put|shift|roll|place|jump) ${CUT}|cut) (?:to|at) frame (?<target>-?\\d+(?:\\.\\d+)?)$`,
);

const RELATIVE_RULES = [
  [1, new RegExp(`^(?:move|shift|roll|nudge|trim)(?: ${CUT})? (?:by )?(?<amount>.+?) later$`)],
  [1, new RegExp(`^(?:move|shift|roll|nudge|trim)(?: ${CUT})? later by (?<amount>.+)$`)],
  [-1, new RegExp(`^(?:move|shift|roll|nudge|trim)(?: ${CUT})? (?:by )?(?<amount>.+?) (?:earlier|sooner)$`)],
  [-1, new RegExp(`^(?:move|shift|roll|nudge|trim)(?: ${CUT})? (?:earlier|sooner) by (?<amount>.+)$`)],
  [1, new RegExp(`^(?:(?:hold(?: on)?|stay on) ${FIRST}|let ${FIRST} (?:run|linger)|linger(?: on ${FIRST})?|make ${FIRST})(?: for)? (?<amount>.+?) longer$`)],
  [1, new RegExp(`^(?:(?:hold(?: on)?|stay on) ${FIRST}|let ${FIRST} (?:run|linger)|linger(?: on ${FIRST})?)(?: for)? another (?<amount>.+)$`)],
  [1, new RegExp(`^(?:(?:hold(?: on)?|stay on) ${FIRST}(?: for)?|give ${FIRST}) (?<amount>.+? (?:more|extra) frames?)$`)],
  [1, new RegExp(`^(?:extend|lengthen)(?: ${FIRST})? (?:by )?(?<amount>.+)$`)],
  [1, new RegExp(`^delay (?:${CUT}|${SECOND}) (?:by )?(?<amount>.+)$`)],
  [-1, new RegExp(`^(?:shorten)(?: ${FIRST})? (?:by )?(?<amount>.+)$`)],
  [-1, new RegExp(`^make ${FIRST} (?<amount>.+?) shorter$`)],
  [-1, new RegExp(`^(?:bring ${SECOND}(?: in)?|bring in ${SECOND}|pull ${SECOND}(?: in)?|(?:start|cut to) ${SECOND}|end ${FIRST}) (?:by )?(?<amount>.+?) (?:earlier|sooner)$`)],
  [-1, new RegExp(`^(?:bring ${SECOND}(?: in)?|bring in ${SECOND}|pull ${SECOND}(?: in)?|(?:start|cut to) ${SECOND}|end ${FIRST}) (?:earlier|sooner) by (?<amount>.+)$`)],
];

const LATER_CUE_RE = /\b(?:later|longer|extend|lengthen|delay|linger|more frames?|extra frames?)\b/;
const EARLIER_CUE_RE = /\b(?:earlier|sooner|shorten|shorter)\b|\bbring\b.+\bin\b/;
const SAFE_EXTRA_CONSTRAINTS = [
  /^save (?:as )?a copy$/,
  /^show me the change before saving$/,
];

function validateTimeline(timeline) {
  if (timeline === null || typeof timeline !== 'object' || Array.isArray(timeline)) return null;
  const { split, total, lockedTracks } = timeline;
  if (!Number.isSafeInteger(total) || total < 60) return null;
  if (!Number.isSafeInteger(split) || split < MIN_MARGIN_FRAMES || split > total - MIN_MARGIN_FRAMES) {
    return null;
  }
  // The soundtrack aliases are always locked; a caller list can only add tracks, never unlock audio.
  const names = new Set(DEFAULT_LOCKED_TRACKS);
  if (lockedTracks !== undefined) {
    if (!Array.isArray(lockedTracks)) return null;
    for (const item of lockedTracks) {
      if (typeof item !== 'string' || !item.trim() || UNSAFE_RE.test(item)) return null;
      names.add(item.trim().toLowerCase());
    }
  }
  const locked = [...names];
  let minSplit = Math.max(MIN_MARGIN_FRAMES, split - MAX_DELTA_FRAMES);
  let maxSplit = Math.min(total - MIN_MARGIN_FRAMES, split + MAX_DELTA_FRAMES);
  if (timeline.minSplit !== undefined) {
    if (!Number.isSafeInteger(timeline.minSplit) || timeline.minSplit < MIN_MARGIN_FRAMES || timeline.minSplit > split) {
      return null;
    }
    minSplit = Math.max(minSplit, timeline.minSplit);
  }
  if (timeline.maxSplit !== undefined) {
    if (!Number.isSafeInteger(timeline.maxSplit) || timeline.maxSplit > total - MIN_MARGIN_FRAMES || timeline.maxSplit < split) {
      return null;
    }
    maxSplit = Math.min(maxSplit, timeline.maxSplit);
  }
  return { split, total, minSplit, maxSplit, locked };
}

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPreservationClause(clause, trackPattern) {
  if (!trackPattern) return false;
  const track = `(?:the )?(?:${trackPattern})(?: (?:track|bed))?`;
  return (
    new RegExp(`^(?:keep ${track} (?:fixed|unchanged|locked|in place)|leave ${track} (?:alone|unchanged|untouched|fixed))$`).test(clause) ||
    new RegExp(`^(?:without (?:moving|touching|changing|shifting|muting|modifying|editing) ${track}|(?:don't|do not) (?:move|touch|change|shift|mute|modify|edit) ${track})$`).test(clause)
  );
}

function parseAmountToFrames(raw) {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return { ok: false, reason: 'ambiguous' };

  const frameMatch = /^(?<n>\d+(?:\.\d+)?)\s*(?:(?:more|extra)\s+)?(?:frames?|f)$/.exec(clean);
  if (frameMatch) {
    const [whole, frac = ''] = frameMatch.groups.n.split('.');
    if (frac && !/^0+$/.test(frac)) return { ok: false, reason: 'non-exact-duration' };
    const n = Number(whole);
    return Number.isSafeInteger(n) ? { ok: true, frames: n } : { ok: false, reason: 'exceeds-max-delta' };
  }

  const wordFrameMatch = /^(?<w>[a-z]+(?:[- ][a-z]+)?)\s+(?:(?:more|extra)\s+)?frames?$/.exec(clean);
  if (wordFrameMatch) {
    const key = wordFrameMatch.groups.w.replace(/-/g, ' ');
    if (Object.hasOwn(WORD_NUMS, key)) return { ok: true, frames: WORD_NUMS[key] };
    return { ok: false, reason: 'ambiguous' };
  }

  const fracMatch = /^(?<num>\d+)\s*\/\s*(?<den>\d+)\s*(?:of a )?seconds?$/.exec(clean);
  if (fracMatch) {
    const num = BigInt(fracMatch.groups.num);
    const den = BigInt(fracMatch.groups.den);
    if (den === 0n) return { ok: false, reason: 'ambiguous' };
    const scaled = num * BigInt(FPS);
    if (scaled % den !== 0n) return { ok: false, reason: 'non-exact-duration' };
    const frames = scaled / den;
    return frames <= BigInt(Number.MAX_SAFE_INTEGER)
      ? { ok: true, frames: Number(frames) }
      : { ok: false, reason: 'exceeds-max-delta' };
  }

  const wordKey = clean.replace(/-/g, ' ');
  if (Object.hasOwn(WORD_SECOND_FRACTIONS, wordKey)) {
    const [num, den] = WORD_SECOND_FRACTIONS[wordKey];
    const scaled = num * BigInt(FPS);
    if (scaled % den !== 0n) return { ok: false, reason: 'non-exact-duration' };
    return { ok: true, frames: Number(scaled / den) };
  }

  const decMatch = /^(?<val>\d+(?:\.\d+)?|\.\d+)\s*(?<unit>ms|milliseconds?|s|secs?|seconds?)$/.exec(clean);
  if (decMatch) {
    const [wholeRaw, frac = ''] = decMatch.groups.val.split('.');
    const whole = wholeRaw || '0';
    const ticks = BigInt(whole + frac);
    const scale = 10n ** BigInt(frac.length) * (decMatch.groups.unit.startsWith('m') ? 1000n : 1n);
    const scaled = ticks * BigInt(FPS);
    if (scaled % scale !== 0n) return { ok: false, reason: 'non-exact-duration' };
    const frames = scaled / scale;
    return frames <= BigInt(Number.MAX_SAFE_INTEGER)
      ? { ok: true, frames: Number(frames) }
      : { ok: false, reason: 'exceeds-max-delta' };
  }

  return { ok: false, reason: 'ambiguous' };
}

function formatUnitSummary(delta, direction) {
  const abs = Math.abs(delta);
  const secs = Number((abs / FPS).toFixed(2));
  const sign = delta > 0 ? '+' : '-';
  const unit = abs === 1 ? 'frame' : 'frames';
  return `${sign}${abs} ${unit} (${secs}s ${direction})`;
}

/**
 * Validates candidateSplit against legal slider bounds for timeline.
 * Returns candidateSplit if valid safe integer in [minSplit, maxSplit], else null.
 */
export function clampSliderSplit(timeline, candidateSplit) {
  const tl = validateTimeline(timeline);
  if (!tl) return null;
  if (!Number.isSafeInteger(candidateSplit)) return null;
  if (candidateSplit < tl.minSplit || candidateSplit > tl.maxSplit) return null;
  return candidateSplit;
}

/**
 * Computes bounded live preview slider metadata and legal presets for a proposed split.
 */
export function buildAdjustableControls(timeline, proposedSplit) {
  const tl = validateTimeline(timeline);
  if (!tl) return null;
  const validProposed = clampSliderSplit(timeline, proposedSplit);
  if (validProposed === null) return null;

  const presets = [];
  for (const [label, delta] of PRESET_DEFS) {
    const split = tl.split + delta;
    if (split >= tl.minSplit && split <= tl.maxSplit) {
      presets.push({ label, split, delta });
    }
  }

  return {
    minSplit: tl.minSplit,
    maxSplit: tl.maxSplit,
    currentSplit: tl.split,
    proposedSplit: validProposed,
    stepFrames: 1,
    fps: FPS,
    presets,
  };
}

function finalizePreview(timeline, tl, delta) {
  if (delta === 0) return { action: 'hold', reason: 'zero-delta' };
  const nextSplit = tl.split + delta;
  if (nextSplit < tl.minSplit || nextSplit > tl.maxSplit) {
    if (Math.abs(delta) > MAX_DELTA_FRAMES) {
      return { action: 'hold', reason: 'exceeds-max-delta' };
    }
    return { action: 'hold', reason: 'out-of-bounds' };
  }
  if (Math.abs(delta) > MAX_DELTA_FRAMES) {
    return { action: 'hold', reason: 'exceeds-max-delta' };
  }
  const direction = delta > 0 ? 'later' : 'earlier';
  const controls = buildAdjustableControls(timeline, nextSplit);
  if (!controls) return { action: 'hold', reason: 'out-of-bounds' };
  return {
    action: 'preview',
    delta,
    nextSplit,
    direction,
    unitSummary: formatUnitSummary(delta, direction),
    controls,
  };
}

/**
 * Generalized fail-closed Cutroom timeline intent parser.
 * Never grants edit authority; returns preview, keep, or hold.
 */
export function parseMultiIntent(text, timeline) {
  const tl = validateTimeline(timeline);
  if (!tl) return { action: 'hold', reason: 'invalid-timeline' };
  if (typeof text !== 'string' || text.length > MAX_TEXT_LEN || UNSAFE_RE.test(text)) {
    return { action: 'hold', reason: 'invalid-text' };
  }

  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^please,?\s+/, '')
    .replace(/\.$/, '');
  if (!normalized) return { action: 'hold', reason: 'invalid-text' };

  const trackPattern = tl.locked.length ? tl.locked.map(escapeRe).join('|') : '';
  const trackRe = trackPattern ? new RegExp(`\\b(?:${trackPattern})\\b`) : null;

  const rawClauses = normalized
    .replace(/\s+(without (?:moving|touching|changing|shifting|muting|modifying|editing) .+)$/, '; $1')
    .split(/(?:(?:;|\.(?=\s|$))\s*(?:and\s+)?|,\s*(?:and\s+)?|\s+and\s+)/)
    .map((c) => c.trim())
    .filter(Boolean);

  const edits = [];
  for (const clause of rawClauses) {
    if (SAFE_EXTRA_CONSTRAINTS.some((r) => r.test(clause))) continue;
    if (isPreservationClause(clause, trackPattern)) continue;
    if (trackRe && trackRe.test(clause)) {
      return { action: 'hold', reason: 'locked-track' };
    }
    edits.push(clause);
  }

  if (edits.length !== 1) {
    if (edits.length > 1 && edits.some((e) => LATER_CUE_RE.test(e)) && edits.some((e) => EARLIER_CUE_RE.test(e))) {
      return { action: 'hold', reason: 'contradictory-direction' };
    }
    return { action: 'hold', reason: 'ambiguous' };
  }

  const clause = edits[0];

  if (KEEP_RULES.some((r) => r.test(clause))) {
    return { action: 'keep', delta: 0, nextSplit: tl.split };
  }

  if (LATER_CUE_RE.test(clause) && EARLIER_CUE_RE.test(clause)) {
    return { action: 'hold', reason: 'contradictory-direction' };
  }

  const absMatch = ABSOLUTE_RE.exec(clause);
  if (absMatch) {
    const rawTarget = absMatch.groups.target;
    if (rawTarget.includes('.')) return { action: 'hold', reason: 'non-exact-duration' };
    const targetSplit = Number(rawTarget);
    if (!Number.isSafeInteger(targetSplit)) return { action: 'hold', reason: 'out-of-bounds' };
    return finalizePreview(timeline, tl, targetSplit - tl.split);
  }

  for (const [sign, rule] of RELATIVE_RULES) {
    const m = rule.exec(clause);
    if (!m) continue;
    const parsed = parseAmountToFrames(m.groups.amount);
    if (!parsed.ok) return { action: 'hold', reason: parsed.reason };
    return finalizePreview(timeline, tl, sign * parsed.frames);
  }

  return { action: 'hold', reason: 'ambiguous' };
}
