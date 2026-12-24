#!/usr/bin/env bash
# Validaciones principales del CI, para correr antes de publicar en main.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

npm run validate:schema
npx prisma validate
npm run check
npm test
npm audit --omit=dev --audit-level=critical
npm run build
