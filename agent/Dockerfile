# صورة وكيل مزود linko: اتصال صادر فقط دون أي منفذ وارد
FROM node:20-alpine
WORKDIR /app
COPY linko-agent.mjs /app/linko-agent.mjs
ENV LINKO_DATA_DIR=/data
VOLUME ["/data"]
USER node
CMD ["node", "/app/linko-agent.mjs"]
