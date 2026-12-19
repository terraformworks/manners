import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { projectUIA } from "../windows/uia.mjs";

function makeSnapshot(overrides = {}) {
  const app = overrides.app ?? "excel.exe";
  const windowTitle = overrides.window ?? "Inventory.xlsx - Excel";
  const processId = overrides.processId ?? 4200;
  const windowHandle =
    "windowHandle" in overrides ? overrides.windowHandle : "0x0010A4B0";
  const generation = overrides.generation ?? 7;
  const frame = overrides.frame ?? 42;
  const desktop =
    "desktop" in overrides ? overrides.desktop : { name: "Default" };
  const bounds = "bounds" in overrides ? overrides.bounds : [0, 0, 1280, 800];
  const desktopName =
    desktop && typeof desktop === "object" && typeof desktop.name === "string"
      ? desktop.name
      : "Default";

  const base = {
    app,
    window: windowTitle,
    processId,
    ...(windowHandle !== undefined ? { windowHandle } : {}),
    generation,
    frame,
    scale: 1,
    desktop,
    session: { active: true, generation, id: "sess-1", expectedId: "sess-1" },
    bounds,
    ownership: {
      focusProcessId: processId,
      ...(windowHandle !== undefined ? { focusWindowHandle: windowHandle } : {}),
      modalOwnerProcessId: null,
      modalOwnerWindowHandle: null,
    },
    before: {
      app,
      window: windowTitle,
      processId,
      ...(windowHandle !== undefined ? { windowHandle } : {}),
      generation,
      desktopName,
      modalOwnerProcessId: null,
    },
    after: {
      app,
      window: windowTitle,
      processId,
      ...(windowHandle !== undefined ? { windowHandle } : {}),
      generation,
      desktopName,
      modalOwnerProcessId: null,
    },
    tree: {
      controlType: "ControlType.Window",
      name: windowTitle,
      rect: bounds,
      children: [
        {
          controlType: "ControlType.Button",
          automationId: "SaveBtn",
          name: "Save",
          rect: [24, 48, 96, 32],
        },
      ],
    },
  };

  return { ...base, ...overrides };
}

describe("projectUIA — scale", () => {
  it("accepts positive finite Windows DPI scales and clips physical rects cleanly", () => {
    for (const scale of [1, 1.25, 1.5, 2, 2.25]) {
      const snap = makeSnapshot({
        scale,
        bounds: [0, 0, 1500, 1000],
        tree: {
          controlType: "ControlType.Window",
          rect: [0, 0, 1500, 1000],
          children: [
            {
              controlType: "ControlType.Button",
              automationId: "CellD18",
              name: "Counted Units",
              rect: [1440.5, 960.25, 100, 80],
            },
          ],
        },
      });
      const res = projectUIA(snap);
      assert.ok(res !== null, `expected valid projection at scale ${scale}`);
      assert.equal(res.targets.length, 1);
      assert.deepEqual(res.targets[0].rect, [1440.5, 960.25, 59.5, 39.75]);
    }
  });

  it("rejects zero, negative, non-finite, and non-numeric scales", () => {
    for (const badScale of [
      0,
      -0,
      -1,
      -1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "1.5",
      null,
      true,
      {},
    ]) {
      assert.equal(
        projectUIA(makeSnapshot({ scale: badScale })),
        null,
        `expected null for scale=${String(badScale)}`,
      );
    }
  });

  it("rejects malformed or degenerate geometry under HiDPI scale", () => {
    const badRects = [
      [10, 10, 0, 40],
      [10, 10, 40, -1],
      [Number.NaN, 10, 40, 40],
      [10, 10, Number.POSITIVE_INFINITY, 40],
      { x: 10, y: 10, width: 40, height: 40, left: 10, top: 10, right: 50, bottom: 50 },
    ];
    for (const rect of badRects) {
      const snap = makeSnapshot({
        scale: 1.5,
        tree: {
          controlType: "ControlType.Window",
          rect: [0, 0, 1280, 800],
          children: [{ controlType: "ControlType.Button", name: "Bad", rect }],
        },
      });
      assert.equal(projectUIA(snap), null);
    }
  });

  it("rejects a mid-capture DPI scale change across before/after brackets", () => {
    const base = makeSnapshot({ scale: 1.5 });
    const snap = makeSnapshot({
      scale: 1.5,
      before: { ...base.before, scale: 1.0 },
      after: { ...base.after, scale: 1.5 },
    });
    assert.equal(
      projectUIA(snap),
      null,
      "mid-capture DPI scale transition must invalidate snapshot",
    );
  });
});

