# The generator with psql. `keep` loads an empty database and refreshes it every day.
FROM node:22-alpine
RUN apk add --no-cache postgresql17-client
WORKDIR /app
COPY casa-alameda.mjs package.json ./
COPY lib ./lib
USER node
ENTRYPOINT ["node", "casa-alameda.mjs"]
CMD ["keep"]
