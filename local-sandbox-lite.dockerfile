FROM node:24-alpine

LABEL qm.sandbox=1

RUN apk add --no-cache bash git curl wget jq unzip gnupg python3 py3-pip nftables ca-certificates tar

COPY aws/microvm-agent/agent.mjs /opt/microvm-agent/agent.mjs

ENV HOME=/root
WORKDIR /root
EXPOSE 8080
CMD ["node", "/opt/microvm-agent/agent.mjs"]
