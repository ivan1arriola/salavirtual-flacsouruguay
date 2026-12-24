import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leer = (ruta: string) => readFileSync(ruta, "utf8").replace(/\r\n/g, "\n");
const script = leer("infra/ec2/flacso-deploy-salavirtual.sh");
const documento = JSON.parse(leer("infra/aws/FlacsoSalaVirtualDeploy.json"));
const rol = leer("infra/aws/app-salavirtual.yaml");
const deploy = leer(".github/workflows/deploy-ec2.yml");
const build = leer(".github/workflows/check-build.yml");

describe("documento SSM", () => {
  const patron = (nombre: string) => new RegExp(`^${nombre}='(.*)'$`, "m").exec(script)?.[1];

  it("valida los parámetros igual que el script del servidor", () => {
    expect(documento.parameters.Sha.allowedPattern).toBe(patron("RE_SHA"));
    expect(documento.parameters.Sha256.allowedPattern).toBe(patron("RE_SHA256"));
    expect(documento.parameters.ArtifactUrl.allowedPattern).toBe(patron("RE_URL"));
  });

  it("solo invoca el script fijo y recibe los parámetros como variables de entorno", () => {
    expect(documento.mainSteps).toHaveLength(1);
    const [comando, ...resto] = documento.mainSteps[0].inputs.runCommand;
    expect(resto).toEqual([]);
    expect(comando).toMatch(/^exec \/usr\/local\/sbin\/flacso-deploy-salavirtual /);
    expect(JSON.stringify(documento)).not.toContain("{{");
    for (const parametro of Object.values<{ interpolationType: string }>(documento.parameters)) {
      expect(parametro.interpolationType).toBe("ENV_VAR");
    }
  });

  it("los valores por defecto cumplen su propio patrón", () => {
    for (const { allowedPattern, default: valor } of Object.values<Record<string, string>>(
      documento.parameters
    )) {
      if (allowedPattern) {
        expect(valor).toMatch(new RegExp(allowedPattern));
      }
    }
  });
});

describe("rol de GitHub", () => {
  it("solo confía en el entorno production de este repositorio", () => {
    expect(rol.match(/actions\.githubusercontent\.com:sub/g)).toHaveLength(1);
    expect(rol).toContain("salavirtual-flacsouruguay@1317784661:environment:production");
  });

  it("permite su documento, su instancia y su prefijo; el único permiso global es leer resultados", () => {
    expect(rol).not.toContain("AWS-RunShellScript");
    const permisos = rol.split("- Sid: ").slice(1);
    const globales = permisos.filter((p) => /Effect: Allow/.test(p) && /Resource: "\*"/.test(p));
    expect(globales.map((p) => p.split("\n")[0])).toEqual(["ReadCommandResult"]);
    expect(rol).toContain("arn:aws:s3:::${BucketName}/salavirtual/*");
  });
});

describe("workflows", () => {
  it("el despliegue no ejecuta comandos arbitrarios ni usa el checkout del servidor", () => {
    expect(deploy).not.toMatch(/AWS-RunShellScript|salavirtual-flacso\/source|sudo|git -C/);
    expect(deploy).toContain("--document-name FlacsoSalaVirtualDeploy");
  });

  it("usa acciones fijadas por commit y no interpola datos externos en la shell", () => {
    for (const [, accion] of deploy.matchAll(/uses: (\S+)/g)) {
      expect(accion).toMatch(/@[0-9a-f]{40}$/);
    }
    for (const [, bloque] of deploy.matchAll(/run: \|\n((?: {10}.*\n|\n)+)/g)) {
      expect(bloque).not.toContain("${{");
    }
  });

  it("despliega el mismo artefacto que probó y guardó el CI", () => {
    expect(build).toContain("name: release-${{ github.sha }}");
    expect(deploy).toContain("name: release-${{ steps.objetivo.outputs.sha }}");
    expect(build.indexOf("probar-artefacto.sh")).toBeLessThan(build.indexOf("upload-artifact"));
    expect(build).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  });
});

describe("unidades systemd", () => {
  it("ninguna depende del checkout de Git y todas apuntan al mismo script que instala instalar.sh", () => {
    for (const unidad of readdirSync("infra/ec2").filter((f) => /\.(service|timer)$/.test(f))) {
      expect(leer(`infra/ec2/${unidad}`), unidad).not.toContain("/source/");
    }
    const ruta = "/usr/local/libexec/flacso/check-google-ops-health.sh";
    expect(leer("infra/ec2/salavirtual-ops-health.service")).toContain(ruta);
    expect(leer("infra/ec2/instalar.sh")).toContain(ruta);
  });
});
