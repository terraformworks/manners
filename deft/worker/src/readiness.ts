import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import { basename } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
type Machine = 'mini' | 'air';
type Check = {
  label: string;
  observed: string;
  expected: string;
  status: 'pass' | 'change' | 'unknown' | 'info' | 'warning';
};
type Read = (path: string, args: string[]) => Promise<string | undefined>;

const read: Read = async (path, args) => {
  try {
    const { stdout, stderr } = await exec(path, args, {
      timeout: 6000,
      maxBuffer: 2_000_000,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    });
    // sysadminctl sends even successful status reports to stderr.
    return (stdout + '\n' + stderr).trim();
  } catch {
    return undefined;
  }
};

function check(label: string, value: string | undefined, expected: string): Check {
  return {
    label,
    observed: value ?? 'unavailable',
    expected,
    status: value === undefined ? 'unknown' : value === expected ? 'pass' : 'change',
  };
}

function powerSetting(output: string | undefined, source: 'AC' | 'Battery', key: string) {
  let section = '';
  for (const line of (output ?? '').split('\n')) {
    if (/^\S.*:$/.test(line)) section = line.trim();
    if (section !== source + ' Power:') continue;
    const [name, value] = line.trim().split(/\s+/);
    if (name === key && /^\d+$/.test(value)) return value;
  }
}

function interval(number: string | undefined, units: string) {
  if (number === undefined || !/^\d+$/.test(number)) return undefined;
  return number === '0' ? 'Never' : number + ' ' + units;
}

function lockDelay(output = '') {
  if (/\bscreenLock (?:is |delay is )?off\s*$/im.test(output)) return 'Never';
  if (/\bscreenLock[^\n]*\bimmediate(?:ly)?\b/i.test(output)) return 'immediate';
  const seconds = output.match(
    /\bscreenLock(?: delay)?(?: is(?: set to)?|:)?\s+(\d+)\s*(?:s(?:ec(?:ond)?s?)?)?\.?\s*$/im,
  )?.[1];
  if (seconds !== undefined) return seconds === '0' ? 'immediate' : seconds + ' seconds';
}

function fileVault(output = '') {
  if (/decryption in progress/i.test(output)) return 'decrypting';
  if (/encryption in progress/i.test(output)) return 'encrypting';
  return output.match(/^FileVault is (On|Off)\.?\s*$/im)?.[1].toLowerCase();
}

function autoLogin(output = '') {
  const value = output.match(/\bAutomatic login user:\s*(\S+)\s*$/im)?.[1];
  if (
    /^(?:\(null\)|none|disabled|off)$/i.test(value ?? '') ||
    /\b(?:automatic login|auto login|autologin) (?:is (?:not enabled|disabled|off)|user (?:is )?not set)\b/i.test(
      output,
    )
  )
    return 'disabled';
  return value;
}

function externalDisplay(output = ''): boolean | undefined {
  try {
    const gpus = JSON.parse(output).SPDisplaysDataType;
    if (!Array.isArray(gpus) || !gpus.length) return undefined;
    const screens = gpus.flatMap((gpu) => gpu.spdisplays_ndrvs ?? []);
    if (!screens.length) return undefined;
    let unknown = false;
    for (const screen of screens) {
      if (screen.spdisplays_online === 'spdisplays_no') continue;
      const connection = screen.spdisplays_connection_type;
      if (
        connection === 'spdisplays_internal' ||
        /built-in|builtin/i.test(screen.spdisplays_display_type ?? '')
      )
        continue;
      if (
        screen.spdisplays_online === 'spdisplays_yes' &&
        /displayport|hdmi|thunderbolt|dvi|vga|external/i.test(connection ?? '')
      )
        return true;
      unknown = true;
    }
    return unknown ? undefined : false;
  } catch {
    return undefined;
  }
}

// Only publish device names and transports. The service inventory also
// enumerates power sensors and may expose serial numbers in its raw output.
function preferenceBit(value?: string) {
  if (/^(0|false|no)$/i.test(value ?? '')) return false;
  if (/^(1|true|yes)$/i.test(value ?? '')) return true;
}

