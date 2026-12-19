import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE_LADDER, selectRoute, compileFasterRoute } from '../route-ladder.mjs';

const allAvailable = (over = {}) => ({
  api: true,
  scripting: true,
  keyboard: true,
  accessibility: true,
  pointer: true,
  ...over,
});

test('exports frozen ROUTE_LADDER ordered fastest/most-exact first', () => {
  assert.deepEqual(ROUTE_LADDER, ['api', 'scripting', 'keyboard', 'accessibility', 'pointer']);
  assert.ok(Object.isFrozen(ROUTE_LADDER));
});

test('selects highest-priority route and falls back automatically when API is unconfigured', () => {
  const task = {
    app: 'Linear',
    verb: 'update-issue',
    effect: 'write',
    supportsRoutes: ['pointer', 'accessibility', 'keyboard', 'scripting', 'api'],
  };

  const fastest = selectRoute({
    task,
    capabilities: { os: 'macos', available: allAvailable(), hasInteractiveLease: true },
    policy: { allowSideEffects: true },
  });
  assert.equal(fastest.selected, 'api');
  assert.equal(fastest.rank, 0);
  assert.deepEqual(fastest.fallbacks, ['scripting', 'keyboard', 'accessibility', 'pointer']);
  assert.equal(fastest.requiresVisualVerify, false);
  assert.ok(fastest.estimatedBudgetMs > 0);
  assert.deepEqual(fastest.skipped, []);

  // API unconfigured -> falls back to scripting
  const fallback = selectRoute({
    task,
    capabilities: { os: 'linux', available: allAvailable({ api: false }), hasInteractiveLease: true },
    policy: { allowSideEffects: true },
  });
  assert.equal(fallback.selected, 'scripting');
  assert.equal(fallback.rank, 1);
  assert.deepEqual(fallback.fallbacks, ['keyboard', 'accessibility', 'pointer']);
  assert.deepEqual(fallback.skipped, [{ route: 'api', reason: 'unavailable' }]);
  assert.ok(fallback.estimatedBudgetMs > fastest.estimatedBudgetMs);
});

test('handles Excel/Office route ladder: Graph API -> Office.js/COM/AppleScript -> GUI dialog', () => {
  const cloudTask = {
    app: 'Excel',
    verb: 'update-range',
    effect: 'write',
    supportsRoutes: ['api', 'scripting', 'accessibility', 'pointer'],
  };

  // Cloud workbook prefers Graph Excel API
  const cloud = selectRoute({
    task: cloudTask,
    capabilities: { os: 'windows', available: allAvailable(), hasInteractiveLease: false },
    policy: { allowSideEffects: true },
  });
  assert.equal(cloud.selected, 'api');
  assert.equal(cloud.rank, 0);
  assert.deepEqual(cloud.fallbacks, ['scripting']); // accessibility & pointer excluded without lease
  assert.match(cloud.notes[0], /Graph Excel API/i);
  assert.match(cloud.notes[0], /Files\.ReadWrite/);

  // Local desktop Excel on Windows without Graph API -> scripting (Office.js / COM)
  const desktopWin = selectRoute({
    task: cloudTask,
    capabilities: { os: 'windows', available: allAvailable({ api: false }), hasInteractiveLease: true },
    policy: { allowSideEffects: true },
  });
  assert.equal(desktopWin.selected, 'scripting');
  assert.match(desktopWin.notes[0], /COM/);
  assert.match(desktopWin.notes[0], /unattended/i);

  // Local desktop Excel on macOS without Graph API -> scripting (Office.js / AppleScript)
  const desktopMac = selectRoute({
    task: cloudTask,
    capabilities: { os: 'macos', available: allAvailable({ api: false }), hasInteractiveLease: true },
    policy: { allowSideEffects: true },
  });
  assert.equal(desktopMac.selected, 'scripting');
  assert.match(desktopMac.notes[0], /AppleScript/);

  // Excel dialog / wizard with only GUI routes + lease -> accessibility with computer-use note
  const dialog = selectRoute({
    task: {
      app: 'Excel',
      verb: 'dismiss-import-wizard',
      effect: 'edit-copy',
      supportsRoutes: ['accessibility', 'pointer'],
    },
    capabilities: { os: 'windows', available: { accessibility: true, pointer: true }, hasInteractiveLease: true },
    policy: {},
  });
  assert.equal(dialog.selected, 'accessibility');
  assert.deepEqual(dialog.fallbacks, ['pointer']);
  assert.match(dialog.notes[0], /dialogs|computer use/i);
});

