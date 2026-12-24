# Despliegue de Sala Virtual por artefactos

GitHub Actions compila, prueba y empaqueta la aplicación. El servidor solo descarga ese paquete, verifica su checksum, aplica las migraciones y cambia el release activo. No compila, no usa Git y no recibe conexiones SSH de las automatizaciones.

## Uso diario

| Necesidad                 | Comando                                                        |
| ------------------------- | -------------------------------------------------------------- |
| Desplegar                 | `git push origin main`. Si el CI termina bien, despliega solo. |
| Repetir un despliegue     | `npm run deploy`                                               |
| Ver release y servicios   | `npm run deploy:status`                                        |
| Volver a una versión      | `npm run deploy:rollback -- <sha completo>`                    |
| Validar antes de publicar | `npm run ci:local`                                             |

Los comandos `deploy` usan `gh` y muestran la salida del servidor. También se puede lanzar **Deploy · EC2** desde la pestaña Actions. `status` informa cuál era el release anterior, que es el SHA habitual para un rollback.

> El rollback cambia el código. **Las migraciones de base de datos no se revierten.** Antes de volver atrás, compruebe que el código anterior funcione con el esquema actual. Si una migración borró o renombró columnas, corrija hacia adelante.

Cada resultado llega por Telegram desde `@deploy_flacso_bot`. El workflow lee `TELEGRAM_BOT_TOKEN` y `USER_TELEGRAM_ID` de los secretos del entorno `production`.

## Arquitectura

| Aspecto                  | Antes                                             | Ahora                                                             |
| ------------------------ | ------------------------------------------------- | ----------------------------------------------------------------- |
| Compilación              | En producción, con `npm ci`                       | En GitHub Actions; se despliega el mismo archivo que probó el CI  |
| Código en el servidor    | Checkout de Git en `source/`                      | Paquete `<sha>.tar.gz` desde S3                                   |
| Permiso de GitHub en AWS | `AWS-RunShellScript`: cualquier comando como root | Documento `FlacsoSalaVirtualDeploy`: desplegar, volver, consultar |
| Trabajo no privilegiado  | `ubuntu`, que tiene sudo total                    | `deploy-salavirtual`, sin shell, SSH, sudo ni acceso al `.env`    |
| Unidades systemd         | Se instalaban desde el repositorio en cada deploy | Las instala un administrador                                      |
| Dueño de los releases    | La propia aplicación                              | `deploy-salavirtual`; la aplicación solo los lee                  |

1. **CI · Sala Virtual** corre todas las validaciones. `check-build.yml` compila, ejecuta `scripts/empaquetar-release.sh` y prueba el paquete con `scripts/probar-artefacto.sh`: extraído en solo lectura, con PostgreSQL real.
2. **Deploy · EC2** toma el paquete de esa ejecución de CI. Si el commit ya no es la punta de `main`, no lo despliega.
3. Obtiene credenciales temporales por OIDC, sube el paquete a S3, firma una URL de 15 minutos e invoca el documento SSM.
4. `/usr/local/sbin/flacso-deploy-salavirtual` hace el resto en el servidor y vuelve al release anterior si el healthcheck falla.

El paquete contiene Next.js standalone, archivos estáticos y públicos, el worker de Zoom, la CLI de Prisma con el esquema y las migraciones, los scripts administrativos y una copia de las unidades systemd para comparar. No contiene `.env` ni claves: el empaquetado y el servidor lo comprueban por separado.

### Concurrencia

- GitHub ejecuta un despliegue por vez. En el servidor, el bloqueo `/var/lib/flacso-deploy/salavirtual/deploy.lock` excluye cualquier otra vía; quien llega segundo espera hasta 5 minutos.
- El bloqueo se toma antes de tocar archivos, servicios o la base.
- Repetir el commit activo termina bien sin cambios. Un commit más viejo que el activo se rechaza.
- Si algo falla antes de activar el release, la web sigue con la versión anterior y el worker de Zoom vuelve a arrancar.

El 24 de diciembre de 2026 dos vías desplegaron el mismo commit a la vez. La segunda falló por el bloqueo, pero antes había hecho `git reset` sobre el checkout que la primera estaba compilando. Ese paso ya no existe.

## Permisos

**Rol `FlacsoSalaVirtualGitHubDeploy`** ([plantilla](../infra/aws/app-salavirtual.yaml)): solo lo asume un job del entorno `production` de este repositorio, y ese entorno acepta únicamente `main`. Puede leer y escribir en `salavirtual/*` del bucket, invocar su documento en esta instancia y leer el resultado.

**Bucket `flacso-deploy-artifacts-577638382865`**: privado, cifrado, con TLS obligatorio y borrado a los 90 días. Es común a las aplicaciones de FLACSO, cada una con su prefijo. Su plantilla es `common.yaml`, en la documentación de infraestructura.

**Perfil de EC2**: no necesita cambios, porque la descarga usa la URL firmada.

| Ruta                                               | Dueño                | Acceso                                     |
| -------------------------------------------------- | -------------------- | ------------------------------------------ |
| `/srv/apps/salavirtual-flacso`, `shared/`          | `root`               | La aplicación solo lee                     |
| `shared/.env.production`                           | `root:salavirtual`   | 0640                                       |
| `releases/`                                        | `deploy-salavirtual` | La aplicación solo lee                     |
| `/usr/local/sbin/flacso-deploy-salavirtual`        | `root`               | Ningún despliegue lo modifica              |
| `/usr/local/libexec/flacso/`                       | `root`               | Script de `salavirtual-ops-health.service` |
| `/var/lib/flacso-deploy/salavirtual/staging`       | `deploy-salavirtual` | Descargas temporales                       |
| `/var/lib/flacso-deploy/salavirtual/migracion.log` | `root`               | 0600                                       |

