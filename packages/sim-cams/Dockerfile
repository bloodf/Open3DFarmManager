FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
WORKDIR /app
COPY packages/sim-cams/package.json ./
COPY packages/sim-cams/src ./src
COPY packages/sim-cams/fixtures ./fixtures
USER 10001:10001
ENV SIM_CAMERA_HOST=0.0.0.0 SIM_CAMERA_PORT=8112
EXPOSE 8112
CMD ["node", "src/cli.ts"]
