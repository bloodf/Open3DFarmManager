FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
RUN node --input-type=module -e "const r = await fetch('https://registry.npmjs.org/npm/-/npm-11.19.1.tgz'); if (!r.ok) throw Error('npm download failed'); const b = Buffer.from(await r.arrayBuffer()); const { createHash } = await import('node:crypto'); if (createHash('sha512').update(b).digest('base64') !== 'ztsxKxt/kkIaAs+2i0GU6I+DRmUdrNasxTZKJe9TCdSjKxlhah/4r/hl5ygMD6XAg1qZ9c2TNomR4qgOydp10g==') throw Error('npm integrity mismatch'); const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/openfarm-npm-11.19.1.tgz', b, { flag: 'wx', mode: 0o600 });"
RUN npm install --global --ignore-scripts /tmp/openfarm-npm-11.19.1.tgz
RUN test "$(npm --version)" = 11.19.1
RUN rm /tmp/openfarm-npm-11.19.1.tgz
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/farm/package.json apps/farm/package.json
COPY packages/connector/package.json packages/connector/package.json
COPY packages/farm-protocol/package.json packages/farm-protocol/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/sim-tools/package.json packages/sim-tools/package.json
COPY packages/sim-cams/package.json packages/sim-cams/package.json
COPY packages/webrtc-experiment/package.json packages/webrtc-experiment/package.json
RUN npm ci --ignore-scripts && npm rebuild node-datachannel
COPY . .
RUN npm run build -w @open3dfarmmanager/connector

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/packages/connector/dist ./dist
COPY --from=build /app/node_modules/node-datachannel ./node_modules/node-datachannel
COPY --from=build /app/node_modules/@node-datachannel ./node_modules/@node-datachannel
COPY --from=build /app/node_modules/detect-libc ./node_modules/detect-libc
COPY --from=build /app/node_modules/node-gyp-build ./node_modules/node-gyp-build
COPY packages/connector/notices/node-datachannel ./notices/node-datachannel
RUN mkdir -p /data /config && chown 1000:1000 /data /config && chmod 700 /data /config
USER 1000:1000
VOLUME ["/data", "/config"]
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["--help"]
