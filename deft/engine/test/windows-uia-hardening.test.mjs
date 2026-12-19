// Track X, 14 Dec 2026. Regression tests for the windows/uia.mjs hardening (review items H1, H2, M1, M2, M5, L1, L2).
// Synthetic snapshots only; no native UIA access.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { projectUIA } from "../windows/uia.mjs";

function makeSnapshot(overrides = {}) {
  const app = overrides.app ?? "excel.exe";
  const window = overrides.window ?? "Inventory.xlsx - Excel";
  const stamp = {
    app,
    window,
    processId: 4200,
    windowHandle: "0x10",
    generation: 7,
    desktopName: "Default",
    modalOwnerProcessId: null,
  };
  return {
    app,
    window,
    processId: 4200,
    windowHandle: "0x10",
    generation: 7,
    frame: 42,
    scale: 1,
    desktop: { name: "Default" },
    session: { active: true, generation: 7 },
    bounds: [0, 0, 1280, 800],
    ownership: { focusProcessId: 4200, focusWindowHandle: "0x10", modalOwnerProcessId: null },
    before: { ...stamp },
    after: { ...stamp },
    tree: {
      controlType: "ControlType.Window",
      rect: [0, 0, 1280, 800],
      children: [
        { controlType: "ControlType.Button", automationId: "SaveBtn", name: "Save", rect: [24, 48, 96, 32] },
      ],
    },
    ...overrides,
  };
}

const withChildren = (children, overrides = {}) =>
  makeSnapshot({ ...overrides, tree: { controlType: "Window", rect: [0, 0, 1280, 800], children } });
const button = (automationId, extra = {}) => ({
  controlType: "Button",
  automationId,
  name: automationId,
  rect: [10, 10, 80, 24],
  ...extra,
});
const ids = (result) => result.targets.map((t) => t.id);

describe("H1: untrusted text is sanitized and capped", () => {
  it("removes bidi and zero-width characters and folds controls and separators in labels", () => {
    const result = projectUIA(
      withChildren([
        button("a", { name: "Sa\u200Bve\u202E" }),
        button("b", { name: "Line\u2028Break\u0085Next\u2029End" }),
        button("c", { name: "\u2066Isolated\u2069 text\u00AD" }),
        button("d", { name: "Cafe\u0301" }),
      ]),
    );
    assert.deepEqual(
      result.targets.map((t) => t.label),
      ["Save", "Line Break Next End", "Isolated text", "Caf\u00e9"],
    );
  });

  it("strips unsafe characters from ids, runtime ids and automation ids", () => {
    const result = projectUIA(
      withChildren([
        { controlType: "Button", id: "btn\u202E-1\u200B", name: "One", rect: [10, 10, 40, 20] },
        { controlType: "Button", runtimeId: "42.\u200D7", name: "Two", rect: [60, 10, 40, 20] },
        { controlType: "Button", automationId: "Open\u0085File", name: "Three", rect: [110, 10, 40, 20] },
      ]),
    );
    assert.deepEqual(ids(result), ["btn-1", "uia:42.7", "aid:OpenFile"]);
  });

  it("caps labels by code point without splitting surrogate pairs", () => {
    const result = projectUIA(withChildren([button("emoji", { name: "\u{1F600}".repeat(1100) })]));
    const label = result.targets[0].label;
    assert.equal(Array.from(label).length, 1024);
    assert.equal(label.isWellFormed(), true);
  });

  it("sanitizes and caps emitted app, window and frame while brackets compare raw values", () => {
    const rawWindow = "Report\u202Egnp.exe - Edge " + "x".repeat(400);
    const result = projectUIA(makeSnapshot({ app: "ms\u200Bedge.exe", window: rawWindow, frame: " f\u200B-1\u2028 " }));
    assert.equal(result.app, "msedge.exe");
    assert.equal(result.window.startsWith("Reportgnp.exe - Edge x"), true);
    assert.equal(Array.from(result.window).length, 256);
    assert.equal(result.frame, "f-1");

    const sanitizedBrackets = makeSnapshot({ window: rawWindow });
    sanitizedBrackets.before.window = sanitizedBrackets.after.window = "Reportgnp.exe - Edge " + "x".repeat(400);
    assert.equal(projectUIA(sanitizedBrackets), null, "brackets must match the raw live window, not its display form");
  });

  it("refuses snapshots whose app, window or frame is empty after sanitizing", () => {
    assert.equal(projectUIA(makeSnapshot({ window: "\u200B\u200B" })), null);
    assert.equal(projectUIA(makeSnapshot({ app: "\u202E" })), null);
    assert.equal(projectUIA(makeSnapshot({ frame: "\u200B" })), null);
  });

  it("refuses roles containing unsafe characters or longer than 64 code points", () => {
    for (const controlType of ["Button\u202E", "But\u200Bton", "Button\n", "B".repeat(65)]) {
      assert.equal(projectUIA(withChildren([button("x", { controlType })])), null, JSON.stringify(controlType));
    }
    assert.equal(projectUIA(makeSnapshot({ tree: { controlType: "Window\u202E", rect: [0, 0, 1280, 800] } })), null);
    const longest = projectUIA(withChildren([button("x", { controlType: "B".repeat(64) })]));
    assert.equal(longest.targets[0].role, "b".repeat(64));
  });
});

