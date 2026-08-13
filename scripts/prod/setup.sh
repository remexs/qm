#!/usr/bin/env bash
set -euo pipefail

cd /opt/qm
APP_DIR=/opt/qm
DB_NAME=qm_prod
DB_USER=qm

echo "[1] 环境检查"
node --version | grep -qE "^v(2[4-9]|[3-9][0-9])" || { echo "需要 Node.js >= 24（当前 $(node --version)）"; exit 1; }
docker info >/dev/null 2>&1 || { echo "需要 Docker 且当前用户可用"; exit 1; }
command -v psql >/dev/null || { echo "需要 postgres 客户端（psql）"; exit 1; }

echo "[2] .env 配置"
if [ ! -f .env ]; then cp .env.example .env; fi
for v in CORE_SIGNING_SECRET CAPABILITY_SECRET PORTAL_IDENTITY_SECRET CONNECTOR_SECRET_KEY SKILL_SIGNING_SECRET; do
  if ! grep -q "^$v=.\{20,\}" .env; then
    printf '%s=%s\n' "$v" "$(openssl rand -hex 32)" >> .env
  fi
done
for kv in "NODE_ENV=production" "HARNESS=pi" "SANDBOX_BACKEND=local" "SESSION_STORE=postgres" "QM_LOCALE=zh-CN" "DEPLOY_IMAGE=qm-deploy-node:latest"; do
  key=${kv%%=*}
  grep -q "^$key=" .env || printf '%s\n' "$kv" >> .env
done
if ! grep -q "^DATABASE_URL=" .env; then
  DB_PASS=$(openssl rand -hex 16)
  printf 'DATABASE_URL=postgres://%s:%s@127.0.0.1:5432/%s\n' "$DB_USER" "$DB_PASS" "$DB_NAME" >> .env
fi

echo "[3] 建库（Postgres 已装——幂等）"
DB_PASS=$(grep -oP 'postgres://qm:\K[^@]+' .env | head -1)
sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE USER $DB_USER WITH PASSWORD '$DB_PASS'"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE DATABASE $DB_NAME OWNER $DB_USER"
sudo -u postgres psql -d "$DB_NAME" -c "GRANT ALL ON SCHEMA public TO $DB_USER" >/dev/null 2>&1 || true

echo "[4] 依赖与构建"
npm ci --no-audit --no-fund
(cd plugins/web-ui && npm run build)

echo "[5] 沙箱与部署镜像"
docker pull node:24-alpine || true
docker build -f local-sandbox-lite.dockerfile -t qm-sandbox-local . || true
docker build -f qm-deploy.dockerfile -t qm-deploy-node:latest . || true

echo "[6] systemd 服务"
NODE_BIN=$(command -v node)
for svc in qm-core qm-webui qm-admin qm-portal qm-worker; do
  sed "s|{{NODE_BIN}}|$NODE_BIN|g; s|{{APP_DIR}}|$APP_DIR|g" "scripts/prod/systemd/$svc.service" | sudo tee "/etc/systemd/system/$svc.service" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now qm-core qm-webui qm-admin qm-portal qm-worker

echo "[7] 验证"
sleep 3
for probe in "8080" "8096" "8090" "8098"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "http://127.0.0.1:$probe/" || echo "down")
  echo "端口 $probe -> $code"
done
echo "完成——访问 http://$(hostname -I | awk '{print $1}'):8096/"
