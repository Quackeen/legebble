FROM node:22-alpine
# pdftotext for PDF books; everything else is plain Node.
RUN apk add --no-cache poppler-utils
WORKDIR /app
COPY server.js ./
COPY lib ./lib
COPY shared ./shared
ENV BOOKS_DIR=/books CACHE_DIR=/cache DATA_DIR=/data PORT=8098 NODE_ENV=production
EXPOSE 8098
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8098/health >/dev/null || exit 1
CMD ["node", "server.js"]
