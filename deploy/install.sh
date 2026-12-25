#!/bin/bash
# Installs or updates filen-mcp as a service. Run as root INSIDE a Debian 13 container or VM, not on the Proxmox host.
# Usage: deploy/install.sh <IP address or DNS name that machines will connect to>
set -euo pipefail

address=${1:?Usage: install.sh <IP address or DNS name that machines will connect to>}
[[ $address =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Invalid address: $address" >&2; exit 1; }
[[ $EUID -eq 0 ]] || { echo "Run as root." >&2; exit 1; }
if command -v pveversion >/dev/null; then
	echo "This is the Proxmox host. Run this inside a container instead." >&2
	exit 1
fi
src=$(cd "$(dirname "$0")/.." && pwd)
[[ $src != /opt/filen-mcp ]] || { echo "Clone the repository somewhere other than /opt/filen-mcp." >&2; exit 1; }

apt-get update -q
apt-get install -yq nodejs npm openssl
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=12)?0:1)' ||
	{ echo "Node 20.12 or later is required; Debian 13 includes it." >&2; exit 1; }

id filen-mcp &>/dev/null || useradd --system --home-dir /var/lib/filen-mcp --shell /usr/sbin/nologin filen-mcp
install -d -m 0700 -o filen-mcp -g filen-mcp /var/lib/filen-mcp
install -d -m 0750 -o root -g filen-mcp /etc/filen-mcp
install -d /opt/filen-mcp
rm -rf /opt/filen-mcp/src /opt/filen-mcp/rsa-shim /opt/filen-mcp/scripts
cp -r "$src/src" "$src/rsa-shim" "$src/scripts" "$src/package.json" "$src/package-lock.json" "$src/LICENSE" /opt/filen-mcp/
chmod -R u=rwX,go=rX /opt/filen-mcp
(cd /opt/filen-mcp && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && node scripts/use-rsa-shim.js)

# Kept on updates, because every machine trusts this exact certificate.
if [[ ! -e /etc/filen-mcp/cert.pem ]]; then
	if [[ $address =~ ^[0-9.]+$ ]]; then san="IP:$address"; else san="DNS:$address"; fi
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -subj "/CN=filen-mcp" \
		-addext "subjectAltName=$san" -keyout /etc/filen-mcp/key.pem -out /etc/filen-mcp/cert.pem
	chown root:filen-mcp /etc/filen-mcp/key.pem
	chmod 0640 /etc/filen-mcp/key.pem
	chmod 0644 /etc/filen-mcp/cert.pem
fi
if [[ ! -e /etc/filen-mcp/env ]]; then
	cat >/etc/filen-mcp/env <<-EOF
		FILEN_HTTP_HOST=0.0.0.0
		FILEN_HTTP_PORT=8787
		FILEN_TLS_CERT=/etc/filen-mcp/cert.pem
		FILEN_TLS_KEY=/etc/filen-mcp/key.pem
		FILEN_SESSION_FILE=/var/lib/filen-mcp/session
		FILEN_DEVICES_FILE=/var/lib/filen-mcp/devices.json
	EOF
fi

# "filen-mcp login" and "filen-mcp device ..." run as the service user, with the service's settings.
cat >/usr/local/bin/filen-mcp <<'EOF'
#!/bin/bash
set -euo pipefail
case "${1:-}" in
login | device) ;;
*) echo "Usage: filen-mcp login | device add <name> [--read-only] | device remove <name> | device list" >&2; exit 1 ;;
esac
set -a; . /etc/filen-mcp/env; set +a
cd /
runuser -u filen-mcp -- /usr/bin/node /opt/filen-mcp/src/index.js "$@"
if [[ $1 == login ]]; then systemctl restart filen-mcp; fi
EOF
chmod 0755 /usr/local/bin/filen-mcp

install -m 0644 "$src/deploy/filen-mcp.service" /etc/systemd/system/filen-mcp.service
systemctl daemon-reload
systemctl enable filen-mcp
systemctl restart filen-mcp
sleep 2
systemctl is-active filen-mcp
echo "Installed. Next: filen-mcp login, then filen-mcp device add <name> for each machine."