function inputDevices(output: string | undefined) {
  const label = 'External HID input devices';
  const unknown = { inventory: 'unavailable', external: check(label, undefined, 'none') };
  if (output === undefined) return unknown;
  const peripherals = new Set<string>();
  const uncertain = new Set<string>();
  const names = new Set<string>();
  const clean = (s: string) =>
    s
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, 100);
  try {
    for (const line of output.split('\n').filter((s) => s.trim())) {
      const row = JSON.parse(line);
      if (!row || !['service', 'device'].includes(row.type)) return unknown;
      const page = Number(row.PrimaryUsagePage);
      const usage = Number(row.PrimaryUsage);
      if (!Number.isInteger(page) || !Number.isInteger(usage)) return unknown;
      const desktopInput = (page === 1 && [1, 2, 4, 5, 6, 7, 8].includes(usage)) || page === 13;
      const inputService = desktopInput || page === 12;
      if (row.type === 'service' && !inputService) continue;
      const product = typeof row.Product === 'string' ? clean(row.Product) : '';
      const label =
        product || (typeof row.IOClass === 'string' && clean(row.IOClass)) || 'unnamed HID service';
      const transport = typeof row.Transport === 'string' ? clean(row.Transport) : '';
      const description = label + (transport ? ' (' + transport + ')' : '');
      names.add(description);
      if (!desktopInput || row['Built-In'] === true || row['Built-In'] === 1) continue;
      // Internal sensors, the laptop keyboard and software input endpoints also appear in hidutil.
      if (
        /^(FIFO|SPI|I2C|ADB|SPU|SPMI|embedded|virtual|universalcontrol|VNC|AirPlay)$/i.test(
          transport,
        )
      )
        continue;
      if (/^(USB|Bluetooth(?: Low Energy)?|BLE|Thunderbolt)$/i.test(transport))
        peripherals.add(description);
      else uncertain.add(description);
    }
  } catch {
    return unknown;
  }
  const external = check(label, [...peripherals].sort().join(', ') || 'none', 'none');
  if (uncertain.size) {
    if (!peripherals.size) external.status = 'unknown';
    external.observed = [
      ...peripherals,
      ...[...uncertain].map((s) => s + ' (attachment unverified)'),
    ]
      .sort()
      .join(', ');
  }
  return {
    external,
    inventory: [...names].sort().join(', ') || 'no HID devices or desktop input services listed',
  };
}

function universalControl(disabled: string | undefined, assertions: string | undefined) {
  const bit = preferenceBit(disabled);
  const state = bit === true ? 'off' : bit === false ? 'on' : undefined;
  const result = check('Universal Control', state, 'off');
  const assertion =
    assertions === undefined
      ? undefined
      : /^\s*pid \d+\(UniversalControl\):[^\n]*\bPreventUserIdleDisplaySleep\b/im.test(assertions);
  if (bit === true && assertion !== false) result.status = 'unknown';
  result.observed =
    (state ? state + ' by preference' : 'preference unconfirmed') +
    ', ' +
    (assertion === undefined
      ? 'assertions unavailable'
      : assertion
        ? 'holding display-sleep assertion'
        : 'no display-sleep assertion observed');
  return result;
}

const inputSharingProcesses = [
  {
    name: 'Synergy',
    executable: /^synergy(?:3|[csd]|-(?:service|tray|security|core|client|server))?$/i,
  },
  { name: 'Barrier', executable: /^barrier[csd]?$/i },
  {
    name: 'Deskflow',
    executable: /^deskflow(?:[csd]|-(?:core|service|client|server|daemon|agent))?$/i,
  },
  { name: 'Universal Control', executable: /^UniversalControl$/i },
];

function inputSharingCheck(processes: string | undefined): Check {
  const label = 'Running input-sharing software';
  const expected = 'advisory';
  if (!processes?.trim())
    return { label, expected, status: 'warning', observed: 'process list unavailable' };
  const executables = processes.split('\n').map((line) => basename(line.trim()));
  const detected = inputSharingProcesses.filter((app) =>
    executables.some((name) => app.executable.test(name)),
  );
  return {
    label,
    expected,
    status: detected.length ? 'warning' : 'info',
    observed: detected.length ? detected.map((app) => app.name).join(', ') : 'none detected',
  };
}

