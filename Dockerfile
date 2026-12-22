# Twiggy API (commerce REST, MCP server and Genie chat) for any container host.
#   docker build -t twiggy-api .
#   docker run -p 4000:4000 --env-file apps/api/.env twiggy-api
# With no DATABASE_URL it uses embedded Postgres (PGlite) in /data; mount a volume to keep it.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @twiggy/api...
COPY twiggy_genie_v1 twiggy_genie_v1
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @twiggy/api build

FROM base AS runtime
ENV NODE_ENV=production PORT=4000 DATABASE_URL=pglite:/data/pglite AUTO_MIGRATE=true
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --filter @twiggy/api
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY apps/api/drizzle apps/api/drizzle
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["node", "dist/server.js"]
