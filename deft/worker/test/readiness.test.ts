import assert from 'node:assert/strict';
import test from 'node:test';
import { readiness, readinessText } from '../src/readiness.ts';

const samples = {
  'fdesetup status': 'FileVault is Off.',
  'sysadminctl -autologin status': 'sysadminctl[521:104] Automatic login user: operator',
  'sysadminctl -screenLock status': 'sysadminctl[521:104] screenLock is off',
  'defaults -currentHost read com.apple.screensaver idleTime': '0',
  'defaults read com.apple.screensaver idleTime': undefined,
  'hidutil list --ndjson': '',
  'defaults read /Library/Preferences/com.apple.Bluetooth BluetoothAutoSeekKeyboard': '0',
  'defaults read /Library/Preferences/com.apple.Bluetooth BluetoothAutoSeekPointingDevice': 'false',
  'defaults -currentHost read com.apple.universalcontrol Disable': undefined,
  'defaults read com.apple.universalcontrol Disable': '1',
  'pmset -g assertions': '',
  'ps -A -o comm=': '/bin/ps',
  'pmset -g custom':
    'Battery Power:\n sleep 10\n displaysleep 0\nAC Power:\n sleep 0\n displaysleep 0\n autorestart 1',
  'pmset -g batt': "Now drawing from 'AC Power'",
  'ioreg -r -c IOPMrootDomain -d 1': '"AppleClamshellState" = No',
  'system_profiler SPDisplaysDataType -json': JSON.stringify({
    SPDisplaysDataType: [
      {
        spdisplays_ndrvs: [
          {
            spdisplays_connection_type: 'spdisplays_displayport',
            spdisplays_online: 'spdisplays_yes',
          },
        ],
      },
    ],
  }),
};
async function report(
  machine: 'mini' | 'air',
  changed: Partial<Record<keyof typeof samples, string | undefined>> = {},
) {
  return readiness(
    machine,
    async (path, args) => {
      const k = [path.split('/').at(-1), ...args].join(' ');
      assert.ok(Object.hasOwn(samples, k), 'unexpected probe ' + k);
      return { ...samples, ...changed }[k as keyof typeof samples];
    },
    'operator',
  );
}

test('running input-sharing processes produce one advisory per app while the profile passes', async () => {
  const r = await report('mini', {
    'ps -A -o comm=': [
      '/Library/Application Support/private-fixture/synergy-service',
      '/Applications/Synergy.app/Contents/MacOS/synergy-tray',
      'barrierc',
      '/Applications/Deskflow.app/Contents/MacOS/deskflow-core',
      '/System/Library/CoreServices/UniversalControl.app/Contents/MacOS/UniversalControl',
    ].join('\n'),
  });
  const row = r.checks.find((c) => c.label === 'Running input-sharing software')!;
  assert.equal(row.status, 'warning');
  assert.equal(row.observed, 'Synergy, Barrier, Deskflow, Universal Control');
  assert.equal(r.ready, true);
  assert.match(readinessText(r), /warning · Running input-sharing software · Synergy/);
  assert.doesNotMatch(JSON.stringify(r), /private-fixture/);
});

test('process warnings distinguish unavailable inventory from unrelated executables and preserve required checks', async () => {
  const absent = await report('air', {
    'ps -A -o comm=':
      '/tmp/Barrier.app/Contents/MacOS/updater\nsynergy-notes\nUniversalControlBackup',
  });
  assert.equal(
    absent.checks.find((c) => c.label === 'Running input-sharing software')?.observed,
    'none detected',
  );
  const unavailable = await report('air', { 'ps -A -o comm=': undefined });
  assert.equal(
    unavailable.checks.find((c) => c.label === 'Running input-sharing software')?.observed,
    'process list unavailable',
  );
  assert.equal(unavailable.ready, true);
  const enabled = await report('mini', {
    'ps -A -o comm=': 'UniversalControl',
    'defaults read com.apple.universalcontrol Disable': '0',
  });
  assert.equal(enabled.ready, false);
  assert.equal(enabled.checks.find((c) => c.label === 'Universal Control')?.status, 'change');
});

test('always-on mini checks require settings from AC power and the worker account', async () => {
  assert.equal((await report('mini')).ready, true);
  const r = await report('mini', {
    'sysadminctl -autologin status': 'Automatic login user: different',
    'sysadminctl -screenLock status': 'screenLock delay is 300 seconds',
    'pmset -g custom':
      'Battery Power:\n displaysleep 0\nAC Power:\n sleep 0\n displaysleep 10\n autorestart 0',
  });
  assert.deepEqual(
    r.checks.filter((c) => c.status === 'change').map((c) => c.observed),
    ['different', '300 seconds', '10 minutes', '0'],
  );
  assert.equal(r.ready, false);
});

test('FileVault transitions, immediate password, missing preferences and failed reads cannot pass', async () => {
  const r = await report('mini', {
    'fdesetup status': 'FileVault is Off.\nDecryption in progress: 42%',
    'sysadminctl -screenLock status': 'screenLock delay is 0 seconds',
    'defaults -currentHost read com.apple.screensaver idleTime': undefined,
    'sysadminctl -autologin status': 'command cannot read automatic login state',
  });
  assert.equal(r.checks.find((c) => c.label === 'FileVault')?.observed, 'decrypting');
  assert.equal(r.checks.find((c) => c.label.startsWith('Require password'))?.observed, 'immediate');
  assert.equal(r.checks.filter((c) => c.status === 'unknown').length, 2);
  assert.equal(r.ready, false);
});

