# Image for the Cloudflare Container that runs the API and the background work (see wrangler.jsonc).
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# tsx (a dev dependency) runs the TypeScript sources directly, as in Dev/Test.
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY db ./db
EXPOSE 8080 9465
USER node
CMD ["npx", "tsx", "src/api/container-main.ts"]
