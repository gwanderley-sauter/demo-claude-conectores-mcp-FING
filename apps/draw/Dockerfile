# syntax=docker/dockerfile:1
# Build a partir da raiz do repo: docker build -f apps/draw/Dockerfile .

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/draw/package.json apps/draw/
COPY apps/mcp/package.json apps/mcp/
RUN npm ci
COPY packages/shared packages/shared
COPY apps/draw apps/draw
RUN npm run build -w @mosaico/shared && npm run build -w @mosaico/draw

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/draw/package.json apps/draw/
COPY apps/mcp/package.json apps/mcp/
RUN npm ci --omit=dev --workspace @mosaico/draw && npm cache clean --force

FROM node:24-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/shared/fonts packages/shared/fonts
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY apps/draw/package.json apps/draw/
COPY --from=build /app/apps/draw/dist apps/draw/dist
USER node
EXPOSE 8080
CMD ["node", "apps/draw/dist/server.js"]