test('closed Air requires AC and a verified online external display, open Air ignores missing autorestart', async () => {
  assert.equal(
    (
      await report('air', {
        'pmset -g custom': samples['pmset -g custom'].replace(' autorestart 1', ''),
      })
    ).ready,
    true,
  );
  const lid = { 'ioreg -r -c IOPMrootDomain -d 1': '"AppleClamshellState" = Yes' };
  assert.equal((await report('air', lid)).ready, true);
  assert.equal(
    (await report('air', { ...lid, 'pmset -g batt': "Now drawing from 'Battery Power'" })).ready,
    false,
  );
  assert.equal(
    (await report('air', { ...lid, 'system_profiler SPDisplaysDataType -json': '{}' })).checks.at(
      -1,
    )?.status,
    'unknown',
  );
  const internal = samples['system_profiler SPDisplaysDataType -json'].replace(
    'spdisplays_displayport',
    'spdisplays_internal',
  );
  assert.equal(
    (
      await report('air', { ...lid, 'system_profiler SPDisplaysDataType -json': internal })
    ).checks.at(-1)?.status,
    'change',
  );
});

test('external input peripherals and conflicting Universal Control readings fail readiness', async () => {
  const keyboard = {
    type: 'device',
    Product: 'Fixture Keyboard',
    Transport: 'USB',
    PrimaryUsagePage: 1,
    PrimaryUsage: 6,
    SerialNumber: 'private-marker',
  };
  const r = await report('mini', {
    'hidutil list --ndjson': [
      keyboard,
      { ...keyboard, type: 'service' },
      { ...keyboard, type: 'service', PrimaryUsagePage: 65000, Product: 'unrelated sensor' },
      { ...keyboard, PrimaryUsagePage: 65000, Product: 'Vendor Dial' },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n'),
    'defaults read com.apple.universalcontrol Disable': '1',
    'pmset -g assertions':
      '  pid 123(UniversalControl): [0x0] 01:00:00 PreventUserIdleDisplaySleep named: "fixture"',
  });
  assert.equal(r.ready, false);
  assert.equal(
    r.checks.find((c) => c.label === 'External HID input devices')?.observed,
    'Fixture Keyboard (USB)',
  );
  assert.equal(r.checks.find((c) => c.label === 'Universal Control')?.status, 'unknown');
  assert.equal(
    r.checks.find((c) => c.label.startsWith('Attached HID'))?.observed,
    'Fixture Keyboard (USB), Vendor Dial (USB)',
  );
  assert.match(
    r.checks.find((c) => c.label === 'Universal Control')!.observed,
    /off by preference, holding display-sleep assertion/,
  );
  assert.doesNotMatch(JSON.stringify(r), /private-marker|unrelated sensor/);
  const missing = await report('air', {
    'hidutil list --ndjson': undefined,
    'pmset -g assertions': undefined,
    'defaults read com.apple.universalcontrol Disable': undefined,
  });
  assert.equal(
    missing.checks.find((c) => c.label.startsWith('Attached HID'))?.observed,
    'unavailable',
  );
  assert.match(
    missing.checks.find((c) => c.label === 'Universal Control')!.observed,
    /unconfirmed, assertions unavailable/,
  );
});

test('both system Bluetooth auto-seek preferences must be explicitly false', async () => {
  const r = await report('mini', {
    'defaults read /Library/Preferences/com.apple.Bluetooth BluetoothAutoSeekKeyboard': '1',
    'defaults read /Library/Preferences/com.apple.Bluetooth BluetoothAutoSeekPointingDevice':
      undefined,
    'defaults read com.apple.universalcontrol Disable': '0',
  });
  for (const [label, status] of [
    ['BluetoothAutoSeekKeyboard', 'change'],
    ['BluetoothAutoSeekPointingDevice', 'unknown'],
    ['Universal Control', 'change'],
  ])
    assert.equal(r.checks.find((c) => c.label === label)?.status, status);
  assert.equal(r.ready, false);
});

test('Air built-in and virtual inputs pass while an unidentifiable input or failed HID query stays unknown', async () => {
  const row = {
    type: 'service',
    Product: 'Fixture Keyboard',
    PrimaryUsagePage: 1,
    PrimaryUsage: 6,
  };
  const internal = [
    { ...row, Transport: 'USB', 'Built-In': true },
    { ...row, Transport: 'FIFO' },
    { ...row, Transport: 'UniversalControl' },
    { ...row, PrimaryUsagePage: 65000, Transport: 'SPU' },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n');
  assert.equal((await report('air', { 'hidutil list --ndjson': internal })).ready, true);
  for (const raw of [undefined, 'unrecognized', JSON.stringify(row)]) {
    const r = await report('air', { 'hidutil list --ndjson': raw });
    assert.equal(r.ready, false);
    assert.equal(r.checks.find((c) => c.label === 'External HID input devices')?.status, 'unknown');
  }
});

test('only explicit zero in the current-host screen saver preference passes', async () => {
  const label = 'Current-host com.apple.screensaver idleTime';
  for (const [host, user, status] of [
    [undefined, '0', 'unknown'],
    ['1200', '0', 'change'],
    ['0', '1200', 'pass'],
  ] as const) {
    const r = await report('mini', {
      'defaults -currentHost read com.apple.screensaver idleTime': host,
      'defaults read com.apple.screensaver idleTime': user,
    });
    const row = r.checks.find((c) => c.label === label);
    assert.equal(row?.expected, '0');
    assert.equal(row?.observed, host ?? 'unavailable');
    assert.equal(row?.status, status);
    assert.equal(r.ready, status === 'pass');
  }
});
