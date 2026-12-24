#!/usr/bin/env bash
# Empaqueta el build de `npm run build` como artefacto de despliegue (solo Linux: incluye binarios nativos).
#   bash scripts/empaquetar-release.sh   ->  artefacto/<sha>.tar.gz y artefacto/<sha>.tar.gz.sha256
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

[[ "$(uname -s)" == Linux ]] || { echo "El artefacto se construye en Linux." >&2; exit 1; }
[[ -f .next/standalone/server.js ]] || { echo "Falta el build: npm run build" >&2; exit 1; }
[[ "$(git rev-parse --is-shallow-repository)" == false ]] || { echo "Se necesita el historial completo de Git." >&2; exit 1; }

SHA="$(git rev-parse HEAD)"
SALIDA="$PWD/artefacto"
R="$SALIDA/release"
rm -rf "$SALIDA"
mkdir -p "$R/sistema"

cp -a .next/standalone/. "$R/"
cp -a .next/static "$R/.next/static"
cp -a public "$R/public"

npm run build:zoom-worker
cp .zoom-worker/zoom-archivos-worker.cjs "$R/"

# Scripts administrativos: se ejecutan desde el release con `node admin/<nombre>.cjs`.
# Los de datos heredados leen otro repositorio en disco y solo sirven en desarrollo.
mapfile -t admin < <(find scripts -maxdepth 1 -name '*.ts' \
  ! -name 'migrate-legacy-*' ! -name 'restore-legacy-*' ! -name zoom-archivos-worker.ts | sort)
npx esbuild "${admin[@]}" --bundle --platform=node --format=cjs --target=node24 \
  --external:@prisma/client --external:.prisma/client --conditions=react-server \
  --out-extension:.js=.cjs --outdir="$R/admin" --log-level=warning

# Prisma CLI con sus dependencias, resueltas como lo hace Node: primero anidadas, después hacia arriba.
node - "$R/prisma-cli" <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const destino = process.argv[2];
const paquetes = JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages;
const vistos = new Set();
function resolver(desde, nombre) {
  const partes = desde.split("/node_modules/");
  for (let n = partes.length; n > 0; n--) {
    const ruta = `${partes.slice(0, n).join("/node_modules/")}/node_modules/${nombre}`;
    if (paquetes[ruta]) return ruta;
  }
  return paquetes[`node_modules/${nombre}`] ? `node_modules/${nombre}` : null;
}
function agregar(ruta) {
  if (vistos.has(ruta)) return;
  vistos.add(ruta);
  fs.cpSync(ruta, path.join(destino, ruta), { recursive: true });
  const { dependencies = {}, optionalDependencies = {} } = paquetes[ruta];
  for (const nombre of Object.keys({ ...dependencies, ...optionalDependencies })) {
    const hija = resolver(ruta, nombre);
    if (hija && fs.existsSync(hija)) agregar(hija);
    else if (!(nombre in optionalDependencies)) throw new Error(`Falta ${nombre}, requerido por ${ruta}`);
  }
}
agregar("node_modules/prisma");
JS
mkdir -p "$R/prisma"
cp prisma/schema.prisma "$R/prisma/"
cp -a prisma/migrations "$R/prisma/migrations"

cp infra/ec2/*.service infra/ec2/*.timer scripts/verify-postdeploy.sh "$R/sistema/"
printf '{"sha":"%s","commits":%s}\n' "$SHA" "$(git rev-list --count HEAD)" >"$R/release.json"

prohibidos="$(find "$R" \( -name '.env*' -o -name '*.pem' -o -name '*.key' -o -name '.git' \) -print)"
[[ -z "$prohibidos" ]] || { echo "Archivos no permitidos en el artefacto:" >&2; echo "$prohibidos" >&2; exit 1; }
if grep -rlE -- '-----BEGIN ([A-Z]+ )?PRIVATE KEY-----(\\n|[[:space:]])*[A-Za-z0-9+/]{40}' "$R" >&2; then
  echo "Hay una clave privada en el artefacto." >&2
  exit 1
fi

tar --sort=name --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' \
  --mtime="@$(git log -1 --format=%ct)" -C "$R" -cf - . | gzip -n >"$SALIDA/$SHA.tar.gz"
rm -rf "$R"
cd "$SALIDA"
sha256sum "$SHA.tar.gz" | tee "$SHA.tar.gz.sha256"
du -h "$SHA.tar.gz"
