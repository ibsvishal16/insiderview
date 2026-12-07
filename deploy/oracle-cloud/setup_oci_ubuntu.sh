#!/usr/bin/env bash
# Idempotent Oracle Cloud Infrastructure (OCI) Ubuntu 22.04/24.04 (ARM64 & x86_64) Deployment Script
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/insiderview}"
DATA_DIR="${DATA_DIR:-/var/lib/insiderview}"
LOG_DIR="${LOG_DIR:-/var/log/insiderview}"
ENV_DIR="/etc/insiderview"
REPO_SRC="${REPO_SRC:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"

echo "[1/7] Installing system prerequisites (Python 3, Node.js 20+, Caddy, build tools)..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl gnupg ca-certificates lsb-release debian-keyring debian-archive-keyring apt-transport-https git sqlite3 python3 python3-venv python3-pip

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y
  apt-get install -y caddy
fi

echo "[2/7] Creating service user and persistent AppData/DB directories..."
if ! id -u insiderview >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin insiderview
fi
mkdir -p "$APP_DIR" "$DATA_DIR" "$LOG_DIR" "$ENV_DIR"

echo "[3/7] Syncing application files into $APP_DIR..."
if [ "$REPO_SRC" != "$APP_DIR" ]; then
  rm -rf "$APP_DIR/src" "$APP_DIR/platform_v2"
  cp -a "$REPO_SRC/package.json" "$REPO_SRC/tsconfig.json" "$REPO_SRC/vite.config.ts" "$REPO_SRC/index.html" "$APP_DIR/"
  [ -f "$REPO_SRC/package-lock.json" ] && cp -a "$REPO_SRC/package-lock.json" "$APP_DIR/"
  cp -a "$REPO_SRC/src" "$APP_DIR/src"
  cp -a "$REPO_SRC/platform_v2" "$APP_DIR/platform_v2"
  [ -d "$REPO_SRC/scripts" ] && cp -a "$REPO_SRC/scripts" "$APP_DIR/scripts"
fi

echo "[4/7] Creating Python virtual environment and installing backend dependencies..."
python3 -m venv "$APP_DIR/venv"
"$APP_DIR/venv/bin/pip" install --upgrade pip
"$APP_DIR/venv/bin/pip" install fastapi uvicorn aiosqlite pydantic httpx websockets

echo "[5/7] Building Vite frontend bundle with VITE_USE_PLATFORM_V2=true..."
cd "$APP_DIR"
if [ -f "$APP_DIR/package-lock.json" ]; then
  npm ci
else
  npm install
fi
VITE_USE_PLATFORM_V2=true npx vite build

echo "[6/7] Configuring environment, systemd unit, Caddyfile & firewall ports 80/443..."
if [ ! -f "$ENV_DIR/insiderview.env" ]; then
  cat <<'EOF' > "$ENV_DIR/insiderview.env"
VITE_USE_PLATFORM_V2=true
USE_PLATFORM_V2=true
PLATFORM_V2_ENABLE_REAL_EXNESS=false
INSIDERVIEW_EXNESS_ACCOUNT_ID=
INSIDERVIEW_EXNESS_API_KEY=
INSIDERVIEW_EXNESS_API_SECRET=
INSIDERVIEW_EXNESS_WS_URL=
GEMINI_API_KEY=
INSIDERVIEW_WEB_ACCESS_TOKEN=change-me-strong-random-token
INSIDERVIEW_CORS_ORIGINS=
EOF
  chmod 600 "$ENV_DIR/insiderview.env"
fi

chown -R insiderview:insiderview "$APP_DIR" "$DATA_DIR" "$LOG_DIR" "$ENV_DIR"

cp "$REPO_SRC/deploy/oracle-cloud/insiderview-v2.service" /etc/systemd/system/insiderview-v2.service
cp "$REPO_SRC/deploy/oracle-cloud/Caddyfile" /etc/caddy/Caddyfile

# Configure OS firewall (UFW if active, plus iptables rules used on OCI Ubuntu images)
if command -v ufw >/dev/null 2>&1; then
  ufw allow 22/tcp >/dev/null 2>&1 || true
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
fi
if command -v iptables >/dev/null 2>&1; then
  iptables -C INPUT -m state --state NEW -p tcp --dport 80 -j ACCEPT >/dev/null 2>&1 || iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT || true
  iptables -C INPUT -m state --state NEW -p tcp --dport 443 -j ACCEPT >/dev/null 2>&1 || iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT || true
  command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save >/dev/null 2>&1 || true
fi

echo "[7/7] Enabling and starting insiderview-v2 and Caddy..."
systemctl daemon-reload
systemctl enable --now insiderview-v2
systemctl enable caddy
systemctl restart caddy

echo "Deployment complete. Check health: curl -fsS http://127.0.0.1:8000/api/v2/health"
