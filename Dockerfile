FROM oven/bun:1.4.4
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY src src
COPY scenes scenes
COPY site site
COPY docs docs
COPY README.md AGENTS.md LICENSE ./
CMD ["bun", "src/main.ts"]
