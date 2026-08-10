#!/usr/bin/env bash
set -euo pipefail
root=/mnt/d/code/qm
cd "$root"

echo "=== 预检 ==="
docker ps >/dev/null 2>&1 && docker exec weclaw pg_isready -U postgres >/dev/null 2>&1 && echo "Postgres: OK" || { echo "Postgres 不可用！先启动: docker compose -f /home/remexs/postgres/docker-compose.yml up -d"; exit 1; }
for p in 8080 8090 8096 8098; do
  pid=$(ss -tlnp 2>/dev/null | grep ":$p " | grep -oP 'pid=\K[0-9]+' | head -1)
  [ -n "$pid" ] && { echo "端口 $p 已有进程 $pid，先杀掉"; kill -9 "$pid" 2>/dev/null || true; sleep 1; }
done

cd "$root"
echo "启动 core（WSL 盘 I/O 慢，需 60-120s，请耐心）..."
setsid nohup node --env-file-if-exists=.env src/index.ts > /tmp/qm-core.log 2>&1 < /dev/null &

cd "$root/plugins/web-ui"
echo "启动 web-ui server..."
PORT=8096 setsid nohup node --env-file-if-exists=.env server/index.ts > /tmp/qm-web.log 2>&1 < /dev/null &

cd "$root/plugins/admin"
echo "启动 admin..."
NODE_ENV=test ALLOW_UNSIGNED_TEST_IDENTITY=1 PORT=8090 CORE_API_URL=http://127.0.0.1:8080 CORE_ORG_ID=acme ADMIN_BASE_PATH=/admin \
  setsid nohup node --env-file-if-exists="$root/.env" src/index.ts > /tmp/qm-admin.log 2>&1 < /dev/null &

cd "$root/plugins/portal"
echo "启动 portal..."
PORT=8098 PORTAL_PUBLIC_URL=http://localhost:8098 CORE_API_URL=http://127.0.0.1:8080 CORE_ORG_ID=acme \
  WEB_UI_UPSTREAM=http://localhost:8096 ADMIN_UPSTREAM=http://localhost:8090 \
  PORTAL_SESSION_SECRET="$(openssl rand -hex 32)" NODE_ENV=development PORTAL_LOCAL_AUTH_BYPASS=1 \
  PORTAL_DEV_PRINCIPAL=alice QM_LOCALE=zh-CN \
  setsid nohup node src/index.ts > /tmp/qm-portal.log 2>&1 < /dev/null &

echo "已发起全部服务，等待 core 就绪（最多 180s）..."
for i in $(seq 1 18); do
  sleep 10
  if ss -tlnp 2>/dev/null | grep -q ":8080 "; then echo "core 就绪（$((i*10))s）"; break; fi
  echo "  等待 core... $((i*10))s"
done
for p in 8080 8090 8096 8098; do
  curl -s -o /dev/null -w "$p:%{http_code} " --max-time 4 http://127.0.0.1:$p/ 2>/dev/null || echo -n "$p:down "
done
echo
echo "完成"
