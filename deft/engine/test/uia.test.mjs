import test from "node:test";
import assert from "node:assert/strict";
import { projectUIA } from "../windows/uia.mjs";

function makeSnapshot(overrides = {}) {
  const base = {
    app: "EXCEL.EXE",
    window: "Inventory.xlsx - Excel",
    processId: 4200,
    windowHandle: "0x001A04B2",
    generation: 4,
    frame: 12,
    desktop: { name: "Default", secure: false },
    session: {
      active: true,
      id: "sess-win-1",
      expectedId: "sess-win-1",
      generation: 4,
      expectedGeneration: 4,
      epoch: 2,
      expectedEpoch: 2,
      capturedAtMs: 1000,
      expiresAtMs: 5000,
    },
    bounds: [0, 0, 1280, 720],
    scale: 1.5,
    ownership: {
      ambiguous: false,
      focusProcessId: 4200,
      focusWindowHandle: "0x001A04B2",
      modalOwnerProcessId: null,
      candidateWindows: ["0x001A04B2"],
    },
    before: {
      app: "EXCEL.EXE",
      window: "Inventory.xlsx - Excel",
      processId: 4200,
      windowHandle: "0x001A04B2",
      generation: 4,
      desktopName: "Default",
      modalOwnerProcessId: null,
    },
    after: {
      app: "EXCEL.EXE",
      window: "Inventory.xlsx - Excel",
      processId: 4200,
      windowHandle: "0x001A04B2",
      generation: 4,
      desktopName: "Default",
      modalOwnerProcessId: null,
    },
    tree: {
      controlType: "Window",
      name: "Inventory.xlsx - Excel",
      rect: [0, 0, 1280, 720],
      children: [
        {
          controlType: "ToolBar",
          name: "Quick Access Toolbar",
          rect: { x: 0, y: 0, width: 400, height: 32 },
          children: [
            {
              runtimeId: [42, 4200, 1],
              automationId: "FileSave",
              controlType: "ControlType.Button",
              name: "  Save \n Workbook  ",
              value: "synthetic-never-exposed",
              rect: [12, 4, 28, 24],
            },
            {
              automationId: "FileTab",
              controlType: "UIA_MenuItemControlTypeId",
              name: "File\tMenu",
              boundingRectangle: { left: 48, top: 4, right: 108, bottom: 28 },
            },
          ],
        },
        {
          controlType: "DataGrid",
          name: "Sheet1",
          rect: [0, 80, 1280, 640],
          children: [
            {
              id: "cell-C4",
              controlType: "DataItem",
              name: "C4",
              value: "17",
              rect: { x: 240, y: 210, width: 96, height: 22 },
            },
            {
              controlType: "DataItem",
              name: "Scrolled Row",
              rect: [240, 710, 96, 22],
            },
            {
              controlType: "DataItem",
              name: "Offscreen Row",
              isOffscreen: true,
              rect: [0, 0, 0, 0],
            },
          ],
        },
      ],
    },
  };

  return { ...base, ...overrides };
}

function deepFreeze(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) {
    deepFreeze(val);
  }
  return obj;
}

test("normalizes a valid synthetic Windows UIA tree to canonical output", () => {
  const snapshot = makeSnapshot({
    app: "  EXCEL.EXE  ",
    window: "  Inventory.xlsx - Excel  ",
  });
  const result = projectUIA(snapshot);

  assert.deepStrictEqual(result, {
    app: "EXCEL.EXE",
    window: "Inventory.xlsx - Excel",
    generation: 4,
    frame: 12,
    targets: [
      {
        id: "uia:42.4200.1",
        label: "Save Workbook",
        role: "button",
        rect: [12, 4, 28, 24],
      },
      {
        id: "aid:FileTab",
        label: "File Menu",
        role: "menuitem",
        rect: [48, 4, 60, 24],
      },
      {
        id: "cell-C4",
        label: "C4",
        role: "dataitem",
        rect: [240, 210, 96, 22],
      },
      {
        id: "path:1.1",
        label: "Scrolled Row",
        role: "dataitem",
        rect: [240, 710, 96, 10],
      },
    ],
  });

  assert.deepStrictEqual(Object.keys(result), [
    "app",
    "window",
    "generation",
    "frame",
    "targets",
  ]);
  for (const target of result.targets) {
    assert.deepStrictEqual(Object.keys(target), ["id", "label", "role", "rect"]);
  }
});

