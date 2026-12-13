# Where the compatibility run tries extensions (see run.mjs): Linux, the
# Node.js that the app brings along, this app's code, and nothing of yours.
FROM node:24.24.0-bookworm
# What many extensions are for: without these they can only say that they
# are missing. Python, Git and a C compiler are in the image already.
RUN apt-get update && apt-get install -y --no-install-recommends cargo clangd cmake golang-go gopls php-cli ruby rustfmt && rm -rf /var/lib/apt/lists/*
COPY --from=eclipse-temurin:25-jre /opt/java/openjdk /usr/lib/jvm/java-25
COPY --from=dart:stable /usr/lib/dart /usr/lib/dart
COPY --from=docker:cli /usr/local/bin/docker /usr/local/bin/docker
ENV JAVA_HOME=/usr/lib/jvm/java-25 PATH=/usr/lib/jvm/java-25/bin:/usr/lib/dart/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npx vite build --logLevel warn -c vite.host.config.ts --outDir /app/host
# Vite unpacks its configuration in the one, and Vitest keeps modules in the other.
RUN mkdir -p node_modules/.vite-temp node_modules/.vitest-cache && chmod 1777 node_modules/.vite-temp node_modules/.vitest-cache
USER node
