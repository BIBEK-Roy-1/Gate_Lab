FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js grading.js seed.json branches.json ./
COPY scans/ ./scans/
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node","server.js"]