test("preserves negative desktop origins, disambiguates duplicate IDs, supports leaf Document, and does not mutate input", () => {
  const snapshot = deepFreeze({
    app: "notepad.exe",
    window: "Draft.txt - Notepad",
    processId: 7100,
    generation: 0,
    frame: "frame-001",
    desktop: { name: "default" },
    session: { active: true, generation: 0 },
    tree: {
      controlType: "Window",
      name: "Draft.txt - Notepad",
      rect: [-1920, -200, 1920, 1080],
      children: [
        {
          controlType: "List",
          children: [
            {
              automationId: "RowAction",
              controlType: "Button",
              name: "Apply",
              rect: [-1850, -150, 80, 28],
            },
            {
              automationId: "RowAction",
              controlType: "Button",
              name: "Apply",
              rect: [-1850, -110, 80, 28],
            },
          ],
        },
        {
          id: "editor-body",
          controlType: "Document",
          name: "Text Editor",
          rect: [-1800, 0, 600, 400],
        },
      ],
    },
  });

  const result = projectUIA(snapshot);
  assert.deepStrictEqual(result, {
    app: "notepad.exe",
    window: "Draft.txt - Notepad",
    generation: 0,
    frame: "frame-001",
    targets: [
      {
        id: "aid:RowAction",
        label: "Apply",
        role: "button",
        rect: [-1850, -150, 80, 28],
      },
      {
        id: "aid:RowAction@0.1",
        label: "Apply",
        role: "button",
        rect: [-1850, -110, 80, 28],
      },
      {
        id: "editor-body",
        label: "Text Editor",
        role: "document",
        rect: [-1800, 0, 600, 400],
      },
    ],
  });
});

test("returns null on insecure desktop states and protected system credential hosts", () => {
  const cases = [
    { desktop: undefined },
    { desktop: { name: "Winlogon", secure: false } },
    { desktop: { name: "Screen-saver", secure: false } },
    { desktop: { name: "Default", secure: true } },
    { desktop: { name: "Default", isSecure: true } },
    { desktop: { name: "Default", locked: true } },
    { desktop: { name: "Default", elevated: true } },
    { desktop: { name: "Default", disconnected: true } },
    { desktop: { name: "Default", switched: true } },
    { desktop: { name: "Default", protected: true } },
    { app: "consent.exe", before: undefined, after: undefined },
    { app: "LogonUI.exe", before: undefined, after: undefined },
    { app: "CredentialUIBroker.exe", before: undefined, after: undefined },
  ];

  for (const overrides of cases) {
    assert.strictEqual(projectUIA(makeSnapshot(overrides)), null);
  }
});

test("returns null on ownership ambiguity and capture bracket drift", () => {
  const cases = [
    { ownership: { ambiguous: true } },
    { ownership: { elevatedForeground: true } },
    { ownership: { focusProcessId: 9999 } },
    { ownership: { focusWindowHandle: "0xDEAD" } },
    { ownership: { modalOwnerProcessId: 8888 } },
    { ownership: { modalOwnerWindowHandle: "0xBEEF" } },
    { ownership: { candidateWindows: ["0x001A04B2", "0x001A04B3"] } },
    { ownership: { owners: [] } },
    {
      before: { window: "Inventory.xlsx - Excel" },
      after: { window: "Other.xlsx - Excel" },
    },
    {
      before: { modalOwnerProcessId: null },
      after: { modalOwnerProcessId: 4200 },
    },
    {
      before: { generation: 3 },
      after: { generation: 4 },
    },
    {
      tree: { ...makeSnapshot().tree, processId: 9999 },
    },
    {
      tree: { ...makeSnapshot().tree, windowHandle: "0x9999" },
    },
    { app: "   " },
    { window: "" },
    { processId: 0 },
  ];

  for (const overrides of cases) {
    assert.strictEqual(projectUIA(makeSnapshot(overrides)), null);
  }
});

