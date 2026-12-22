FROM bluenviron/mediamtx:1 AS mediamtx

FROM node:20-slim

WORKDIR /app

RUN apt-get update -y && \
    apt-get install -y --no-install-recommends ffmpeg curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

COPY --from=mediamtx /mediamtx /usr/local/bin/mediamtx

COPY package.json ./
RUN npm install --omit=dev

COPY mediamtx.yml entrypoint.sh server.js ./
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod +x /app/entrypoint.sh /usr/local/bin/mediamtx

EXPOSE 8080 8888

ENTRYPOINT ["/app/entrypoint.sh"]
