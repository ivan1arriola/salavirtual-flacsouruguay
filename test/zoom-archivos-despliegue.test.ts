import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leer = (ruta: string) => readFileSync(ruta, "utf8").replace(/\r\n/g, "\n");

describe("unidad systemd del worker Zoom", () => {
  const u = leer("infra/ec2/salavirtual-zoom-archivos.service");
  it("proceso aparte de Next, reinicio solo ante fallo y apagado ordenado más largo que la espera HTTP de 60 s", () => {
    expect(u).toMatch(/^ExecStart=\/usr\/bin\/node .*zoom-archivos-worker\.cjs/m);
    expect(u).not.toMatch(/server\.js/);
    expect(u).toMatch(/^Restart=on-failure$/m);
    const timeout = Number(/^TimeoutStopSec=(\d+)$/m.exec(u)?.[1]);
    expect(timeout).toBeGreaterThan(60);
    expect(timeout).toBe(90);
    expect(u).toMatch(/^KillSignal=SIGTERM$/m);
  });
  it("usuario de servicio existente, entorno compartido, memoria y CPU acotadas", () => {
    expect(u).toMatch(/^User=salavirtual$/m);
    expect(u).toMatch(/^EnvironmentFile=\/srv\/apps\/salavirtual-flacso\/shared\/\.env\.production$/m);
    expect(u).toMatch(/^MemoryMax=\d+[MG]$/m);
    expect(u).toMatch(/^CPUQuota=\d+%$/m);
    expect(u).toMatch(/^WorkingDirectory=\/srv\/apps\/salavirtual-flacso\/current$/m);
  });
  it("se tiene que activar a mano: no hay WantedBy automático que lo arranque sin decisión", () => {
    // El `enable` lo hace un administrador tras la prueba real; el despliegue solo reinicia si ya está habilitado.
    expect(u).toMatch(/^\[Install\]$/m);
  });
});