test("returns null on invalid geometry or malformed/cyclic trees", () => {
  const cyclicRoot = {
    controlType: "Window",
    name: "Cyclic",
    rect: [0, 0, 800, 600],
    children: [],
  };
  cyclicRoot.children.push(cyclicRoot);

  const cases = [
    {
      bounds: undefined,
      tree: { controlType: "Window", name: "NoBounds", children: [] },
    },
    { bounds: [0, 0, 0, 600] },
    { bounds: [0, 0, 800, -10] },
    { bounds: [Number.NaN, 0, 800, 600] },
    { bounds: [0, Number.POSITIVE_INFINITY, 800, 600] },
    { bounds: { left: 100, top: 100, right: 100, bottom: 200 } },
    { bounds: { x: 0, y: 0, width: 100, height: 100, left: 0 } },
    { scale: 0 },
    { scale: -1.25 },
    { scale: Number.NaN },
    {
      tree: {
        controlType: "Window",
        rect: [0, 0, 1280, 720],
        children: [{ controlType: "Button", name: "Missing Rect" }],
      },
    },
    {
      tree: {
        controlType: "Window",
        rect: [0, 0, 1280, 720],
        children: [{ controlType: "Button", name: "Zero Width", rect: [10, 10, 0, 20] }],
      },
    },
    {
      tree: {
        controlType: "Window",
        rect: [0, 0, 1280, 720],
        children: [
          { controlType: "Button", name: "Out of Bounds", rect: [2000, 2000, 60, 24] },
        ],
      },
    },
    {
      tree: {
        controlType: "Window",
        rect: [0, 0, 1280, 720],
        children: [
          {
            controlType: "Button",
            name: "Corrupt Offscreen",
            isOffscreen: true,
            rect: [Number.NaN, 0, 0, 0],
          },
        ],
      },
    },
    {
      tree: {
        controlType: "Window",
        visible: false,
        rect: [0, 0, 1280, 720],
        children: [],
      },
    },
    { tree: cyclicRoot },
    {
      tree: {
        controlType: "Window",
        rect: [0, 0, 1280, 720],
        children: "not-an-array",
      },
    },
  ];

  for (const overrides of cases) {
    assert.strictEqual(projectUIA(makeSnapshot(overrides)), null);
  }
});

test("returns null on stale, inactive, expired, or mismatched sessions", () => {
  const baseSession = makeSnapshot().session;
  const cases = [
    { session: undefined },
    { session: { ...baseSession, active: false } },
    { session: { ...baseSession, stale: true } },
    { session: { ...baseSession, expired: true } },
    { session: { ...baseSession, revoked: true } },
    { session: { ...baseSession, generation: 5 } },
    { session: { ...baseSession, expectedGeneration: 5 } },
    { session: { ...baseSession, minGeneration: 5 } },
    { session: { ...baseSession, minFrame: 20 } },
    { session: { ...baseSession, expectedId: "sess-win-2" } },
    { session: { ...baseSession, expectedEpoch: 3 } },
    { session: { ...baseSession, capturedAtMs: 5001, expiresAtMs: 5000 } },
    { session: { ...baseSession, capturedAtMs: 1000, nowMs: 7000, maxAgeMs: 5000 } },
    { generation: -1, before: undefined, after: undefined },
    { generation: 1.5, before: undefined, after: undefined },
    { frame: "" },
    { frame: -1 },
  ];

  for (const overrides of cases) {
    assert.strictEqual(projectUIA(makeSnapshot(overrides)), null);
  }
});