test('refuses GUI routes without interactive lease, including read-only GUI inspection (H1)', () => {
  for (const effect of ['edit-copy', 'write']) {
    const res = selectRoute({
      task: { app: 'Finder', verb: 'rename', effect, supportsRoutes: ['accessibility', 'pointer'] },
      capabilities: { os: 'macos', available: { accessibility: true, pointer: true }, hasInteractiveLease: false },
      policy: { allowSideEffects: true },
    });
    assert.equal(res.selected, null);
    assert.equal(res.reason, 'missing-lease');
    assert.deepEqual(res.skipped.filter((s) => s.reason === 'missing-lease').map((s) => s.route), [
      'accessibility',
      'pointer',
    ]);
  }

  // Track AJ H1: reading through the accessibility tree or pointer still drives the shared desktop.
  const readOnly = selectRoute({
    task: { app: 'Safari', verb: 'read-lead', effect: 'read', supportsRoutes: ['accessibility', 'pointer'] },
    capabilities: { os: 'macos', available: { accessibility: true, pointer: true }, hasInteractiveLease: false },
    policy: {},
  });
  assert.equal(readOnly.selected, null);
  assert.equal(readOnly.reason, 'missing-lease');

  const leased = selectRoute({
    task: { app: 'Safari', verb: 'read-lead', effect: 'read', supportsRoutes: ['accessibility', 'pointer'] },
    capabilities: { os: 'macos', available: { accessibility: true, pointer: true }, hasInteractiveLease: true },
    policy: {},
  });
  assert.equal(leased.selected, 'accessibility');
});

test('refuses unauthorized external send unless allowSideEffects and approved scope are both present', () => {
  const sendTask = {
    app: 'Mail',
    verb: 'send-report',
    effect: 'send',
    supportsRoutes: ['api', 'scripting'],
  };

  assert.equal(
    selectRoute({
      task: sendTask,
      capabilities: { os: 'macos', available: { api: true }, approvedScopes: ['mail:send-report'] },
      policy: {},
    }).reason,
    'unauthorized-send',
  );

  assert.equal(
    selectRoute({
      task: sendTask,
      capabilities: { os: 'macos', available: { api: true }, approvedScopes: ['other:scope'] },
      policy: { allowSideEffects: true },
    }).reason,
    'unapproved-scope',
  );

  const ok = selectRoute({
    task: sendTask,
    capabilities: { os: 'macos', available: { api: true }, approvedScopes: ['mail:send-report'] },
    policy: { allowSideEffects: true },
  });
  assert.equal(ok.selected, 'api');
});

test('tags visual verification, enforces latency budget and allowVisualFallback policy', () => {
  const fastWithVisual = selectRoute({
    task: {
      app: 'Excel',
      verb: 'format-summary',
      effect: 'edit-copy',
      requiresVisualCheck: true,
      supportsRoutes: ['api', 'pointer'],
    },
    capabilities: { os: 'windows', available: { api: true, pointer: true }, hasInteractiveLease: true },
    policy: {},
  });
  assert.equal(fastWithVisual.selected, 'api');
  assert.equal(fastWithVisual.requiresVisualVerify, true);

  const pointerOnly = selectRoute({
    task: { app: 'Canvas', verb: 'drag', effect: 'edit-copy', supportsRoutes: ['pointer'] },
    capabilities: { os: 'linux', available: { pointer: true }, hasInteractiveLease: true },
    policy: {},
  });
  assert.equal(pointerOnly.selected, 'pointer');
  assert.equal(pointerOnly.requiresVisualVerify, true);

  const noVisual = selectRoute({
    task: { app: 'Canvas', verb: 'drag', effect: 'edit-copy', supportsRoutes: ['pointer'] },
    capabilities: { os: 'linux', available: { pointer: true }, hasInteractiveLease: true },
    policy: { allowVisualFallback: false },
  });
  assert.equal(noVisual.selected, null);
  assert.equal(noVisual.reason, 'visual-fallback-disabled');

  const tightBudget = selectRoute({
    task: { app: 'Editor', verb: 'nudge', effect: 'edit-copy', supportsRoutes: ['accessibility', 'pointer'] },
    capabilities: { os: 'linux', available: { accessibility: true, pointer: true }, hasInteractiveLease: true },
    policy: { maxLatencyBudgetMs: 100 },
  });
  assert.equal(tightBudget.selected, null);
  assert.equal(tightBudget.reason, 'exceeds-latency-budget');
});

