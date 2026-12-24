FROM oven/bun:1.4.4
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY src src
COPY scenes scenes
CMD ["bun", "src/main.ts"]
