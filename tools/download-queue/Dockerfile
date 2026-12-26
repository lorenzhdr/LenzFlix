FROM node:22.24.0-alpine3.25
WORKDIR /app
# Leserechte fest setzen: Der Nutzer 1000 muss die Dateien lesen können, egal wie sie auf das NAS kopiert wurden
COPY --chmod=755 server.mjs ./
COPY --chmod=755 src ./src
COPY --chmod=755 public ./public
ENV NODE_ENV=production
USER 1000:10
EXPOSE 8095
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 CMD ["node", "server.mjs", "--health"]
CMD ["node", "server.mjs"]
