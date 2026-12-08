FROM node:22-alpine

WORKDIR /app

COPY package.json SKILL.md ./
COPY src ./src
COPY skills ./skills

USER node

ENTRYPOINT ["node", "src/run.mjs"]
CMD ["--serve-mcp"]
