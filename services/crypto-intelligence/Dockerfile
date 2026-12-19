FROM node:24-alpine
WORKDIR /app
COPY services/crypto-intelligence/providers.mjs services/crypto-intelligence/server.mjs ./
ENV NODE_ENV=production CRYPTO_BIND_HOST=0.0.0.0 PORT=8787
USER node
EXPOSE 8787
CMD ["node","server.mjs"]
