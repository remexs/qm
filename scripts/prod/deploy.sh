#!/usr/bin/env bash
set -euo pipefail

SERVER=${SERVER:-192.168.10.20}
SSH_USER=${SSH_USER:-root}
SSH_PASS=${SSH_PASS:-'Cwr@123.com'}
export SSHPASS=${SSH_PASS:-'Cwr@123.com'}
REMOTE_DIR=/data/qm
BUNDLE=/tmp/qm-hans.bundle
IMAGES=/tmp/qm-images.tar
IMAGES_LIST="node:24-alpine qm-sandbox-local qm-deploy-node:latest"
SSH="sshpass -e ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $SSH_USER@$SERVER"
SCP="sshpass -e scp -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"

echo "[1/5] 打包汉化代码（git bundle）"
git bundle create "$BUNDLE" --all

echo "[2/5] 导出 Docker 镜像（本机——不从公网下载）"
for img in $IMAGES_LIST; do docker image inspect "$img" >/dev/null 2>&1 || { echo "缺少镜像 $img——请先在本机构建"; exit 1; }; done
docker save $IMAGES_LIST -o "$IMAGES"

echo "[3/5] 传输到 $SERVER"
$SCP "$BUNDLE" "$SSH_USER@$SERVER:/tmp/qm-hans.bundle"
$SCP "$IMAGES" "$SSH_USER@$SERVER:/tmp/qm-images.tar"

echo "[4/5] 服务器部署目录（$REMOTE_DIR）"
$SSH "mkdir -p $REMOTE_DIR && if [ -z \"\$(ls -A $REMOTE_DIR 2>/dev/null | grep -v '^\.env$\|^data$\|^docker$\|^volumes$\|^node_modules$\|^dist\|^plugins/web-ui/dist-web\$')\" ]; then cd $REMOTE_DIR && git init -q && git remote add origin /tmp/qm-hans.bundle 2>/dev/null || true && git fetch -q origin && git checkout -q -B main origin/i18n 2>/dev/null || git clone -q /tmp/qm-hans.bundle $REMOTE_DIR.tmp && mv $REMOTE_DIR.tmp/* $REMOTE_DIR/ 2>/dev/null || true; else cd $REMOTE_DIR && git remote set-url origin /tmp/qm-hans.bundle 2>/dev/null || true && git fetch -q origin && git checkout -q -B main origin/i18n; fi"

echo "[5/5] 服务器执行安装（镜像导入 + 数据目录挂载）"
$SSH "docker load -i /tmp/qm-images.tar && bash $REMOTE_DIR/scripts/prod/setup.sh"

echo "完成——访问 http://$SERVER:8096/"
