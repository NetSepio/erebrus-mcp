# erebrus-mcp image
#   stdio (default, no token): docker run --rm -i ghcr.io/netsepio/erebrus-mcp
#   HTTP requires MCP_AUTH_TOKEN (16+ characters). Default bind is 127.0.0.1, so for HTTP in a
#   container set MCP_HOST=0.0.0.0 and publish the port on 127.0.0.1. Do not publish it on 0.0.0.0.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV MCP_TRANSPORT=stdio
ENV MCP_PORT=3100
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3100
ENTRYPOINT ["node", "dist/index.js"]