describe("projectUIA — negative monitor", () => {
  it("projects and clips XYWH and LTRB rects on a negative-origin secondary monitor", () => {
    const snap = makeSnapshot({
      scale: 1.5,
      bounds: [-1920, -1080, 1920, 1080],
      tree: {
        controlType: "ControlType.Window",
        rect: [-1920, -1080, 1920, 1080],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "NegXYWH",
            name: "Left Monitor Save",
            rect: [-1800, -900, 140, 40],
          },
          {
            controlType: "ControlType.Button",
            automationId: "NegLTRB",
            name: "Left Monitor Cancel",
            boundingRectangle: {
              left: -1600,
              top: -800,
              right: -1450,
              bottom: -760,
            },
          },
          {
            controlType: "ControlType.Button",
            automationId: "NegClipped",
            name: "Edge Button",
            rect: [-1950, -1100, 100, 60],
          },
          {
            controlType: "ControlType.Button",
            automationId: "SeamTouch",
            name: "Origin Seam",
            rect: [-100, -40, 100, 40],
          },
        ],
      },
    });

    const res = projectUIA(snap);
    assert.ok(res !== null);
    assert.deepEqual(
      res.targets.map((t) => [t.id, t.rect]),
      [
        ["aid:NegXYWH", [-1800, -900, 140, 40]],
        ["aid:NegLTRB", [-1600, -800, 150, 40]],
        ["aid:NegClipped", [-1920, -1080, 70, 40]],
        ["aid:SeamTouch", [-100, -40, 100, 40]],
      ],
    );
  });

  it("projects targets spanning negative and primary monitors without -0 artifacts", () => {
    const snap = makeSnapshot({
      bounds: [-600, -200, 1200, 800],
      tree: {
        controlType: "ControlType.Window",
        rect: [-600, -200, 1200, 800],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "Bridge",
            name: "Across Monitors",
            rect: [-40, -10, 100, 40],
          },
        ],
      },
    });
    const res = projectUIA(snap);
    assert.ok(res !== null);
    assert.deepEqual(res.targets[0].rect, [-40, -10, 100, 40]);

    const zeroSeam = makeSnapshot({
      bounds: [-0, 0, 600, 400],
      tree: {
        controlType: "ControlType.Window",
        rect: [-0, 0, 600, 400],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "ZeroSeam",
            name: "Zero Seam",
            rect: [-50, -0, 100, 40],
          },
        ],
      },
    });
    const zeroRes = projectUIA(zeroSeam);
    assert.ok(zeroRes !== null);
    assert.deepEqual(zeroRes.targets[0].rect, [0, 0, 50, 40]);
    assert.equal(Object.is(zeroRes.targets[0].rect[0], 0), true);
    assert.equal(Object.is(zeroRes.targets[0].rect[1], 0), true);
  });

  it("rejects inverted LTRB and out-of-window targets on negative monitors", () => {
    const inverted = makeSnapshot({
      bounds: [-1920, -1080, 1920, 1080],
      tree: {
        controlType: "ControlType.Window",
        rect: [-1920, -1080, 1920, 1080],
        children: [
          {
            controlType: "ControlType.Button",
            name: "Inverted",
            boundingRectangle: { left: -1450, top: -800, right: -1600, bottom: -760 },
          },
        ],
      },
    });
    assert.equal(projectUIA(inverted), null);

    const wrongMonitorTarget = makeSnapshot({
      bounds: [-1920, 0, 1200, 800],
      tree: {
        controlType: "ControlType.Window",
        rect: [-1920, 0, 1200, 800],
        children: [
          {
            controlType: "ControlType.Button",
            name: "Off-Window Primary Target",
            rect: [200, 200, 100, 40],
          },
        ],
      },
    });
    assert.equal(projectUIA(wrongMonitorTarget), null);
  });

  it("does not emit child targets outside root window rect when snapshot bounds are wider", () => {
    const snap = makeSnapshot({
      bounds: [-1920, 0, 1920, 1080],
      tree: {
        controlType: "ControlType.Window",
        rect: [-1800, 100, 800, 600],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "EscapedBtn",
            name: "Outside Root Window",
            rect: [-1900, 10, 60, 30],
          },
        ],
      },
    });
    const res = projectUIA(snap);
    assert.ok(
      res === null || res.targets.length === 0,
      "targets outside root UIA window rect must be rejected or clipped out",
    );
  });
});