test('compileFasterRoute promotes only with prior history, strictly higher priority, and verifiedParity', () => {
  const history = [{ route: 'pointer', ok: true }, { route: 'pointer', ok: false }];

  const promoted = compileFasterRoute({
    history,
    currentRoute: 'pointer',
    candidateRoute: 'scripting',
    verifiedParity: true,
  });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.fromRoute, 'pointer');
  assert.equal(promoted.route, 'scripting');
  assert.equal(promoted.rank, 1);
  assert.equal(promoted.priorSuccesses, 1);

  // Parity gate blocks unverified or non-boolean truthy parity
  for (const verifiedParity of [false, undefined, null, 1, 'true']) {
    const blocked = compileFasterRoute({
      history,
      currentRoute: 'pointer',
      candidateRoute: 'api',
      verifiedParity,
    });
    assert.equal(blocked.promoted, false);
    assert.equal(blocked.route, 'pointer');
    assert.equal(blocked.reason, 'parity-unverified');
  }

  // Refuses equal or slower route
  const same = compileFasterRoute({
    history,
    currentRoute: 'pointer',
    candidateRoute: 'pointer',
    verifiedParity: true,
  });
  assert.equal(same.promoted, false);
  assert.equal(same.reason, 'not-faster');

  const slower = compileFasterRoute({
    history: [{ route: 'api', ok: true }],
    currentRoute: 'api',
    candidateRoute: 'accessibility',
    verifiedParity: true,
  });
  assert.equal(slower.promoted, false);
  assert.equal(slower.reason, 'not-faster');

  // Refuses without a verified prior run on currentRoute
  const noHist = compileFasterRoute({
    history: [{ route: 'pointer', ok: false }],
    currentRoute: 'pointer',
    candidateRoute: 'api',
    verifiedParity: true,
  });
  assert.equal(noHist.promoted, false);
  assert.equal(noHist.reason, 'insufficient-history');
});

// ---- Track AJ (Wave 16) regressions, 14 Dec 2026: H1, H2, M1 and L1 from the Track AD audit ----

const leaseCaps = (hasInteractiveLease, extra = {}) => ({
  os: 'macos',
  available: { keyboard: true },
  ...(hasInteractiveLease === undefined ? {} : { hasInteractiveLease }),
  ...extra,
});

test('H1: keyboard is native input and needs the interactive lease for every effect', () => {
  const cases = [
    ['read', {}],
    ['edit-copy', {}],
    ['write', { allowSideEffects: true }],
    ['send', { allowSideEffects: true }],
  ];
  for (const [effect, policy] of cases) {
    const task = { app: 'Mail', verb: 'compose', effect, supportsRoutes: ['keyboard'] };
    const approvedScopes = ['mail:compose'];
    for (const lease of [false, undefined]) {
      const blocked = selectRoute({ task, capabilities: leaseCaps(lease, { approvedScopes }), policy });
      assert.equal(blocked.selected, null, `${effect} lease=${lease}`);
      assert.equal(blocked.reason, 'missing-lease', `${effect} lease=${lease}`);
      assert.deepEqual(blocked.skipped.find((s) => s.route === 'keyboard'), { route: 'keyboard', reason: 'missing-lease' });
    }
    const leased = selectRoute({ task, capabilities: leaseCaps(true, { approvedScopes }), policy });
    assert.equal(leased.selected, 'keyboard', effect);
  }

  // Non-input routes still work without a lease; the keyboard is only skipped.
  const apiRead = selectRoute({
    task: { app: 'Mail', verb: 'list', effect: 'read', supportsRoutes: ['api', 'keyboard', 'pointer'] },
    capabilities: { os: 'linux', available: { api: true, keyboard: true, pointer: true } },
    policy: {},
  });
  assert.equal(apiRead.selected, 'api');
  assert.deepEqual(apiRead.fallbacks, []);
  assert.deepEqual(
    apiRead.skipped.filter((s) => s.reason === 'missing-lease').map((s) => s.route),
    ['keyboard', 'pointer'],
  );
});