describe("H2: strict visibility and enablement", () => {
  it("refuses non-boolean visibility, control-element and enablement flags", () => {
    for (const flags of [
      { isOffscreen: "true" },
      { isOffscreen: 1 },
      { visible: "false" },
      { visible: 0 },
      { isControlElement: 0 },
      { isControlElement: "false" },
      { isEnabled: "false" },
      { isEnabled: null },
      { enabled: 1 },
    ]) {
      assert.equal(projectUIA(withChildren([button("x", flags)])), null, JSON.stringify(flags));
    }
    assert.equal(
      projectUIA(makeSnapshot({ tree: { ...makeSnapshot().tree, visible: "true" } })),
      null,
      "the root is checked too",
    );
  });

  it("does not emit disabled controls and prunes disabled containers", () => {
    const result = projectUIA(
      withChildren([
        button("disabled", { isEnabled: false }),
        button("disabledAlias", { enabled: false }),
        {
          controlType: "Pane",
          isEnabled: false,
          rect: [0, 100, 400, 200],
          children: [button("insideDisabled", { rect: [10, 110, 80, 24] })],
        },
        button("enabled", { isEnabled: true, enabled: true, visible: true, isOffscreen: false, isControlElement: true }),
      ]),
    );
    assert.deepEqual(ids(result), ["aid:enabled"]);
  });

  it("refuses a disabled root window, for example one blocked by a modal dialog", () => {
    assert.equal(projectUIA(makeSnapshot({ tree: { ...makeSnapshot().tree, isEnabled: false } })), null);
  });

  it("still validates the rect of a disabled control", () => {
    assert.equal(projectUIA(withChildren([button("x", { isEnabled: false, rect: [Number.NaN, 0, 1, 1] })])), null);
  });
});

describe("M1: opt-in lease freshness", () => {
  const session = (extra) => ({ active: true, generation: 7, capturedAtMs: 1000, ...extra });

  it("requires nowMs when requireFreshness is set", () => {
    assert.equal(
      projectUIA(makeSnapshot({ requireFreshness: true, session: session({ expiresAtMs: 5000 }) })),
      null,
      "an expiry without a clock reading cannot be enforced",
    );
    assert.ok(projectUIA(makeSnapshot({ requireFreshness: true, session: session({ expiresAtMs: 5000, nowMs: 2000 }) })));
    assert.equal(
      projectUIA(makeSnapshot({ requireFreshness: true, session: session({ expiresAtMs: 5000, nowMs: 5001 }) })),
      null,
    );
    assert.ok(projectUIA(makeSnapshot({ requireFreshness: true, session: session({ maxAgeMs: 500, nowMs: 1400 }) })));
  });

  it("requires an expiry or age limit and a strict boolean flag", () => {
    assert.equal(projectUIA(makeSnapshot({ requireFreshness: true, session: session({ nowMs: 2000 }) })), null);
    for (const requireFreshness of ["true", 1, null]) {
      assert.equal(
        projectUIA(makeSnapshot({ requireFreshness, session: session({ expiresAtMs: 5000, nowMs: 2000 }) })),
        null,
      );
    }
  });

  it("keeps the legacy behaviour when requireFreshness is absent", () => {
    // test/uia.test.mjs relies on expiresAtMs without nowMs projecting successfully.
    assert.ok(projectUIA(makeSnapshot({ session: session({ expiresAtMs: 5000 }) })));
    assert.equal(projectUIA(makeSnapshot({ session: session({ expiresAtMs: 5000, nowMs: 6000 }) })), null);
  });
});

