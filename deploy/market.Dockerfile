FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages packages
COPY integrations integrations
COPY market market
RUN pnpm install --frozen-lockfile --filter market... --filter sealwork-ens... --filter sealwork-bloxchain...
WORKDIR /app/market
ENV HOST=0.0.0.0
CMD ["pnpm", "start"]
