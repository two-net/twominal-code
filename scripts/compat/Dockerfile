# Where the compatibility run tries extensions (see run.mjs): Linux, the
# Node.js that the app brings along, this app's code, and nothing of yours.
FROM node:24.24.0-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npx vite build --logLevel warn -c vite.host.config.ts --outDir /app/host
# Vite unpacks its configuration there.
RUN mkdir -p node_modules/.vite-temp && chmod 1777 node_modules/.vite-temp
USER node
