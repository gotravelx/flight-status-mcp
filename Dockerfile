# syntax=docker/dockerfile:1
FROM node:20-alpine

WORKDIR /app
COPY package.json package-lock.json* ./
ARG NPM_REGISTRY=https://centraluhg.jfrog.io/artifactory/api/npm/curo-um-npm-vir/
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc,required=true \
    npm install --omit=dev --ignore-scripts --registry="${NPM_REGISTRY}"
COPY server.mjs discovery-auth.mjs ./

ENV NODE_ENV=production
ENV HOST=0.0.0.0
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