describe("projectUIA — secure input", () => {
  it("omits password controls and nested subtrees while preserving safe siblings", () => {
    const snap = makeSnapshot({
      tree: {
        controlType: "ControlType.Window",
        name: "Account Sign In",
        rect: [0, 0, 1280, 800],
        children: [
          {
            controlType: "ControlType.Edit",
            automationId: "pwFlag",
            name: "SECRET_1",
            isPassword: true,
            rect: [20, 20, 200, 30],
            children: [
              {
                controlType: "ControlType.Button",
                automationId: "pwNested",
                name: "SECRET_CHILD",
                rect: [190, 22, 24, 24],
              },
            ],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwShort",
            name: "SECRET_2",
            password: true,
            rect: [20, 60, 200, 30],
          },
          {
            controlType: "PasswordBox",
            automationId: "pwRole",
            name: "SECRET_3",
            rect: [20, 100, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwInputType",
            name: "SECRET_4",
            inputType: "password",
            rect: [20, 140, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwValueType",
            name: "SECRET_5",
            valueType: "password",
            rect: [20, 180, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwStateObj",
            name: "SECRET_6",
            state: { isPassword: true },
            rect: [20, 220, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwStateArr",
            name: "SECRET_7",
            states: ["password"],
            rect: [20, 260, 200, 30],
          },
          {
            controlType: "ControlType.Button",
            automationId: "SignInBtn",
            name: "Sign In",
            rect: [20, 320, 120, 36],
          },
        ],
      },
    });

    const res = projectUIA(snap);
    assert.ok(res !== null);
    assert.deepEqual(res.targets, [
      {
        id: "aid:SignInBtn",
        label: "Sign In",
        role: "button",
        rect: [20, 320, 120, 36],
      },
    ]);
  });

  it("returns null when the root node is a password or protected control", () => {
    const protectedRoots = [
      { controlType: "PasswordBox", rect: [0, 0, 400, 200] },
      { controlType: "ControlType.Window", isPassword: true, rect: [0, 0, 400, 200] },
      { controlType: "ControlType.Window", isContentProtected: true, rect: [0, 0, 400, 200] },
      { controlType: "ControlType.Window", classification: "credential", rect: [0, 0, 400, 200] },
      { controlType: "ControlType.Window", elevated: true, rect: [0, 0, 400, 200] },
      { controlType: "ControlType.Window", uac: true, rect: [0, 0, 400, 200] },
    ];
    for (const tree of protectedRoots) {
      assert.equal(projectUIA(makeSnapshot({ tree })), null);
    }
  });

  it("omits nodes marked sensitive, redacted, elevated, or uac via state/states", () => {
    const snap = makeSnapshot({
      tree: {
        controlType: "ControlType.Window",
        rect: [0, 0, 1280, 800],
        children: [
          {
            controlType: "ControlType.Edit",
            automationId: "stSensitive",
            name: "API Key",
            state: { sensitive: true },
            rect: [20, 20, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "stRedacted",
            name: "Token",
            state: { redacted: true },
            rect: [20, 60, 200, 30],
          },
          {
            controlType: "ControlType.Button",
            automationId: "stElevated",
            name: "Admin Action",
            state: { elevated: true },
            rect: [20, 100, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "arrSensitive",
            name: "Recovery Code",
            states: ["sensitive"],
            rect: [20, 140, 200, 30],
          },
          {
            controlType: "ControlType.Button",
            automationId: "arrUac",
            name: "UAC Shield",
            states: ["uac"],
            rect: [20, 180, 200, 30],
          },
        ],
      },
    });
    const res = projectUIA(snap);
    assert.ok(
      res === null || res.targets.length === 0,
      "state/states sensitive, redacted, elevated, and uac controls must not be emitted",
    );
  });

  it("fails closed on malformed non-boolean password, protected, and scope flags", () => {
    assert.equal(projectUIA(makeSnapshot({ protected: "true" })), null);
    assert.equal(projectUIA(makeSnapshot({ scoped: 0 })), null);
    assert.equal(projectUIA(makeSnapshot({ inScope: null })), null);

    const malformedPwNode = makeSnapshot({
      tree: {
        controlType: "ControlType.Window",
        rect: [0, 0, 1280, 800],
        children: [
          {
            controlType: "ControlType.Edit",
            automationId: "pwNum",
            name: "PIN",
            isPassword: 1,
            rect: [20, 20, 200, 30],
          },
          {
            controlType: "ControlType.Edit",
            automationId: "pwStr",
            name: "Passphrase",
            isPassword: "true",
            rect: [20, 60, 200, 30],
          },
        ],
      },
    });
    const res = projectUIA(malformedPwNode);
    assert.ok(
      res === null || res.targets.length === 0,
      "non-boolean truthy isPassword must not leak as an editable target",
    );
  });
});

describe("projectUIA — stale ownership", () => {
  it("rejects inactive, stale, revoked, and generation/frame/id/epoch mismatched sessions", () => {
    const staleSessions = [
      null,
      { active: false },
      { active: 1 },
      { active: true, stale: true },
      { active: true, expired: true },
      { active: true, revoked: true },
      { active: true, generation: 6 },
      { active: true, expectedGeneration: 8 },
      { active: true, minGeneration: 8 },
      { active: true, minFrame: 43 },
      { active: true, id: "sess-old", expectedId: "sess-new" },
      { active: true, epoch: 1, expectedEpoch: 2 },
      { active: true, capturedAtMs: 5_000, expiresAtMs: 4_000 },
      { active: true, capturedAtMs: 1_000, nowMs: 6_001, maxAgeMs: 5_000 },
      { active: true, capturedAtMs: 5_000, nowMs: 4_000, maxAgeMs: 5_000 },
    ];
    for (const session of staleSessions) {
      assert.equal(projectUIA(makeSnapshot({ session })), null);
    }
    assert.equal(
      projectUIA(makeSnapshot({ frame: "frame-42", session: { active: true, minFrame: 1 } })),
      null,
    );
  });

  it("rejects an expired lease when nowMs exceeds expiresAtMs or precedes capturedAtMs", () => {
    assert.equal(
      projectUIA(
        makeSnapshot({
          session: {
            active: true,
            generation: 7,
            capturedAtMs: 1_000,
            expiresAtMs: 2_000,
            nowMs: 5_000,
          },
        }),
      ),
      null,
      "session with nowMs > expiresAtMs must be rejected even without maxAgeMs",
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          session: {
            active: true,
            generation: 7,
            capturedAtMs: 1_000,
            expiresAtMs: 2_000,
            nowMs: 5_000,
            maxAgeMs: 10_000,
          },
        }),
      ),
      null,
      "session with nowMs > expiresAtMs must be rejected even when within maxAgeMs",
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          session: {
            active: true,
            generation: 7,
            capturedAtMs: 5_000,
            nowMs: 1_000,
          },
        }),
      ),
      null,
      "future-dated capturedAtMs > nowMs must be rejected",
    );
  });

  it("rejects focus, modal, elevated-foreground, ambiguity, and before/after ownership drift", () => {
    const base = makeSnapshot();
    const badOwnerships = [
      { ...base.ownership, ambiguous: true },
      { ...base.ownership, elevatedForeground: true },
      { ...base.ownership, focusProcessId: 9999 },
      { ...base.ownership, focusWindowHandle: "0xDEADBEEF" },
      { ...base.ownership, modalOwnerProcessId: 9999 },
      { ...base.ownership, modalOwnerWindowHandle: "0xDEADBEEF" },
      { ...base.ownership, candidateWindows: [] },
      { ...base.ownership, candidateWindows: ["0x0010A4B0", "0x0010A4B1"] },
      { ...base.ownership, owners: [] },
      { ...base.ownership, owners: [4200, 9999] },
    ];
    for (const ownership of badOwnerships) {
      assert.equal(projectUIA(makeSnapshot({ ownership })), null);
    }

    assert.equal(
      projectUIA(
        makeSnapshot({
          windowHandle: undefined,
          ownership: { focusProcessId: 4200, focusWindowHandle: "0x0010A4B0" },
        }),
      ),
      null,
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          before: { ...base.before, processId: 4200 },
          after: { ...base.after, processId: 9999 },
        }),
      ),
      null,
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          before: { ...base.before, generation: 6 },
          after: { ...base.after, generation: 7 },
        }),
      ),
      null,
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          before: { ...base.before, modalOwnerProcessId: null },
          after: { ...base.after, modalOwnerProcessId: 4200 },
        }),
      ),
      null,
    );
  });

  it("rejects sole candidateWindows or owners entry that does not match live window/process", () => {
    const base = makeSnapshot();
    assert.equal(
      projectUIA(
        makeSnapshot({
          ownership: { ...base.ownership, candidateWindows: ["0x99999999"] },
        }),
      ),
      null,
      "mismatched sole candidateWindow must be rejected",
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          ownership: { ...base.ownership, owners: [9999] },
        }),
      ),
      null,
      "mismatched sole owner must be rejected",
    );
  });

  it("rejects asymmetric mid-capture modal transitions and live-vs-bracket modal conflicts", () => {
    const beforeOmittedModal = {
      app: "excel.exe",
      window: "Inventory.xlsx - Excel",
      processId: 4200,
      windowHandle: "0x0010A4B0",
      generation: 7,
      desktopName: "Default",
    };
    assert.equal(
      projectUIA(
        makeSnapshot({
          before: beforeOmittedModal,
          after: { ...beforeOmittedModal, modalOwnerProcessId: 4200 },
        }),
      ),
      null,
      "omitted before.modalOwnerProcessId with populated after.modalOwnerProcessId indicates mid-capture modal change",
    );

    assert.equal(
      projectUIA(
        makeSnapshot({
          ownership: {
            focusProcessId: 4200,
            focusWindowHandle: "0x0010A4B0",
            modalOwnerProcessId: 4200,
          },
          before: { ...beforeOmittedModal, modalOwnerProcessId: null },
          after: { ...beforeOmittedModal, modalOwnerProcessId: null },
        }),
      ),
      null,
      "live modalOwnerProcessId disagreeing with before/after brackets must be rejected",
    );
  });

  it("drops cross-process, cross-origin, and unattributed-frame child subtrees while keeping scoped siblings", () => {
    const mixedChildren = makeSnapshot({
      allowedOrigins: ["https://allowed.example"],
      origin: "https://allowed.example",
      tree: {
        controlType: "ControlType.Window",
        rect: [0, 0, 1280, 800],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "ForeignPid",
            name: "Other Process",
            processId: 9999,
            rect: [10, 10, 100, 30],
          },
          {
            controlType: "ControlType.Button",
            automationId: "ForeignOrigin",
            name: "Forbidden Frame",
            origin: "https://evil.example",
            rect: [10, 50, 100, 30],
          },
          {
            controlType: "ControlType.IFrame",
            automationId: "UnattributedFrame",
            rect: [10, 90, 200, 100],
            children: [
              {
                controlType: "ControlType.Button",
                automationId: "InsideUnknownFrame",
                name: "Leaked",
                rect: [20, 100, 80, 30],
              },
            ],
          },
          {
            controlType: "ControlType.Button",
            automationId: "ScopedOk",
            name: "Allowed Button",
            origin: "https://allowed.example",
            rect: [10, 210, 120, 32],
          },
        ],
      },
    });
    const res = projectUIA(mixedChildren);
    assert.ok(res !== null);
    assert.deepEqual(
      res.targets.map((t) => t.id),
      ["aid:ScopedOk"],
    );
  });

  it("withholds unattributed non-frame targets when allowedOrigins is set without top-level origin", () => {
    const missingTopOrigin = makeSnapshot({
      app: "msedge.exe",
      window: "Catalog - Edge",
      allowedOrigins: ["https://allowed.example"],
      tree: {
        controlType: "ControlType.Window",
        rect: [0, 0, 1280, 800],
        children: [
          {
            controlType: "ControlType.Button",
            automationId: "UnboundBtn",
            name: "Submit",
            rect: [40, 40, 100, 32],
          },
        ],
      },
    });
    const unboundRes = projectUIA(missingTopOrigin);
    assert.ok(
      unboundRes === null || unboundRes.targets.length === 0,
      "missing top-level origin under allowedOrigins must withhold unattributed targets",
    );
  });
});

