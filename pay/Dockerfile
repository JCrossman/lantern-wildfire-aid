FROM node:24-alpine AS build
WORKDIR /srv/service
COPY ui-kit /srv/ui-kit
COPY package*.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build --if-present && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production SEED_DIR=/srv/story/data
WORKDIR /srv/service
COPY --from=build /srv/service ./
COPY --from=build /srv/ui-kit /srv/ui-kit
COPY story/data /srv/story/data
USER node
CMD ["npm", "start"]