export async function readiness(
  machine: Machine,
  probe: Read = read,
  account = userInfo().username,
) {
  const observedAt = new Date().toISOString();
  const [
    vault,
    login,
    lock,
    hostSaver,
    power,
    source,
    lid,
    hid,
    seekKeyboard,
    seekPointer,
    ucHost,
    ucUser,
    assertions,
    processes,
  ] = await Promise.all([
    probe('/usr/bin/fdesetup', ['status']),
    probe('/usr/sbin/sysadminctl', ['-autologin', 'status']),
    probe('/usr/sbin/sysadminctl', ['-screenLock', 'status']),
    probe('/usr/bin/defaults', ['-currentHost', 'read', 'com.apple.screensaver', 'idleTime']),
    probe('/usr/bin/pmset', ['-g', 'custom']),
    probe('/usr/bin/pmset', ['-g', 'batt']),
    machine === 'air'
      ? probe('/usr/sbin/ioreg', ['-r', '-c', 'IOPMrootDomain', '-d', '1'])
      : undefined,
    probe('/usr/bin/hidutil', ['list', '--ndjson']),
    probe('/usr/bin/defaults', [
      'read',
      '/Library/Preferences/com.apple.Bluetooth',
      'BluetoothAutoSeekKeyboard',
    ]),
    probe('/usr/bin/defaults', [
      'read',
      '/Library/Preferences/com.apple.Bluetooth',
      'BluetoothAutoSeekPointingDevice',
    ]),
    probe('/usr/bin/defaults', ['-currentHost', 'read', 'com.apple.universalcontrol', 'Disable']),
    probe('/usr/bin/defaults', ['read', 'com.apple.universalcontrol', 'Disable']),
    probe('/usr/bin/pmset', ['-g', 'assertions']),
    probe('/bin/ps', ['-A', '-o', 'comm=']),
  ]);
  const ac = powerSetting(power, 'AC', 'autorestart');
  const supply = source?.match(/drawing from '(AC|Battery|UPS) Power'/)?.[1];
  const devices = inputDevices(hid);
  const checks: Check[] = [
    check('FileVault', fileVault(vault), 'off'),
    check('Automatic login user', autoLogin(login), account),
    check('Require password after sleep or screen saver', lockDelay(lock), 'Never'),
    check(
      'Current-host com.apple.screensaver idleTime',
      hostSaver && /^\d+$/.test(hostSaver) ? hostSaver : undefined,
      '0',
    ),
    check(
      'Display sleep on power adapter',
      interval(powerSetting(power, 'AC', 'displaysleep'), 'minutes'),
      'Never',
    ),
    check(
      'System sleep on power adapter',
      interval(powerSetting(power, 'AC', 'sleep'), 'minutes'),
      'Never',
    ),
    check('Current power source', supply, 'AC'),
    check('BluetoothAutoSeekKeyboard', preferenceBit(seekKeyboard)?.toString(), 'false'),
    check('BluetoothAutoSeekPointingDevice', preferenceBit(seekPointer)?.toString(), 'false'),
    devices.external,
    universalControl(ucHost ?? ucUser, assertions),
    inputSharingCheck(processes),
    {
      label: 'Attached HID devices and input services',
      observed: devices.inventory,
      expected: 'informational',
      status: 'info',
    },
  ];
  if (machine === 'mini') checks.push(check('Restart after power failure', ac, '1'));
  else {
    checks.push({
      label: 'Restart after power failure',
      observed: ac ?? 'not reported by pmset',
      expected: 'hardware dependent',
      status: 'info',
    });
    checks.push(
      check(
        'Display sleep on battery',
        interval(powerSetting(power, 'Battery', 'displaysleep'), 'minutes'),
        'Never',
      ),
    );
    const closed = lid?.match(/"AppleClamshellState"\s*=\s*(Yes|No)\b/)?.[1];
    const external =
      closed === 'Yes'
        ? externalDisplay(await probe('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json']))
        : undefined;
    let observed = 'unavailable';
    let status: Check['status'] = 'unknown';
    if (closed === 'No') {
      observed = 'lid open';
      status = 'pass';
    }
    if (closed === 'Yes') {
      observed =
        'lid closed, ' +
        (external === true
          ? 'active external display'
          : external === false
            ? 'no active external display'
            : 'external display unverified');
      status =
        external === false || (supply !== undefined && supply !== 'AC')
          ? 'change'
          : external === true && supply === 'AC'
            ? 'pass'
            : 'unknown';
    }
    checks.push({
      label: 'Air display configuration',
      observed,
      expected: 'lid open or powered clamshell with active external display',
      status,
    });
  }
  return {
    machine,
    observedAt,
    ready: checks.every(
      (c) => c.status === 'pass' || c.status === 'info' || c.status === 'warning',
    ),
    checks,
  };
}

export function readinessText(report: Awaited<ReturnType<typeof readiness>>) {
  return [
    report.machine +
      ' · always-on settings · ' +
      (report.ready ? 'ready' : 'needs attention') +
      ' · ' +
      report.observedAt,
    ...report.checks.map(
      (c) =>
        c.status +
        ' · ' +
        c.label +
        ' · ' +
        c.observed +
        (['change', 'unknown'].includes(c.status) ? ' (expected ' + c.expected + ')' : ''),
    ),
  ].join('\n');
}
