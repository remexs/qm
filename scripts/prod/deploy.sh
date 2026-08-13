#!/usr/bin/env bash
set -euo pipefail

SERVER=${SERVER:-192.168.10.20}
SSH_USER=${SSH_USER:-root}
REMOTE_DIR=/opt/qm
BUNDLE=/tmp/qm-hans.bundle
SSH="ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $SSH_USER@$SERVER"
SCP="scp -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"

echo "[1/4] 打包汉化代码（git bundle）"
git bundle create "$BUNDLE" --all

echo "[2/4] 传输到 $SERVER"
$SCP "$BUNDLE" "$SSH_USER@$SERVER:/tmp/qm-hans.bundle"

echo "[3/4] 服务器部署目录"
$SSH "mkdir -p $REMOTE_DIR && if [ -z \"\$(ls -A $REMOTE_DIR 2>/dev/null | grep -v '^\.env$\|^data$\|^node_modules$\|^dist\|^plugins/web-ui/dist-web$\' )\" ]; then cd $REMOTE_DIR && git init -q && git remote add origin /tmp/qm-hans.bundle 2>/dev/null || true && git fetch -q origin && git checkout -q -B main origin/main 2>/dev/null || git clone -q /tmp/qm-hans.bundle $REMOTE_DIR.tmp && mv $REMOTE_DIR.tmp/* $REMOTE_DIR/ 2>/dev/null || true; else cd $REMOTE_DIR && git remote set-url origin /tmp/qm-hans.bundle 2>/dev/null || true && git fetch -q origin && git checkout -q -B main origin/main; fi"

echo "[4/4] 服务器执行安装"
$SSH "bash $REMOTE_DIR/scripts/prod/setup.sh"

echo "完成——访问 http://$SERVER:8096/"
