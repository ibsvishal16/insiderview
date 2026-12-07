# Deploying Insiderview Web Terminal on Oracle Cloud (OCI Always Free)

Run Insiderview 24/7 in any modern desktop or mobile browser using an **OCI Always Free VM.Standard.A1.Flex (ARM64 Ampere)** Ubuntu instance (e.g., 2 OCPU / 12 GB RAM or 4 OCPU / 24 GB RAM).

---

## 1. Provision the OCI VM & Open VCN Ingress Rules

1. In Oracle Cloud Console -> **Compute -> Instances -> Create Instance**:
   - Image: **Ubuntu 22.04 LTS** or **24.04 LTS (aarch64)** (`VM.Standard.A1.Flex`).
   - Assign a public IPv4 address.
2. Open your Virtual Cloud Network (**Networking -> Virtual Cloud Networks -> Subnet -> Security List**):
   - Add **Ingress Rules**:
     - Source CIDR `0.0.0.0/0`, Protocol **TCP**, Destination Port Range **`80`** (HTTP / ACME Let's Encrypt challenge)
     - Source CIDR `0.0.0.0/0`, Protocol **TCP**, Destination Port Range **`443`** (HTTPS + WSS)
     - Keep Port **`22`** restricted to your admin IP for SSH.

---

## 2. Run the Idempotent Setup Script

SSH into your OCI Ubuntu VM and clone/copy the repository, then run:

```bash
sudo bash deploy/oracle-cloud/setup_oci_ubuntu.sh
```

What `setup_oci_ubuntu.sh` configures cleanly:
- Installs Python 3, Node.js 20+, and Caddy.
- Builds the Vite Web SPA (`dist/` with `VITE_USE_PLATFORM_V2=true`).
- Stores persistent SQLite WAL state at `/var/lib/insiderview/platform_v2.db`.
- Installs and enables `insiderview-v2.service` (auto-restart, 2 GB memory cap) and `/etc/caddy/Caddyfile`.
- Opens Ubuntu `ufw` and OCI `iptables` rules for ports `80` and `443`.

---

## 3. Configure Security Token, Live Feeds & Automatic HTTPS

Edit `/etc/insiderview/insiderview.env` on the VM:

```bash
sudo nano /etc/insiderview/insiderview.env
```

Recommended production settings:
```dotenv
VITE_USE_PLATFORM_V2=true
USE_PLATFORM_V2=true
INSIDERVIEW_WEB_ACCESS_TOKEN=<generate-long-random-hex-token>
INSIDERVIEW_CORS_ORIGINS=https://terminal.yourdomain.com
PLATFORM_V2_ENABLE_REAL_EXNESS=true
INSIDERVIEW_EXNESS_ACCOUNT_ID=...
INSIDERVIEW_EXNESS_API_KEY=...
INSIDERVIEW_EXNESS_API_SECRET=...
INSIDERVIEW_EXNESS_WS_URL=...
GEMINI_API_KEY=...
```

To enable automatic Let's Encrypt HTTPS (`https://` + `wss://`), point your DNS A-record to the OCI Public IP and set `$INSIDERVIEW_DOMAIN` (or edit the site block in `/etc/caddy/Caddyfile`):

```bash
sudo sed -i 's/{$INSIDERVIEW_DOMAIN::80}/terminal.yourdomain.com/' /etc/caddy/Caddyfile
sudo systemctl restart insiderview-v2 caddy
```

---

## 4. Verify Live Deployment

1. Check local health on the VM:
   ```bash
   curl -fsS http://127.0.0.1:8000/api/v2/health
   sudo journalctl -u insiderview-v2 -n 40 --no-pager
   ```
2. Open `https://terminal.yourdomain.com` in your browser:
   - Desktop window chrome buttons are hidden automatically.
   - Enter `INSIDERVIEW_WEB_ACCESS_TOKEN` when prompted by the **Insiderview Cloud Access** dialog.
   - Footer displays `Engine Healthy` and live `LIVE WS` stream badge.
