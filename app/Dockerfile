FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . ./
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production PORT=4001 SEED_DIR=/app/story/data
WORKDIR /app
COPY --from=build /app/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/fixtures ./fixtures
COPY --from=build /app/dist ./dist
COPY story/ ./story/
USER node
EXPOSE 4001
CMD ["npm", "start"]
