// Track AJ (Wave 16), 14 Dec 2026, Claude Opus 5.5: fixes H1, H2, M1 and L1 from the Track AD audit.
// - H1: keyboard, accessibility and pointer all inject native input, so each needs the live lease for any effect.
// - H2: scope comes from the task's app with its verb or effect. A caller-supplied task.scope is never read.
// - M1: 'write' needs allowSideEffects === true. 'edit-copy' is refused when allowSideEffects === false.
// - L1: compileFasterRoute can count only history from one workflowId.
export const ROUTE_LADDER = Object.freeze([
  'api',
  'scripting',
  'keyboard',
  'accessibility',
  'pointer',
]);

const ROUTE_SET = new Set(ROUTE_LADDER);
const OS_SET = new Set(['macos', 'linux', 'windows']);
const EFFECT_SET = new Set(['read', 'edit-copy', 'write', 'send']);
// Routes that drive the shared desktop with native input. Each needs the interactive lease (H1).
const GUI_INPUT_ROUTES = new Set(['keyboard', 'accessibility', 'pointer']);
// An explicit grant for every app and verb. A bare effect ('send') counts only with policy.allowWildcardScope.
const WILDCARD_SCOPE = '*:*';
const OFFICE_APPS = new Set(['excel', 'microsoft excel', 'office', 'word', 'powerpoint']);

