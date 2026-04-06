FROM node:24-bookworm-slim

WORKDIR /app

COPY package.json ./

COPY src ./src
COPY public ./public
COPY README.md ./
COPY .env.example ./

RUN mkdir -p data

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["npm", "start"]
