# One image for both processes: the API (default command) and the worker.

# The free models that take the singer out, write down the words and time them, 1.8 GB. They have a stage of their own, because they hardly ever change.
FROM node:22-bookworm-slim AS models
WORKDIR /app
COPY src/server/env.ts src/server/fetch-models.ts src/server/
COPY src/server/services/models.ts src/server/services/
RUN echo '{"type":"module"}' > package.json && node src/server/fetch-models.ts /models

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
# The program that runs the models comes with files for every system. Only those for Linux are needed.
RUN npm run build && npm prune --omit=dev && find node_modules/onnxruntime-node/bin/napi-v6 -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} +

FROM node:22-bookworm-slim
# ffmpeg does the audio and video work. The Noto fonts cover lyrics outside the Latin alphabet.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core fonts-noto-cjk tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data MODELS_DIR=/models
COPY --from=models /models /models
COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/src ./src
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "--import", "tsx", "src/server/main.ts"]
