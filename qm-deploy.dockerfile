FROM node:24-alpine

LABEL qm.deploy-base=1

RUN apk add --no-cache python3 py3-pip bash git curl wget jq unzip tar ca-certificates

ENV HOME=/root
WORKDIR /app
EXPOSE 8080
