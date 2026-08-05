#!/usr/bin/env bash
set -euo pipefail
root=/mnt/d/code/qm
cd "$root"
echo "启动 core（需 ~70s）..."
nohup node --env-file-if-exists=.env src/index.ts > /tmp/qm-core.log 2>&1 &

cd "$root/plugins/web-ui"
echo "启动 web-ui server..."
nohup node --env-file-if-exists=.env server/index.ts > /tmp/qm-web.log 2>&1 &

cd "$root/plugins/admin"
echo "启动 admin..."
NODE_ENV=test ALLOW_UNSIGNED_TEST_IDENTITY=1 PORT=8090 CORE_API_URL=http://127.0.0.1:8080 CORE_ORG_ID=acme ADMIN_BASE_PATH=/admin \
  nohup node --env-file-if-exists="$root/.env" src/index.ts > /tmp/qm-admin.log 2>&1 &

cd "$root/plugins/portal"
echo "启动 portal..."
PORT=8098 PORTAL_PUBLIC_URL=http://localhost:8098 CORE_API_URL=http://127.0.0.1:8080 CORE_ORG_ID=acme \
  WEB_UI_UPSTREAM=http://localhost:8096 ADMIN_UPSTREAM=http://localhost:8090 \
  PORTAL_SESSION_SECRET="$(openssl rand -hex 32)" NODE_ENV=development PORTAL_LOCAL_AUTH_BYPASS=1 \
  PORTAL_DEV_PRINCIPAL=alice QM_LOCALE=zh-CN \
  nohup node src/index.ts > /tmp/qm-portal.log 2>&1 &

echo "已发起全部服务，等待 core 就绪..."
sleep 75
for p in 8080 8090 8096 8098; do
  curl -s -o /dev/null -w "$p:%{http_code} " --max-time 4 http://127.0.0.1:$p/ 2>/dev/null || echo -n "$p:down "
done
echo
echo "完成"