Los administradores que pueden usar `AWS-RunShellScript` o `sudo` conservan acceso total. Este cambio limita las automatizaciones.

## Instalación y actualización administrativa

Hace falta la primera vez y cada vez que cambien `flacso-deploy-salavirtual.sh`, `check-google-ops-health.sh` o una unidad systemd. El despliegue avisa cuando una unidad instalada difiere de la del release.

1. Copiar `infra/ec2/` al servidor desde un commit revisado, en una carpeta que solo pueda escribir el administrador.
2. Ver qué cambiaría: `sudo bash instalar.sh`
3. Aplicar: `sudo bash instalar.sh --aplicar`

El instalador guarda el estado previo en `/var/lib/flacso-deploy/salavirtual/backups/previo`. Actualiza solo unidades ya instaladas, no reinicia la aplicación y no toca los `*.service.d`. Una unidad nueva se copia y habilita a mano.

En AWS, una sola vez: `common.yaml`, `app-salavirtual.yaml` y el documento SSM. Los cambios del documento se publican como versión nueva y se marcan como predeterminada:

```bash
aws cloudformation deploy --region us-east-1 --stack-name flacso-deploy-salavirtual \
  --template-file infra/aws/app-salavirtual.yaml --capabilities CAPABILITY_NAMED_IAM
aws ssm create-document --region us-east-1 --name FlacsoSalaVirtualDeploy \
  --document-type Command --content file://infra/aws/FlacsoSalaVirtualDeploy.json
```

### Deshacer la instalación

`sudo bash instalar.sh --revertir` restaura dueños, permisos y unidades. Para volver al workflow anterior hay que revertir su commit y reponer la política `SalaVirtualDeploySSM` en el rol `GitHubActionsSalaVirtualDeploy`.

## Diagnóstico

| Mensaje                                    | Qué hacer                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `no tiene un CI exitoso en main`           | Esperar o corregir el CI de ese commit.                                                         |
| `Artifact not found`                       | El paquete dura 14 días. Relanzar el CI de `main` desde Actions.                                |
| `otro despliegue ... sigue en curso`       | Ver quién tiene el bloqueo: `sudo fuser -v /var/lib/flacso-deploy/salavirtual/deploy.lock`      |
| `falló la migración`                       | `sudo cat /var/lib/flacso-deploy/salavirtual/migracion.log`. La versión anterior sigue activa.  |
| `El healthcheck falló`                     | `sudo journalctl -u salavirtual.service -n 100 --no-pager`. Ya se restauró la versión anterior. |
| `CRÍTICO: el release anterior tampoco ...` | Revisar la base y `.env.production`; no alcanza con otro rollback.                              |
| `difiere de la versión del release`        | Un administrador debe correr `instalar.sh`.                                                     |

La salida de cada operación queda 90 días en CloudWatch, grupo `/flacso/deploy/salavirtual`. El repositorio es público: por eso los registros de Actions nunca incluyen logs de la aplicación ni errores de Prisma.

## Emergencia sin GitHub Actions

Requiere una máquina Linux (o WSL) con Node 24 y acceso administrativo al servidor. Use un clon nuevo, sin `.env`.

```bash
npm ci
APP_BASE_URL=https://salavirtual.flacso.edu.uy TIMEZONE=America/Montevideo \
  DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build AUTH_TRUST_HOST=true \
  AUTH_SECRET=solo-para-compilar-0123456789-abcdefghijklmnopqrstuvwxyz \
  CONFIG_ENCRYPTION_KEY=$(printf '0123456789abcdef%.0s' 1 2 3 4) npm run build
bash scripts/empaquetar-release.sh
scp artefacto/<sha>.tar.gz servidor-flacso:/tmp/
ssh servidor-flacso sudo /usr/local/sbin/flacso-deploy-salavirtual deploy <sha> <sha256> /tmp/<sha>.tar.gz
```

Para volver atrás o consultar, el mismo programa acepta `rollback <sha>` y `status`. Esta vía no avisa por Telegram.

## Scripts administrativos

Viajan compilados en `admin/` dentro de cada release y se ejecutan como `salavirtual`. Conservan sus opciones, incluida `--apply`:

```bash
cd /srv/apps/salavirtual-flacso/current
sudo -u salavirtual node --env-file=../../shared/.env.production admin/recalcular-estados-solicitudes.cjs
```

Los que guardan un registro en disco usan `logs/` del directorio actual si no pueden escribir en `shared/logs`; ejecútelos desde una carpeta con permiso de escritura e indique la ruta completa del script. `migrate-legacy-*` y `restore-legacy-*` necesitan otro repositorio y solo se usan en desarrollo.

## Pendientes de infraestructura

- Después de una semana estable: archivar `source/`, `tools/` y `worktrees/`, y eliminar el rol `GitHubActionsSalaVirtualDeploy`.
- Definir cuántos releases conservar. Había 269 al hacer este cambio y nada los limpia.
- `salavirtual-calendar-sync.timer` está en el repositorio, pero no en el servidor. Decidir si hace falta.
- Evaluar un `pg_dump` previo a cada migración.
- El perfil de EC2 tiene `CloudWatchFullAccess` y `AmazonEC2ReadOnlyAccess`. Lo comparten otras aplicaciones, por eso no se modificó.
