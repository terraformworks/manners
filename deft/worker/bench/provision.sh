#!/bin/bash
# Install offline into a running, host-only, disposable Tart clone. The stock
# console user becomes the standard worker. benchctl owns the independent probe.
set -euo pipefail
umask 077
vm=${1:?supply disposable cu-base clone name}
private=${2:?supply a private host directory for synthetic guest credentials}
case "$vm" in cu-*) ;; *) echo "expected a dedicated cu- guest" >&2; exit 2;; esac
tart=${CU_TART:-tart}
cd "$(dirname "$0")/.."
mkdir -p "$private"
private=$(cd "$private" && pwd)
stage=$(mktemp -d "$private/provision.XXXXXX")
trap 'rm -rf "$stage"' EXIT
test "$("$tart" exec "$vm" /usr/sbin/sysctl -n hw.model | tr -d '\r\n' | cut -c1-10)" = VirtualMac
"$tart" exec "$vm" /bin/test ! -e '/Volumes/My Shared Files'
node bench/enrollment.mjs ssh "$private"
cp "$private/fixture-id.pub" "$stage/setup-pub"
mkdir -p "$stage/app/bench"
git rev-parse HEAD > "$stage/app/REVISION"
cp -R src fixtures package.json package-lock.json conductor-requirements.toml "$stage/app/"
cp bench/fixture.mjs bench/oracle.ts bench/bridge "$stage/app/bench/"
cp "$(node -p 'process.execPath')" "$stage/app/node"
(cd "$stage/app" && npm ci --omit=dev --ignore-scripts --no-audit)
./install.sh --worker mini --listen 127.0.0.1 --stage "$stage/packaging"
cp -R "$stage/packaging/Applications/Terraform Computer Use.app" "$stage/app/"
cp "$stage/packaging/data/bin/CUCredentials" "$stage/app/CUCredentials"
tar -C "$stage" -czf - app setup-pub | "$tart" exec -i "$vm" /usr/bin/sudo -n /bin/bash -c 'umask 077; mkdir -p /var/root/cu-setup; tar xzf - -C /var/root/cu-setup'
{ node bench/enrollment.mjs password "$private"; cat <<'GUEST'
set -euo pipefail
test "$(sysctl -n hw.model | cut -c1-10)" = VirtualMac
test ! -e '/Volumes/My Shared Files'
test ! -e /etc/cu-arnavbench-image
user=$(stat -f '%Su' /dev/console)
test "$user" = admin
test ! -e /opt/cu-bench
test "$(dscl . -list /Users UniqueID | awk '$2>=501&&$2<60000{print $1}')" = "$user"
sysctl -n kern.boottime > /etc/cu-arnavbench-provision-boot
mkdir -p /opt /usr/local/libexec
mv /var/root/cu-setup/app /opt/cu-bench
chown -R root:wheel /opt/cu-bench
chmod -R go-w /opt/cu-bench
chmod 755 /opt/cu-bench /opt/cu-bench/bench /opt/cu-bench/node /opt/cu-bench/bench/bridge
chmod -R a+rX /opt/cu-bench
printf '%s\n%s\n' "$fixture_pass" "$fixture_pass" | sysadminctl -addUser benchctl -fullName "Fixture Controller" -admin -password - >/dev/null 2>&1
unset fixture_pass
id -Gn benchctl | tr ' ' '\n' | grep -qx admin
install -d -m 700 -o benchctl /Users/benchctl/.ssh
install -m 600 -o benchctl /var/root/cu-setup/setup-pub /Users/benchctl/.ssh/authorized_keys
printf '%s\n' 'benchctl ALL=(root) NOPASSWD: /usr/local/libexec/cu-bench-fixture' > /etc/sudoers.d/cu-benchctl
chmod 440 /etc/sudoers.d/cu-benchctl
visudo -cf /etc/sudoers.d/cu-benchctl >/dev/null
printf '%s\n' '#!/bin/sh' 'exec /opt/cu-bench/node /opt/cu-bench/bench/fixture.mjs "$@"' > /usr/local/libexec/cu-bench-fixture
chmod 755 /usr/local/libexec/cu-bench-fixture
data="/Users/$user/Library/Application Support/Terraform Works/Computer Use"
mkdir -p "$data" "/Users/$user/Library/LaunchAgents"
mkdir -p "$data/bin"
install -m 755 /opt/cu-bench/CUCredentials "$data/bin/CUCredentials"
plist="/opt/cu-bench/worker.plist"
cat > "$plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>works.terraform.cu-bench</string>
<key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/opt/cu-bench/node</string><string>/opt/cu-bench/src/worker.ts</string></array>
<key>StandardErrorPath</key><string>/tmp/cu-bench-worker.log</string>
</dict></plist>
PLIST
chown -R "$user" "$data"
chown root:wheel "$plist"
chmod 644 "$plist"
chmod 700 "$data"
printf '%s\n' "$user" > /etc/cu-arnavbench-image
cat > /usr/local/libexec/cu-bench-network <<'NETWORK'
#!/bin/sh
set -eu
test "$(/usr/sbin/sysctl -n hw.model | /usr/bin/cut -c1-10)" = VirtualMac
test -f /etc/cu-arnavbench-image
/sbin/pfctl -f - <<'PF'
set skip on lo0
block drop all label "cu-bench-egress"
pass quick inet proto udp from any port 68 to any port 67
pass quick inet proto udp from any port 67 to any port 68
pass in quick inet proto tcp to any port 22 flags any keep state
PF
/sbin/pfctl -s info 2>/dev/null | /usr/bin/grep -q 'Status: Enabled' || /sbin/pfctl -E
NETWORK
chmod 755 /usr/local/libexec/cu-bench-network
cat > /Library/LaunchDaemons/works.terraform.cu-bench-network.plist <<'NETWORK_PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>works.terraform.cu-bench-network</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array><string>/usr/local/libexec/cu-bench-network</string></array></dict></plist>
NETWORK_PLIST
chmod 644 /Library/LaunchDaemons/works.terraform.cu-bench-network.plist
rm -rf /var/root/cu-setup
dseditgroup -o edit -d "$user" -t user admin
if test -f /etc/sudoers.d/admin-nopasswd && grep -Eq '^admin[[:space:]]+ALL=\(ALL\)[[:space:]]+NOPASSWD:[[:space:]]+ALL$' /etc/sudoers.d/admin-nopasswd; then
  mv /etc/sudoers.d/admin-nopasswd /var/root/cu-bench-retired-admin-grant
fi
visudo -c >/dev/null
GUEST
} | "$tart" exec -i "$vm" /usr/bin/sudo -n /bin/bash -c 'IFS= read -r fixture_pass && export fixture_pass && exec /bin/bash -s'
printf 'Provisioned guest only. Use its GUI to grant the signed helper Accessibility, Screen Recording and Input Monitoring, then reboot once and power off the golden guest.\n'
