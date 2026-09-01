#!/usr/bin/env bash
set -euo pipefail

APP_DIR=/data/qm
DATA_DIR=/data/qm/data
DOCKER_DATA=/data/qm/docker
PG_CONTAINER=${PG_CONTAINER:-common-postgres}

cd "$APP_DIR"

echo "[1] 环境检查"
node --version | grep -qE "^v(2[4-9]|[3-9][0-9])" || { echo "需要 Node.js >= 24（当前 $(node --version)）"; exit 1; }
docker info >/dev/null 2>&1 || { echo "需要 Docker 且当前用户可用"; exit 1; }
docker exec "$PG_CONTAINER" psql --version >/dev/null 2>&1 || { echo "需要 postgres 容器（$PG_CONTAINER）"; exit 1; }

echo "[2] 数据目录（挂载指定目录）"
mkdir -p "$DATA_DIR" "$DOCKER_DATA" /data/qm/volumes
if [ ! -f /etc/docker/daemon.json ]; then
  printf '{"data-root":"%s"}\n' "$DOCKER_DATA" | sudo tee /etc/docker/daemon.json >/dev/null
  sudo systemctl restart docker || sudo service docker restart || true
fi

echo "[3] .env 配置"
if [ ! -f .env ]; then cp .env.example .env; fi
for v in CORE_SIGNING_SECRET CAPABILITY_SECRET PORTAL_IDENTITY_SECRET CONNECTOR_SECRET_KEY SKILL_SIGNING_SECRET; do
  if ! grep -q "^$v=.\{20,\}" .env; then
    printf '%s=%s\n' "$v" "$(openssl rand -hex 32)" >> .env
  fi
done
for kv in "NODE_ENV=production" "HARNESS=pi" "SANDBOX_BACKEND=local" "SESSION_STORE=postgres" "QM_LOCALE=zh-CN" "DEPLOY_IMAGE=qm-deploy-node:latest" "DATA_DIR=$DATA_DIR"; do
  key=${kv%%=*}
  grep -q "^$key=" .env || printf '%s\n' "$kv" >> .env
done
echo "[4] 数据库连接检查（不动数据库——只验证连接）"
if ! grep -q "^DATABASE_URL=" .env; then
  echo "DATABASE_URL 未配置——请先在 .env 提供已有数据库连接串"
  echo "（qm 不自动建库——需你预先建好 qm_prod 并授权）"
  exit 1
fi
DB_URL=$(grep "^DATABASE_URL=" .env | head -1 | cut -d= -f2-)
docker exec "$PG_CONTAINER" psql "$DB_URL" -tAc "SELECT 1" >/dev/null 2>&1 \
  || { echo "数据库连接失败——请确认 DATABASE_URL 正确且库已存在"; exit 1; }


echo "[5] 依赖与构建"
npm ci --no-audit --no-fund
(cd plugins/web-ui && npm run build)

echo "[6] 镜像导入（本机导出——不从公网下载）"
docker load -i /tmp/qm-images.tar

echo "[7] systemd 服务"
NODE_BIN=$(command -v node)
for svc in qm-core qm-webui qm-admin qm-portal qm-worker; do
  sed "s|{{NODE_BIN}}|$NODE_BIN|g; s|{{APP_DIR}}|$APP_DIR|g" "scripts/prod/systemd/$svc.service" | sudo tee "/etc/systemd/system/$svc.service" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now qm-core qm-webui qm-admin qm-portal qm-worker

echo "[8] 验证"
sleep 3
for probe in "8080" "8096" "8090" "8098"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "http://127.0.0.1:$probe/" || echo "down")
  echo "端口 $probe -> $code"
done
echo "完成——访问 http://$(hostname -I | awk '{print $1}'):8096/"
echo "数据目录：$DATA_DIR（qm 数据）/ $DOCKER_DATA（docker 数据根）"
