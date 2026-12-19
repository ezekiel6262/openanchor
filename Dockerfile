# One container: anchor server (SEP-1/10/24/38 + API) and the Next.js app on one port.
# Contracts are already deployed to testnet; their ids are in deployments/testnet.json.
FROM node:22-slim
WORKDIR /srv
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY anchor-server/package.json anchor-server/
COPY app/package.json app/
COPY scripts/package.json scripts/
RUN npm ci --include=dev
COPY packages packages
COPY anchor-server anchor-server
COPY app app
COPY scripts scripts
COPY deployments deployments
RUN npm run build
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
