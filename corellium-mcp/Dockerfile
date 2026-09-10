# syntax=docker/dockerfile:1

# --- Build stage: install all deps and compile TypeScript to dist/ ---
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src/ ./src/
RUN npm run build

# --- Runtime stage: production deps + compiled output only ---
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# The server binds localhost by default; inside a container it must bind the
# container interface for published ports to reach it.
ENV MCP_BIND_HOST=0.0.0.0
EXPOSE 3100
CMD ["node", "dist/src/index.js", "--http"]
