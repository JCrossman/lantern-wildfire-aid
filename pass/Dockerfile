FROM node:24-alpine
WORKDIR /srv/pass
COPY pass/package*.json ./
RUN npm ci --no-audit --no-fund
COPY pass/ ./
COPY story/data/ /srv/story/data/
RUN npm run build && mkdir -p /srv/pass/.data && chown -R node:node /srv/pass/.data
ENV NODE_ENV=production PORT=4002 SEED_DIR=/srv/story/data
USER node
EXPOSE 4002
CMD ["npm", "start"]
