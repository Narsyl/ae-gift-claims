FROM node:24-bookworm-slim
WORKDIR /app
COPY *.mjs ./
COPY assets ./assets
RUN node --test test.mjs
ENV HOST=0.0.0.0
CMD ["node","server.mjs"]