test('H2: a caller-supplied task.scope never authorizes a send for a different app', () => {
  const mailSend = { app: 'Mail', verb: 'send-report', effect: 'send', supportsRoutes: ['api'] };
  const caps = (approvedScopes) => ({ os: 'macos', available: { api: true }, approvedScopes });
  const allow = { allowSideEffects: true };

  // The exploit from the audit: an approval for Notes, relabelled by the task, must not send Mail.
  const spoofed = selectRoute({ task: { ...mailSend, scope: 'notes:send' }, capabilities: caps(['notes:send']), policy: allow });
  assert.equal(spoofed.selected, null);
  assert.equal(spoofed.reason, 'unapproved-scope');

  // task.scope is ignored even when it matches an approved scope verbatim.
  const selfNamed = selectRoute({
    task: { ...mailSend, scope: 'other:scope' },
    capabilities: caps(['other:scope']),
    policy: allow,
  });
  assert.equal(selfNamed.reason, 'unapproved-scope');

  // App-bound grants work by verb or by effect, case-insensitively.
  for (const scopes of [['mail:send-report'], ['MAIL:Send-Report'], ['mail:send']]) {
    assert.equal(selectRoute({ task: mailSend, capabilities: caps(scopes), policy: allow }).selected, 'api', scopes[0]);
  }

  // A bare effect is not a wildcard unless the policy explicitly allows wildcard scopes.
  assert.equal(selectRoute({ task: mailSend, capabilities: caps(['send']), policy: allow }).reason, 'unapproved-scope');
  assert.equal(
    selectRoute({ task: mailSend, capabilities: caps(['send']), policy: { ...allow, allowWildcardScope: true } }).selected,
    'api',
  );
  // An explicit '*:*' grant is the only wildcard that needs no policy flag.
  assert.equal(selectRoute({ task: mailSend, capabilities: caps(['*:*']), policy: allow }).selected, 'api');

  for (const allowWildcardScope of ['yes', 1, null]) {
    assert.equal(
      selectRoute({ task: mailSend, capabilities: caps(['send']), policy: { ...allow, allowWildcardScope } }).reason,
      'invalid-policy',
    );
  }
});

test('M1: writes need allowSideEffects === true; edit-copy is refused when side effects are disallowed', () => {
  const caps = { os: 'linux', available: { api: true } };
  const task = (effect) => ({ app: 'Linear', verb: 'update-issue', effect, supportsRoutes: ['api'] });

  for (const policy of [undefined, {}, { allowSideEffects: false }]) {
    const res = selectRoute({ task: task('write'), capabilities: caps, ...(policy ? { policy } : {}) });
    assert.deepEqual(res, { selected: null, reason: 'side-effects-disallowed', skipped: [] }, JSON.stringify(policy));
  }
  assert.equal(selectRoute({ task: task('write'), capabilities: caps, policy: { allowSideEffects: true } }).selected, 'api');

  assert.deepEqual(selectRoute({ task: task('edit-copy'), capabilities: caps, policy: { allowSideEffects: false } }), {
    selected: null,
    reason: 'side-effects-disallowed',
    skipped: [],
  });
  assert.equal(selectRoute({ task: task('edit-copy'), capabilities: caps, policy: {} }).selected, 'api');
  assert.equal(selectRoute({ task: task('edit-copy'), capabilities: caps, policy: { allowSideEffects: true } }).selected, 'api');

  // Reads are never side effects.
  assert.equal(selectRoute({ task: task('read'), capabilities: caps, policy: { allowSideEffects: false } }).selected, 'api');
});

test('L1: compileFasterRoute counts only history from the given workflowId', () => {
  const base = { currentRoute: 'pointer', candidateRoute: 'api', verifiedParity: true };
  const unrelated = [
    { route: 'pointer', ok: true, workflowId: 'wf-other' },
    { route: 'pointer', ok: true },
    { route: 'pointer', ok: false, workflowId: 'wf-invoice' },
  ];

  const blocked = compileFasterRoute({ ...base, history: unrelated, workflowId: 'wf-invoice' });
  assert.equal(blocked.promoted, false);
  assert.equal(blocked.reason, 'insufficient-history');

  const own = compileFasterRoute({
    ...base,
    history: [...unrelated, { route: 'pointer', ok: true, workflowId: 'wf-invoice' }],
    workflowId: 'wf-invoice',
  });
  assert.equal(own.promoted, true);
  assert.equal(own.priorSuccesses, 1);

  // Without workflowId the legacy behaviour is unchanged.
  assert.equal(compileFasterRoute({ ...base, history: unrelated }).priorSuccesses, 2);

  for (const workflowId of ['', '   ', 42, null]) {
    const res = compileFasterRoute({ ...base, history: unrelated, workflowId });
    assert.equal(res.promoted, false);
    assert.equal(res.reason, 'invalid-workflow-id');
  }
});
