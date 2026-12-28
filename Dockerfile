# 1-10 운영 환경 준비(O3): 클라우드 중립 멀티스테이지 Next.js(standalone) 컨테이너 이미지.
# 실제 비밀값은 이미지에 넣지 않고 런타임 환경변수/Secrets Manager로만 주입한다(PRD 14.4-13).
# - 기본 타깃(runner): 경량 Next.js standalone 웹 서버
# - CLI 타깃(cli): `docker build --target cli`로 db:migrate·events:daily·prod:preflight 실행
FROM node:24-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
COPY scripts/patch-exceljs.mjs ./scripts/patch-exceljs.mjs
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# 빌드 시점에는 외부 DB에 연결하지 않으며 런타임에 DATABASE_URL을 주입한다.
ENV NODE_ENV=production
ENV PGLITE_DATA_DIR=/tmp/hr-build-pglite
RUN npm run build

FROM base AS cli
ENV NODE_ENV=production
RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs nextjs
COPY --from=deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
COPY --from=builder --chown=nextjs:nodejs /app/src ./src
USER nextjs
CMD ["npm", "run", "prod:preflight"]

FROM base AS runner
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/assets ./assets
COPY --from=builder --chown=nextjs:nodejs /app/docs/migration-guide.md ./docs/migration-guide.md
COPY --from=builder --chown=nextjs:nodejs /app/src/db/migrations ./src/db/migrations

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
