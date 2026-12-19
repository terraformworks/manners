const ROLES = new Set(['button', 'slider', 'menuitem']);
const UNSAFE_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const INTENTS = Object.freeze({
  'what is this': 'explain',
  'what is this control': 'explain',
  "what's this": 'explain',
  'explain': 'explain',
  'explain this': 'explain',
  'what changed': 'review',
  'what just changed': 'review',
  'review': 'review',
  'review change': 'review',
  'review last change': 'review',
  'what are you about to do': 'plan',
  'what will you do': 'plan',
  'what happens next': 'plan',
  'what will happen': 'plan',
  'plan': 'plan',
  'preview': 'plan',
  'why': 'why',
  'why this': 'why',
  'why this control': 'why',
  'why this change': 'why',
  'why do this': 'why',
});

function cleanText(value, maxLen) {
  if (typeof value !== 'string' || UNSAFE_RE.test(value)) return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed && trimmed.length <= maxLen ? trimmed : null;
}

function parseQuestion(question) {
  const text = cleanText(question, 200);
  if (!text) return null;
  const key = text.toLowerCase().replace(/[?!.]+$/g, '').trim();
  return Object.hasOwn(INTENTS, key) ? INTENTS[key] : null;
}

function parseTimeline(tl) {
  if (tl == null) return null;
  if (typeof tl !== 'object' || Array.isArray(tl)) return false;
  const { split, total, fps, revision, previousSplit } = tl;
  const ok = (n) => Number.isSafeInteger(n);
  if (!ok(total) || total <= 0 || !ok(split) || split < 0 || split > total) return false;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 || !ok(revision) || revision < 0) return false;
  if (previousSplit != null && (!ok(previousSplit) || previousSplit < 0 || previousSplit > total)) return false;
  return { split, total, fps, revision, previousSplit: previousSplit ?? undefined };
}

function parseTrimDelta(role, label) {
  if (role !== 'button' && role !== 'menuitem') return 0;
  const l = label.toLowerCase();
  const sixCut = /\b(?:6|six)\b/.test(l) && /\b(?:trim|cut|frames?)\b/.test(l);
  const earlier = /(?:^|[^\d])[-−]\s*6\b/.test(l) || /\b(?:6|six)\s+frames?\s+earlier\b/.test(l) || (sixCut && /\bearlier\b/.test(l));
  const later = /(?:^|[^\d])\+\s*6\b/.test(l) || /\b(?:6|six)\s+frames?\s+later\b/.test(l) || (sixCut && /\blater\b/.test(l));
  return earlier && later ? null : later ? 6 : earlier ? -6 : 0;
}

const fmtSec = (frames, fps) => `${Number((Math.abs(frames) / fps).toFixed(2))}s`;
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const dirOf = (n) => (n > 0 ? 'later' : 'earlier');

