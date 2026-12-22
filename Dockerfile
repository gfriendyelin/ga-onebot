FROM node:24-bookworm AS plugin
WORKDIR /build
ENV npm_config_registry=https://registry.npmjs.org npm_config_replace_registry_host=always
COPY upstream.lock /tmp/upstream.lock
RUN revision="$(cat /tmp/upstream.lock)" && echo "$revision" | grep -Ex '[0-9a-f]{40}' \
    && test "${#revision}" = 40 && git init -q \
    && git fetch --depth=1 --no-tags https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol.git "$revision" \
    && git checkout --detach FETCH_HEAD && test "$(git rev-parse HEAD)" = "$revision" \
    && npm ci --ignore-scripts --no-audit --no-fund
COPY scripts/native-check.mjs /tmp/native-check.mjs
COPY scripts/copy-profile-declarations.mjs /tmp/copy-profile-declarations.mjs
COPY scripts/native-types-check.mjs ./scripts/native-types-check.mjs
RUN --network=none node /tmp/native-check.mjs
COPY plugin/src/ ./src/
COPY plugin/test/ ./test/
# The upstream native type test sets a fixed 15s timeout. Run the same compiler diagnostic check directly.
RUN --network=none test -f test/unit/qqProtocol/qsignCleanup.test.ts \
    && test -f test/unit/qqProtocol/qsignDiagnostics.test.ts \
    && test -f test/unit/qqProtocol/qsignRecovery.test.ts \
    && test -f test/unit/qqProtocol/nativeCompatibility.test.ts \
    && npm run check \
    && npm test -- --silent --maxWorkers=2 --exclude test/nativeTypes.test.ts \
    && node scripts/native-types-check.mjs \
    && npm run build \
    && node /tmp/copy-profile-declarations.mjs \
    && node node_modules/typescript/bin/tsc --noEmit --module ESNext --moduleResolution Bundler \
       --target ESNext --skipLibCheck false --types node \
       test/types/b56-consumer.ts test/types/v2-migration-consumer.ts
# 共享版本配置解析模块：同一份源码供插件与 Docker 工具使用，无需额外打包产物。
RUN mkdir -p /profile-tools \
    && cp src/qqProtocol/direct-lib/qsign/profile-document.js src/qqProtocol/direct-lib/qsign/profile-identity.js \
          src/qqProtocol/direct-lib/qsign/profile-adapters.js src/qqProtocol/direct-lib/qsign/profile-node.js \
          src/qqProtocol/direct-lib/qsign/state-validation.js /profile-tools/ \
    && printf '{"type":"module"}\n' > /profile-tools/package.json
RUN mkdir -p /plugin/native/production \
    && cp -R assets lib package.json package-lock.json LICENSE /plugin/ \
    && cp native/platform.cjs /plugin/native/ \
    && cp native/production/loader.cjs native/production/targets.cjs native/production/index.d.ts /plugin/native/production/ \
    && cd /plugin && npm ci --omit=dev --omit=peer --omit=optional --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm AS llbot
WORKDIR /release
COPY llbot.lock /tmp/llbot.lock
COPY scripts/llbot-lock-env.mjs /tmp/llbot-lock-env.mjs
RUN set -eu \
    && set -- $(node /tmp/llbot-lock-env.mjs /tmp/llbot.lock) \
    && tag="$1" && asset="$2" && sha="$3" \
    && repository=LuckyLilliaDev/LuckyLilliaBot \
    && curl -fSL --retry 3 "https://github.com/$repository/releases/download/$tag/$asset" -o /tmp/llbot.zip \
    && echo "$sha  /tmp/llbot.zip" | sha256sum -c - \
    && unzip -q /tmp/llbot.zip && test -f llbot.js

FROM node:24-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/gfriendyelin/ga-onebot" \
      org.opencontainers.image.title="GA OneBot" \
      org.opencontainers.image.version="b5.6"
ENV LLBOT_CONTAINER=1 LLBOT_DATA_DIR=/app/llbot/data LLBOT_WEBUI_HOST=0.0.0.0 LLBOT_WEBUI_PORT=3080 TZ=Asia/Shanghai
WORKDIR /app/llbot
COPY --from=llbot /release/ ./
COPY --from=plugin /plugin/ /opt/ga-onebot/plugin/
COPY --from=plugin /profile-tools/ /opt/ga-onebot/profile/
COPY docker/init.mjs docker/permissions.mjs docker/profile-modules.mjs docker/qsign-check.mjs docker/locked-run.mjs docker/check-lock.mjs docker/entrypoint.sh /opt/ga-onebot/
ARG REVISION=local
RUN test -x /usr/bin/flock && test -x /usr/bin/setpriv \
    && install -d -o node -g node -m 0700 /app/llbot/data \
    && printf '%s\n' "$REVISION" >/opt/ga-onebot/revision
# Only the entrypoint's volume preparation runs as root.
USER root
EXPOSE 3080
VOLUME ["/app/llbot/data"]
ENTRYPOINT ["/bin/sh", "/opt/ga-onebot/entrypoint.sh"]
CMD []