describe("projectUIA — protected desktop", () => {
  it("rejects secure, locked, elevated, disconnected, switched, and Winlogon desktops", () => {
    const protectedDesktops = [
      { name: "Winlogon" },
      { name: "WinSta0\\Winlogon" },
      { name: "Disconnect" },
      { name: "Screen-saver" },
      { name: "Default", secure: true },
      { name: "Default", isSecure: true },
      { name: "Default", locked: true },
      { name: "Default", elevated: true },
      { name: "Default", disconnected: true },
      { name: "Default", switched: true },
      { name: "Default", protected: true },
      { name: "Default", secure: 1 },
      { name: "Default", locked: "true" },
      { name: "Default", switched: null },
      { name: "Default", protected: {} },
    ];
    for (const desktop of protectedDesktops) {
      assert.equal(projectUIA(makeSnapshot({ desktop })), null);
    }

    const base = makeSnapshot();
    assert.equal(
      projectUIA(makeSnapshot({ before: { ...base.before, desktopName: "Winlogon" } })),
      null,
    );
    assert.equal(
      projectUIA(makeSnapshot({ after: { ...base.after, desktopName: "Winlogon" } })),
      null,
    );
  });

  it("rejects protected UAC, logon, lock, and credential-broker apps", () => {
    for (const app of [
      "consent.exe",
      "CONSENT.EXE",
      "logonui.exe",
      "LockApp.exe",
      "CredentialUIBroker.exe",
    ]) {
      assert.equal(projectUIA(makeSnapshot({ app })), null);
    }
  });

  it("rejects path-qualified, extensionless, and winlogon protected system apps", () => {
    for (const app of [
      "C:\\Windows\\System32\\consent.exe",
      "C:\\Windows\\System32\\LogonUI.exe",
      "consent",
      "LogonUI",
      "LockApp",
      "CredentialUIBroker",
      "winlogon.exe",
    ]) {
      assert.equal(
        projectUIA(makeSnapshot({ app })),
        null,
        `protected system app "${app}" must be rejected`,
      );
    }
  });
});

