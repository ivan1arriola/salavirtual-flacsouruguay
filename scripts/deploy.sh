#!/usr/bin/env bash
# Lanza el workflow "Deploy · EC2" y espera el resultado. Requiere `gh auth login`.
#   npm run deploy                      despliega la punta de main (necesita su CI en verde)
#   npm run deploy:status               release activo, salud y servicios
#   npm run deploy:rollback -- <sha>    vuelve a un release que siga en el servidor
set -euo pipefail

ACCION="${1:-deploy}"
SHA="${2:-}"
case "$ACCION" in deploy | status | rollback) ;; *) echo "Acción inválida: $ACCION" >&2; exit 2 ;; esac
if [[ "$ACCION" == rollback && ! "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Indique el SHA completo. Vea el anterior con: npm run deploy:status" >&2
  exit 2
fi

if [[ "$ACCION" == deploy ]]; then
  git fetch --quiet origin main
  if [[ -n "$(git log --oneline origin/main..HEAD)" ]]; then
    echo "Hay commits sin publicar. 'git push origin main' ya despliega solo cuando el CI termina bien." >&2
    exit 1
  fi
fi

ID="$(date +%s)-$$"
gh workflow run deploy-ec2.yml --ref main -f accion="$ACCION" -f sha="$SHA" -f id="$ID"
echo "Esperando la ejecución..."
for _ in $(seq 1 20); do
  sleep 3
  EJECUCION="$(gh run list --workflow deploy-ec2.yml --event workflow_dispatch --limit 10 \
    --json databaseId,displayTitle --jq ".[] | select(.displayTitle | endswith(\"$ID\")) | .databaseId")"
  [[ -z "$EJECUCION" ]] || break
done
[[ -n "$EJECUCION" ]] || { echo "No se encontró la ejecución; revise la pestaña Actions." >&2; exit 1; }
CODIGO=0
gh run watch "$EJECUCION" --exit-status --interval 5 >/dev/null || CODIGO=$?
gh run view "$EJECUCION" --log | cut -f3- | sed -E 's/^[^ ]+ //' | sed -n '/^=== SALIDA/,/^=== FIN/p'
gh run view "$EJECUCION" --json conclusion,url --jq '"\(.conclusion)  \(.url)"'
exit "$CODIGO"
