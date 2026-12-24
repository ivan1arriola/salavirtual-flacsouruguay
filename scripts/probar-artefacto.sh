#!/usr/bin/env bash
# Prueba un artefacto como lo usa producción: extraído en solo lectura y sin node_modules del repositorio.
#   DATABASE_URL=<base vacía y descartable> bash scripts/probar-artefacto.sh <artefacto.tar.gz>
set -euo pipefail

ARTEFACTO="$(realpath "$1")"
: "${DATABASE_URL:?Se necesita una base descartable}"
T="$(mktemp -d)"
SERVIDOR=""
limpiar() {
  [[ -z "$SERVIDOR" ]] || kill "$SERVIDOR" 2>/dev/null || true
  chmod -R u+w "$T"
  rm -rf "$T"
}
trap limpiar EXIT

(cd "$(dirname "$ARTEFACTO")" && sha256sum --quiet -c "$(basename "$ARTEFACTO").sha256")
mkdir "$T/release"
tar -xzf "$ARTEFACTO" -C "$T/release"
chmod -R a-w "$T/release"
cd "$T/release"

cat >"$T/env" <<ENV
DATABASE_URL="$DATABASE_URL"
APP_BASE_URL="https://salavirtual-ci.invalid"
TIMEZONE="America/Montevideo"
AUTH_SECRET="ci-only-not-for-production-0123456789-abcdefghijklmnopqrstuvwxyz"
AUTH_TRUST_HOST="true"
CONFIG_ENCRYPTION_KEY="$(node -p 'crypto.randomBytes(32).toString("hex")')"
ENV
con_entorno() { env -i PATH="$PATH" HOME="$T" NODE_ENV=production CHECKPOINT_DISABLE=1 node --env-file="$T/env" "$@"; }
prisma() { con_entorno prisma-cli/node_modules/prisma/build/index.js "$@"; }

echo "== migrate deploy aplica una migración con la CLI empaquetada"
mkdir -p "$T/prueba/migrations/20000101000000_prueba"
cp prisma/schema.prisma "$T/prueba/"
cp prisma/migrations/migration_lock.toml "$T/prueba/migrations/" 2>/dev/null || true
echo 'CREATE TABLE "_prueba_artefacto" (id int);' >"$T/prueba/migrations/20000101000000_prueba/migration.sql"
prisma migrate deploy --schema "$T/prueba/schema.prisma" | grep -q 'successfully applied'

echo "== esquema completo"
# El historial de migraciones parte de una base ya existente, por eso el esquema se crea con db push.
prisma db push --skip-generate --accept-data-loss --schema prisma/schema.prisma >/dev/null

echo "== servidor"
env -i PATH="$PATH" HOME="$T" NODE_ENV=production PORT=3199 HOSTNAME=127.0.0.1 \
  node --env-file="$T/env" server.js >"$T/servidor.log" 2>&1 &
SERVIDOR=$!
salud=""
for _ in $(seq 1 30); do
  salud="$(curl -fsS --max-time 5 http://127.0.0.1:3199/api/health 2>/dev/null || true)"
  [[ "$salud" != *'"database":"ok"'* ]] || break
  sleep 1
done
echo "$salud"
[[ "$salud" == *'"database":"ok"'* ]] || { cat "$T/servidor.log" >&2; exit 1; }
curl -fsSL -o "$T/inicio.html" http://127.0.0.1:3199/
estatico="$(grep -oE '/_next/static/[^"\\]+\.(js|css)' "$T/inicio.html" | head -n 1)"
curl -fsS -o /dev/null "http://127.0.0.1:3199$estatico"

echo "== worker de Zoom"
# Sin credenciales de Zoom termina con 1, pero después de cargar el código y consultar la base.
con_entorno zoom-archivos-worker.cjs --once >"$T/worker.log" 2>&1 || true
grep -qE 'worker iniciado|el worker no puede arrancar' "$T/worker.log" || { cat "$T/worker.log" >&2; exit 1; }

echo "== script administrativo"
con_entorno admin/recalcular-estados-solicitudes.cjs >/dev/null

echo "Artefacto correcto."