describe("M2: before and after declare the same bracket keys", () => {
  it("refuses a key recorded by only one bracket", () => {
    for (const key of ["windowHandle", "generation", "desktopName", "app", "window", "processId"]) {
      const before = makeSnapshot();
      delete before.after[key];
      assert.equal(projectUIA(before), null, `after omits ${key}`);
      const after = makeSnapshot();
      delete after.before[key];
      assert.equal(projectUIA(after), null, `before omits ${key}`);
    }
    const scaled = makeSnapshot();
    scaled.after.scale = 1;
    assert.equal(projectUIA(scaled), null, "after adds scale");
  });

  it("accepts symmetric omissions and keeps the null semantics of modal keys", () => {
    const both = makeSnapshot();
    delete both.before.windowHandle;
    delete both.after.windowHandle;
    assert.ok(projectUIA(both));
    const modal = makeSnapshot();
    delete modal.before.modalOwnerProcessId;
    assert.ok(projectUIA(modal), "an omitted modal key still equals null");
    modal.after.modalOwnerProcessId = 4200;
    assert.equal(projectUIA(modal), null);
  });
});

describe("M5: malformed states entries are protected", () => {
  it("prunes nodes whose states contain a non-string entry", () => {
    const result = projectUIA(
      withChildren([
        button("objectState", { states: [{ password: true }] }),
        button("numberState", { states: ["focusable", 1] }),
        button("nullState", { states: [null] }),
        button("safe", { states: ["focusable", "selected"] }),
      ]),
    );
    assert.deepEqual(ids(result), ["aid:safe"]);
  });
});

describe("L1: plain objects only, rects from own properties", () => {
  it("refuses class instances and custom prototypes anywhere in the snapshot", () => {
    class Snapshot {
      constructor(values) {
        Object.assign(this, values);
      }
    }
    assert.equal(projectUIA(new Snapshot(makeSnapshot())), null);
    const inherited = Object.assign(Object.create({ rect: [10, 10, 50, 20] }), { controlType: "Button", name: "Ghost" });
    assert.equal(projectUIA(withChildren([inherited])), null);
    const session = Object.assign(Object.create({ active: true }), { generation: 7 });
    assert.equal(projectUIA(makeSnapshot({ session })), null);
  });

  it("refuses a JSON __proto__ member merged with Object.assign", () => {
    const parsed = JSON.parse(
      '{"__proto__": {"isPassword": false}, "controlType": "Button", "name": "Ghost", "rect": [10, 10, 50, 20]}',
    );
    assert.equal(projectUIA(withChildren([Object.assign({}, parsed)])), null);
    assert.ok(projectUIA(withChildren([parsed])), "a parsed own __proto__ key is inert");
  });

  it("accepts null-prototype objects", () => {
    const snapshot = Object.assign(Object.create(null), makeSnapshot());
    snapshot.tree = Object.assign(Object.create(null), snapshot.tree);
    assert.deepEqual(ids(projectUIA(snapshot)), ["aid:SaveBtn"]);
  });

  it("reads a child rect once and keeps the undefined-rect fallback", () => {
    let reads = 0;
    const node = { controlType: "Button", automationId: "Counted", name: "Counted" };
    Object.defineProperty(node, "rect", { enumerable: true, get: () => { reads += 1; return [10, 10, 80, 24]; } });
    assert.deepEqual(ids(projectUIA(withChildren([node]))), ["aid:Counted"]);
    assert.equal(reads, 1);
    const fallback = button("Fallback", { rect: undefined, boundingRectangle: { left: 20, top: 40, right: 140, bottom: 64 } });
    assert.deepEqual(projectUIA(withChildren([fallback])).targets[0].rect, [20, 40, 120, 24]);
  });
});

describe("L2: protected-app denylist normalization", () => {
  it("refuses protected apps hidden behind trailing characters, streams or format characters", () => {
    for (const app of [
      "consent.exe.",
      "consent.exe ",
      "consent.exe\u0000",
      "consent.exe:Zone.Identifier",
      "C:\\Windows\\System32\\consent.exe::$DATA",
      "conse\u200Bnt.exe",
      "consent .exe",
      "LogonUI.exe...",
      "credwiz.exe",
      "UserAccountControlSettings.exe",
      "C:\\Windows\\SystemApps\\SecHealthUI.exe",
      "sechealthui",
    ]) {
      assert.equal(projectUIA(makeSnapshot({ app, before: undefined, after: undefined })), null, JSON.stringify(app));
    }
  });

  it("does not over-match similar names", () => {
    for (const app of ["consentmanager.exe", "credwizard.exe", "myconsent.exe"]) {
      assert.ok(projectUIA(makeSnapshot({ app })), app);
    }
  });
});
