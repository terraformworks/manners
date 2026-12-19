// Fixed preview grammar shared with media/intent.py. Only literals form patterns.
const first = '(?:ridge|(?:the )?(?:first|opening) (?:shot|clip))';
const second = '(?:afterglow|(?:the )?second (?:shot|clip))';
const boundary = '(?:(?:move|shift|roll|nudge) (?:the )?(?:cut|edit point)' +
  `|(?:start|cut to) ${second}|bring ${second} in|bring in ${second}|end ${first})`;
const hold = `(?:(?:hold (?:on )?|stay on )${first}|let ${first} (?:run|linger))`;
const frames = '(?:6|six)';
const fifth = '(?:(?:a|one)[ -]fifth of a second|two[ -]tenths of a second|1/5 (?:of a )?second)';
const amount = `(?:${frames} frames|(?<fifth>${fifth})|` +
  '(?<value>0?[.][0-9]+|[1-9][0-9]*(?:[.][0-9]+)?) *(?<unit>ms|milliseconds|s|secs?|seconds?))';

const rules = [
  [6, `${boundary} ${amount} later`],
  [6, `${boundary} later by ${amount}`],
  [-6, `${boundary} ${amount} (?:earlier|sooner)`],
  [-6, `${boundary} (?:earlier|sooner) by ${amount}`],
  [6, `(?:${hold}(?: for)?|make ${first}) ${amount} longer`],
  [6, `(?:${hold} (?:for )?|give ${first} )${frames} (?:more|extra) frames`],
  [6, `${hold} (?:for )?another ${amount}`],
  [6, `(?:extend|lengthen) ${first} by ${amount}`],
  [-6, `make ${first} ${amount} shorter`],
  [-6, `shorten ${first} by ${amount}`],
  [6, `delay (?:the cut|${second}) by ${amount}`],
].map(([delta, source]) => [delta, new RegExp(`^${source}$`)]);

const music = '(?:the )?(?:music|audio|soundtrack)';
const constraints = [
  new RegExp(`^(?:keep ${music} (?:fixed|unchanged|locked)|leave ${music} (?:alone|unchanged|untouched))$`),
  /^save (?:as )?a copy$/,
  /^show me the change before saving$/,
];

function sixFrames(groups, fps) {
  if (groups?.fifth) return fps === 30;
  if (!groups?.value) return true; // The grammar already requires six frames.
  const [whole, fraction = ''] = groups.value.split('.');
  const ticks = BigInt(whole + fraction);
  const scale = 10n ** BigInt(fraction.length) * (groups.unit.startsWith('m') ? 1000n : 1n);

  // Compare the exact decimal duration with the exact binary frame rate.
  // Doubling a positive finite fraction reaches an integer in at most 1074 steps.
  let rate = fps;
  let denominator = 1n;
  while (!Number.isInteger(rate)) {
    rate *= 2;
    denominator *= 2n;
  }
  return ticks * BigInt(rate) === 6n * scale * denominator;
}

/** Propose a signed six-frame roll or null. Text never grants edit authority. */
export function interpret(text, fps = 30) {
  if (typeof text !== 'string' || text.length > 240 || /[^\x20-\x7e]/.test(text) ||
      !Number.isFinite(fps) || fps <= 0) return null;
  const request = text.trim().toLowerCase().replace(/ +/g, ' ')
    .replace(/^please,? /, '').replace(/\.$/, '');
  const clauses = request.split(/[.,;] (?:and )?| and /);
  const edits = clauses.filter(clause => !constraints.some(rule => rule.test(clause)));
  if (edits.length !== 1 ||
      constraints.some(rule => clauses.filter(clause => rule.test(clause)).length > 1)) return null;
  for (const [delta, rule] of rules) {
    const match = rule.exec(edits[0]);
    if (match) return sixFrames(match.groups, fps) ? delta : null;
  }
  return null;
}