const ROUTE_BUDGET_MS = Object.freeze({
  api: 80,
  scripting: 180,
  keyboard: 260,
  accessibility: 420,
  pointer: 850,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isOfficeApp(app) {
  return OFFICE_APPS.has(app.trim().toLowerCase());
}

function getOfficeNotes(os, route) {
  if (route === 'api') {
    return [
      'Microsoft Graph Excel API (cloud OneDrive/SharePoint workbooks): requires licensed M365 storage, Entra app registration, delegated Files.ReadWrite consent (no app-only writes), and broker narrowing to approved workbooks.',
    ];
  }
  if (route === 'scripting') {
    if (os === 'windows') {
      return [
        'Office.js add-in (ReadWriteDocument + IT manifest review) or Windows COM desktop helper (licensed desktop Excel; check Office automation/macro trust; unattended RPA requires M365 Apps for enterprise unattended entitlement).',
      ];
    }
    if (os === 'macos') {
      return [
        'Office.js add-in (ReadWriteDocument + IT manifest review) or Mac AppleScript (licensed Excel for Mac + macOS Automation permission for the signed caller).',
      ];
    }
    return [
      'Office.js add-in (supported Excel web host + ReadWriteDocument + IT manifest review) or Office Scripts (tenant enablement + approved script version).',
    ];
  }
  if (route === 'keyboard') {
    return [
      'In-app keyboard/menu route: requires licensed attended desktop Excel session with verified focus and modal ownership.',
    ];
  }
  return [
    'Computer use (dialogs, wizards, third-party add-in screens, or visual inspection): requires licensed interactive OS/Office, an active interactive lease, attended pilot or dedicated unattended entitlement, and pause on credentials or takeover.',
  ];
}

// H2: the required scope comes only from the task's own app and verb (or app and effect).
// task.scope is caller-supplied, so it is ignored: it could name another app's approval.
function hasApprovedScope(task, approvedScopes, allowWildcardScope) {
  if (!Array.isArray(approvedScopes) || approvedScopes.length === 0) return false;
  const scopes = new Set(approvedScopes.map((s) => s.trim().toLowerCase()));
  const app = task.app.trim().toLowerCase();
  const verb = task.verb.trim().toLowerCase();
  if (scopes.has(`${app}:${verb}`) || scopes.has(`${app}:${task.effect}`)) return true;
  if (scopes.has(WILDCARD_SCOPE)) return true;
  return allowWildcardScope === true && scopes.has(task.effect);
}

function validateSelectInput(task, capabilities, policy) {
  if (!isPlainObject(task) || !isPlainObject(capabilities)) return 'invalid-input';
  if (policy !== undefined && !isPlainObject(policy)) return 'invalid-input';

  if (
    !isNonEmptyString(task.app) ||
    !isNonEmptyString(task.verb) ||
    !EFFECT_SET.has(task.effect) ||
    (task.requiresVisualCheck !== undefined && typeof task.requiresVisualCheck !== 'boolean') ||
    !Array.isArray(task.supportsRoutes) ||
    task.supportsRoutes.length === 0 ||
    task.supportsRoutes.some((r) => typeof r !== 'string' || !ROUTE_SET.has(r))
  ) {
    return 'invalid-task';
  }

  if (
    !OS_SET.has(capabilities.os) ||
    !isPlainObject(capabilities.available) ||
    (capabilities.hasInteractiveLease !== undefined && typeof capabilities.hasInteractiveLease !== 'boolean') ||
    (capabilities.approvedScopes !== undefined &&
      (!Array.isArray(capabilities.approvedScopes) ||
        capabilities.approvedScopes.some((s) => !isNonEmptyString(s))))
  ) {
    return 'invalid-capabilities';
  }

  const pol = policy ?? {};
  if (
    (pol.allowSideEffects !== undefined && typeof pol.allowSideEffects !== 'boolean') ||
    (pol.allowVisualFallback !== undefined && typeof pol.allowVisualFallback !== 'boolean') ||
    (pol.allowWildcardScope !== undefined && typeof pol.allowWildcardScope !== 'boolean') ||
    (pol.maxLatencyBudgetMs !== undefined &&
      (typeof pol.maxLatencyBudgetMs !== 'number' ||
        !Number.isFinite(pol.maxLatencyBudgetMs) ||
        pol.maxLatencyBudgetMs <= 0))
  ) {
    return 'invalid-policy';
  }

  return null;
}

/**
 * Selects the highest-priority (fastest, most exact) permitted route on ROUTE_LADDER.
 * Fails closed when:
 * - a native-input route (keyboard, accessibility, pointer) has no interactive lease, for any effect;
 * - a send lacks allowSideEffects or an approved app-bound scope;
 * - a write lacks allowSideEffects === true, or an edit-copy runs with allowSideEffects === false;
 * - the input is invalid.
 */
export function selectRoute({ task, capabilities, policy = {} } = {}) {
  const validationError = validateSelectInput(task, capabilities, policy);
  if (validationError) {
    return { selected: null, reason: validationError, skipped: [] };
  }

  if (task.effect === 'send') {
    if (policy.allowSideEffects !== true) {
      return { selected: null, reason: 'unauthorized-send', skipped: [] };
    }
    if (!hasApprovedScope(task, capabilities.approvedScopes, policy.allowWildcardScope)) {
      return { selected: null, reason: 'unapproved-scope', skipped: [] };
    }
  } else if (task.effect === 'write' && policy.allowSideEffects !== true) {
    // M1: a write is never allowed by default.
    return { selected: null, reason: 'side-effects-disallowed', skipped: [] };
  } else if (task.effect === 'edit-copy' && policy.allowSideEffects === false) {
    return { selected: null, reason: 'side-effects-disallowed', skipped: [] };
  }

  const supported = new Set(task.supportsRoutes);
  const hasLease = capabilities.hasInteractiveLease === true;
  const allowVisual = policy.allowVisualFallback !== false;
  const maxBudget = policy.maxLatencyBudgetMs;

  const skipped = [];
  const eligible = [];
  let blockedByMissingLease = false;
  let blockedByBudget = false;
  let blockedByVisualPolicy = false;

  for (let rank = 0; rank < ROUTE_LADDER.length; rank++) {
    const route = ROUTE_LADDER[rank];
    if (!supported.has(route)) {
      skipped.push({ route, reason: 'unsupported-by-task' });
      continue;
    }
    if (capabilities.available[route] !== true) {
      skipped.push({ route, reason: 'unavailable' });
      continue;
    }
    if (route === 'pointer' && !allowVisual) {
      skipped.push({ route, reason: 'visual-fallback-disabled' });
      blockedByVisualPolicy = true;
      continue;
    }
    if (maxBudget !== undefined && ROUTE_BUDGET_MS[route] > maxBudget) {
      skipped.push({ route, reason: 'exceeds-latency-budget' });
      blockedByBudget = true;
      continue;
    }
    // H1: native input needs the lease whatever the effect, reads included.
    if (GUI_INPUT_ROUTES.has(route) && !hasLease) {
      skipped.push({ route, reason: 'missing-lease' });
      blockedByMissingLease = true;
      continue;
    }
    eligible.push({ route, rank });
  }

  if (eligible.length === 0) {
    const reason = blockedByMissingLease
      ? 'missing-lease'
      : blockedByBudget
        ? 'exceeds-latency-budget'
        : blockedByVisualPolicy
          ? 'visual-fallback-disabled'
          : 'no-available-route';
    return { selected: null, reason, skipped };
  }

  const winner = eligible[0];
  const fallbacks = eligible.slice(1).map((e) => e.route);
  const requiresVisualVerify = Boolean(task.requiresVisualCheck) || winner.route === 'pointer';
  const notes = isOfficeApp(task.app) ? getOfficeNotes(capabilities.os, winner.route) : [];

  return {
    selected: winner.route,
    rank: winner.rank,
    fallbacks,
    requiresVisualVerify,
    estimatedBudgetMs: ROUTE_BUDGET_MS[winner.route],
    skipped,
    notes,
  };
}

/**
 * "Learn once, then compile": promotes a repeated workflow to a strictly faster
 * (higher-priority) route ONLY when history proves at least one successful prior
 * run on currentRoute AND verifiedParity === true.
 * L1: when workflowId is given, only history entries with that exact workflowId count.
 */
export function compileFasterRoute({ history, currentRoute, candidateRoute, verifiedParity, workflowId } = {}) {
  if (typeof currentRoute !== 'string' || !ROUTE_SET.has(currentRoute)) {
    return { promoted: false, route: null, reason: 'invalid-current-route' };
  }
  if (typeof candidateRoute !== 'string' || !ROUTE_SET.has(candidateRoute)) {
    return { promoted: false, route: currentRoute, reason: 'invalid-candidate-route' };
  }
  if (!Array.isArray(history)) {
    return { promoted: false, route: currentRoute, reason: 'invalid-history' };
  }
  if (workflowId !== undefined && !isNonEmptyString(workflowId)) {
    return { promoted: false, route: currentRoute, reason: 'invalid-workflow-id' };
  }

  const priorSuccesses = history.filter(
    (entry) =>
      isPlainObject(entry) &&
      entry.ok === true &&
      entry.route === currentRoute &&
      (workflowId === undefined || entry.workflowId === workflowId),
  ).length;
  if (priorSuccesses < 1) {
    return { promoted: false, route: currentRoute, reason: 'insufficient-history' };
  }

  const currentRank = ROUTE_LADDER.indexOf(currentRoute);
  const candidateRank = ROUTE_LADDER.indexOf(candidateRoute);
  if (candidateRank >= currentRank) {
    return { promoted: false, route: currentRoute, reason: 'not-faster' };
  }

  if (verifiedParity !== true) {
    return { promoted: false, route: currentRoute, reason: 'parity-unverified' };
  }

  return {
    promoted: true,
    fromRoute: currentRoute,
    route: candidateRoute,
    fromRank: currentRank,
    rank: candidateRank,
    estimatedBudgetMs: ROUTE_BUDGET_MS[candidateRoute],
    priorSuccesses,
  };
}