describe("projectUIA — unknown desktop", () => {
  it("rejects missing, non-object, empty, non-Default, and NUL-suffixed desktop metadata", () => {
    const unknownDesktops = [
      undefined,
      null,
      "Default",
      [],
      {},
      { name: "" },
      { name: "   " },
      { name: null },
      { name: 0 },
      { name: "unknown" },
      { name: "Unknown" },
      { name: "CustomDesktop" },
      { name: "Session0" },
      { name: "Service-0x0-3e7$" },
      { name: "WinSta0\\Default" },
      { name: "Default\u0000" },
    ];
    for (const desktop of unknownDesktops) {
      assert.equal(
        projectUIA(makeSnapshot({ desktop })),
        null,
        `expected null for unknown desktop=${JSON.stringify(desktop)}`,
      );
    }
  });

  it("accepts explicit Default desktop with normalized casing/whitespace when safe", () => {
    const res = projectUIA(
      makeSnapshot({
        desktop: {
          name: "  DEFAULT  ",
          secure: false,
          isSecure: false,
          locked: false,
          elevated: false,
          disconnected: false,
          switched: false,
          protected: false,
        },
      }),
    );
    assert.ok(res !== null);
    assert.equal(res.app, "excel.exe");
    assert.equal(res.generation, 7);
    assert.equal(res.frame, 42);
    assert.equal(res.targets.length, 1);
    assert.deepEqual(res.targets[0], {
      id: "aid:SaveBtn",
      label: "Save",
      role: "button",
      rect: [24, 48, 96, 32],
    });
  });
});