test("withholds password, unscoped, and protected nodes and prunes their subtrees", () => {
  const snapshot = makeSnapshot({
    app: "msedge.exe",
    window: "Portal - Edge",
    origin: "https://portal.example.com",
    allowedApps: ["msedge.exe"],
    allowedProcessIds: [4200],
    allowedOrigins: ["https://portal.example.com"],
    before: undefined,
    after: undefined,
    tree: {
      controlType: "Window",
      name: "Portal - Edge",
      rect: [0, 0, 1280, 720],
      children: [
        {
          controlType: "Document",
          origin: "https://portal.example.com",
          rect: [0, 60, 1280, 660],
          children: [
            {
              id: "user-field",
              controlType: "Edit",
              name: "Username",
              rect: [100, 120, 240, 32],
            },
            {
              id: "pass-field",
              controlType: "Edit",
              name: "Password",
              isPassword: true,
              rect: [100, 160, 240, 32],
            },
            {
              id: "pass-box",
              controlType: "PasswordBox",
              name: "PIN",
              rect: [100, 200, 240, 32],
            },
            {
              id: "pass-input",
              controlType: "Edit",
              name: "Secret",
              inputType: "password",
              rect: [100, 240, 240, 32],
            },
            {
              id: "forgot-btn",
              controlType: "Button",
              name: "Forgot password?",
              rect: [100, 280, 160, 28],
            },
            {
              controlType: "Pane",
              protected: true,
              children: [
                {
                  id: "leaked-protected-child",
                  controlType: "Button",
                  name: "Approve Secret",
                  rect: [100, 320, 160, 28],
                },
              ],
            },
            {
              id: "confidential-edit",
              controlType: "Edit",
              name: "Tax ID",
              classification: "confidential",
              rect: [100, 360, 240, 32],
            },
            {
              id: "elevated-btn",
              controlType: "Button",
              name: "Run Elevated",
              elevated: true,
              rect: [100, 400, 160, 28],
            },
            {
              id: "protected-state-text",
              controlType: "Text",
              name: "OTP Code",
              states: ["protected"],
              rect: [100, 440, 160, 24],
            },
            {
              controlType: "Pane",
              processId: 9999,
              children: [
                {
                  id: "foreign-proc-btn",
                  controlType: "Button",
                  name: "Foreign Overlay",
                  rect: [100, 480, 160, 28],
                },
              ],
            },
            {
              id: "foreign-hwnd-btn",
              controlType: "Button",
              name: "Foreign Window",
              windowHandle: "0xFFFF",
              rect: [100, 520, 160, 28],
            },
            {
              controlType: "Pane",
              inScope: false,
              children: [
                {
                  id: "unscoped-child",
                  controlType: "Text",
                  name: "Out of Scope",
                  rect: [100, 560, 160, 24],
                },
              ],
            },
          ],
        },
        {
          controlType: "Document",
          origin: "https://forbidden.example.net",
          children: [
            {
              id: "forbidden-frame-btn",
              controlType: "Button",
              name: "Forbidden Sentinel",
              rect: [600, 120, 160, 28],
            },
          ],
        },
        {
          controlType: "Document",
          children: [
            {
              id: "unknown-origin-btn",
              controlType: "Button",
              name: "Unknown Frame",
              rect: [600, 160, 160, 28],
            },
          ],
        },
      ],
    },
  });

  const result = projectUIA(snapshot);
  assert.deepStrictEqual(result, {
    app: "msedge.exe",
    window: "Portal - Edge",
    generation: 4,
    frame: 12,
    targets: [
      {
        id: "user-field",
        label: "Username",
        role: "edit",
        rect: [100, 120, 240, 32],
      },
      {
        id: "forgot-btn",
        label: "Forgot password?",
        role: "button",
        rect: [100, 280, 160, 28],
      },
    ],
  });
});

test("returns null when the snapshot or root window itself is unscoped or protected", () => {
  assert.strictEqual(
    projectUIA(makeSnapshot({ allowedApps: ["NOTEPAD.EXE"] })),
    null,
  );
  assert.strictEqual(
    projectUIA(makeSnapshot({ allowedProcessIds: [1111] })),
    null,
  );
  assert.strictEqual(
    projectUIA(makeSnapshot({ inScope: false })),
    null,
  );
  assert.strictEqual(
    projectUIA(makeSnapshot({ protected: true })),
    null,
  );
  assert.strictEqual(
    projectUIA(
      makeSnapshot({
        tree: { ...makeSnapshot().tree, protected: true },
      }),
    ),
    null,
  );
});

test("returns null on non-object or empty inputs", () => {
  for (const bad of [null, undefined, 42, "snapshot", [], {}]) {
    assert.strictEqual(projectUIA(bad), null);
  }
});
