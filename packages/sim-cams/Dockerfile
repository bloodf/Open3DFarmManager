FROM node:24.23.0-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c
WORKDIR /app
COPY packages/sim-cams/package.json ./
COPY packages/sim-cams/src ./src
COPY packages/sim-cams/fixtures ./fixtures
USER 10001:10001
ENV SIM_CAMERA_HOST=0.0.0.0 SIM_CAMERA_PORT=8112
EXPOSE 8112
CMD ["node", "src/cli.ts"]
