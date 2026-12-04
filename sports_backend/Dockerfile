FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev

COPY --chown=node:node . .
RUN npx prisma generate

ENV NODE_ENV=production
EXPOSE 4000
CMD ["node", "src/index.js"]