export function describeSelection(scene, selectedId, question) {
  if (!scene || typeof scene !== 'object' || !Array.isArray(scene.controls)) return null;
  if (typeof selectedId !== 'string' || !selectedId.trim()) return null;
  const intent = parseQuestion(question);
  if (!intent) return null;

  const matches = scene.controls.filter((c) => c && typeof c === 'object' && c.id === selectedId);
  if (matches.length !== 1) return null;
  const ctrl = matches[0];
  if (!scene.surface || ctrl.surface !== scene.surface) return null;
  if (ctrl.visible !== true || ctrl.protected !== false || typeof ctrl.enabled !== 'boolean') return null;
  if (ctrl.inert || ctrl.confidential || !ROLES.has(ctrl.role)) return null;

  const label = cleanText(ctrl.label, 160);
  if (!label) return null;
  const delta = parseTrimDelta(ctrl.role, label);
  if (delta === null) return null;
  const tl = parseTimeline(scene.timeline);
  if (tl === false) return null;

  const state = ctrl.enabled ? 'Enabled' : 'Disabled';
  const dur = tl ? `${tl.total} frames, ${fmtSec(tl.total, tl.fps)} at ${tl.fps} fps` : '';
  const stays = `total duration (${dur}) and other tracks`;

  if (intent === 'explain') {
    if (delta && tl) {
      const next = tl.split + delta;
      if (ctrl.enabled && next >= 0 && next <= tl.total) {
        return {
          title: label,
          text: `${state} ${ctrl.role}. Trims ${signed(delta)} frames (${fmtSec(delta, tl.fps)} ${dirOf(delta)}), moving the cut from frame ${tl.split} to ${next} of ${tl.total}. Only the cut boundary moves; ${stays} stay unchanged.`,
          kind: 'explain',
        };
      }
      return {
        title: label,
        text: `${state} ${ctrl.role} at frame ${tl.split} of ${tl.total} (rev ${tl.revision}). Cannot trim ${signed(delta)} frames from here; ${stays} stay unchanged.`,
        kind: 'explain',
      };
    }
    if (ctrl.role === 'slider' && tl) {
      return {
        title: label,
        text: `${state} slider. Cut is at frame ${tl.split} of ${tl.total} (${fmtSec(tl.split, tl.fps)}, rev ${tl.revision}). Moves only the cut boundary; ${stays} stay unchanged.`,
        kind: 'explain',
      };
    }
    const ctx = tl ? ` Cut is at frame ${tl.split} of ${tl.total} (${tl.fps} fps, rev ${tl.revision}).` : '';
    return { title: label, text: `${state} ${ctrl.role} "${label}".${ctx}`, kind: 'explain' };
  }

  if (intent === 'plan') {
    if (!tl) return null;
    if (!ctrl.enabled) {
      return {
        title: `Plan: ${label}`,
        text: `No change planned: "${label}" is disabled. Cut stays at frame ${tl.split} of ${tl.total} (rev ${tl.revision}); ${stays} stay unchanged.`,
        kind: 'plan',
      };
    }
    if (delta) {
      const next = tl.split + delta;
      if (next < 0 || next > tl.total) return null;
      return {
        title: `Plan: ${label}`,
        text: `I’ll move the cut from frame ${tl.split} to ${next}, ${fmtSec(delta, tl.fps)} ${dirOf(delta)}. The ${fmtSec(tl.total, tl.fps)} sequence and audio stay in place. Nothing has changed yet.`,
        kind: 'plan',
      };
    }
    if (ctrl.role === 'slider') {
      return {
        title: `Plan: ${label}`,
        text: `Planned (not applied): adjust "${label}" from frame ${tl.split} of ${tl.total} (rev ${tl.revision}). Moves: cut boundary only. Stays unchanged: ${stays}.`,
        kind: 'plan',
      };
    }
    return {
      title: `Plan: ${label}`,
      text: `Planned (not applied): activate enabled ${ctrl.role} "${label}" at frame ${tl.split} of ${tl.total} (rev ${tl.revision}). Exact frame delta is not defined for this control.`,
      kind: 'plan',
    };
  }

  if (intent === 'review') {
    if (!tl || (tl.previousSplit === undefined && tl.revision > 0)) return null;
    const diff = tl.previousSplit === undefined ? 0 : tl.split - tl.previousSplit;
    if (diff === 0) {
      return {
        title: `Review: ${label}`,
        text: `Applied state: no cut move recorded (cut remains at frame ${tl.split} of ${tl.total}, rev ${tl.revision}). Stays unchanged: ${stays}.`,
        kind: 'review',
      };
    }
    return {
      title: `Review: ${label}`,
      text: `The cut moved from frame ${tl.previousSplit} to ${tl.split}, ${fmtSec(diff, tl.fps)} ${dirOf(diff)}. The ${fmtSec(tl.total, tl.fps)} sequence and audio stayed in place.`,
      kind: 'review',
    };
  }

  if (delta && tl) {
    if (!ctrl.enabled) {
      return {
        title: `Why: ${label}`,
        text: `"${label}" is disabled at frame ${tl.split} of ${tl.total} (rev ${tl.revision}), so no ${signed(delta)} frame trim can be applied.`,
        kind: 'explain',
      };
    }
    const next = tl.split + delta;
    if (next < 0 || next > tl.total) return null;
    return {
      title: `Why: ${label}`,
      text: `At ${tl.fps} fps, six frames take ${fmtSec(delta, tl.fps)}. This would move the cut from frame ${tl.split} to ${next} without shifting the audio.`,
      kind: 'plan',
    };
  }
  if (tl && tl.previousSplit !== undefined && tl.previousSplit !== tl.split) {
    const diff = tl.split - tl.previousSplit;
    return {
      title: `Why: ${label}`,
      text: `Reflects the applied ${signed(diff)} frame (${fmtSec(diff, tl.fps)} ${dirOf(diff)}) cut move on "${label}" (${state.toLowerCase()} ${ctrl.role}), from frame ${tl.previousSplit} to ${tl.split} of ${tl.total} (rev ${tl.revision}). Only the cut boundary moved; ${stays} stayed unchanged.`,
      kind: 'review',
    };
  }
  const ctx = tl ? ` (cut at frame ${tl.split} of ${tl.total}, ${tl.fps} fps, rev ${tl.revision})` : '';
  return {
    title: `Why: ${label}`,
    text: `Only observable facts are available for ${state.toLowerCase()} ${ctrl.role} "${label}"${ctx}. No separate rationale was supplied.`,
    kind: 'explain',
  };
}
