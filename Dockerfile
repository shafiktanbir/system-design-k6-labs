FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

# Security best practice (Kyverno-compliant): never run production containers as root
USER node
EXPOSE 4300

CMD ["node", "src/server.mjs"]
