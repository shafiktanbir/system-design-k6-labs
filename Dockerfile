FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY sql ./sql
COPY src ./src
COPY labs ./labs

# Security best practice (Kyverno-compliant): never run production containers as root
USER node
EXPOSE 4300

CMD ["node", "src/server.mjs"]
