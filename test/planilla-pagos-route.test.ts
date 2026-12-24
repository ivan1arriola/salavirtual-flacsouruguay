import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ payments: vi.fn(), role: "ADMINISTRACION" }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "a", email: "a@test", role: mock.role } }) }));
vi.mock("@/src/lib/auth/session-actor.adapter", () => ({
  resolveSessionActor: async () => ({ id: "a", rol: mock.role, activo: true })
}));
vi.mock("@/src/lib/db", () => ({ db: {} }));
vi.mock("@/src/modules/asistencia/planilla-pagos.adapter", () => ({
  obtenerFilasPlanillaPagos: mock.payments
}));
vi.mock("@/src/modules/asistencia/planilla-pagos.xlsx", () => ({
  crearPlanillaPagos: async () => Buffer.from("xlsx")
}));

import { GET } from "../app/api/v1/asistencia/planilla-pagos/route";

const descargar = (query = "") =>
  GET(new Request(`https://example.test/api/v1/asistencia/planilla-pagos${query}`));

describe("descarga de la planilla de pagos", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-24T15:00:00Z"), toFake: ["Date"] });
    mock.payments.mockReset().mockResolvedValue([]);
    mock.role = "ADMINISTRACION";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["", "2026-11", "pagos-asistencia-tecnica-2026-11.xlsx"],
    ["?mes=2026-11", "2026-11", "pagos-asistencia-tecnica-2026-11.xlsx"],
    ["?mes=2026-12", "2026-12", "pagos-asistencia-tecnica-2026-12-anticipada.xlsx"]
  ])("con «%s» entrega %s", async (query, clave, archivo) => {
    const response = await descargar(query);
    expect(response.status).toBe(200);
    expect(mock.payments.mock.calls[0][1]).toMatchObject({ clave });
    expect(response.headers.get("Content-Disposition")).toBe(`attachment; filename="${archivo}"`);
  });

  it.each(["?mes=", "?mes=2026-13", "?mes=diciembre"])("rechaza «%s» sin consultar pagos", async (query) => {
    expect((await descargar(query)).status).toBe(400);
    expect(mock.payments).not.toHaveBeenCalled();
  });

  it("niega la descarga a otros roles", async () => {
    mock.role = "DOCENTE";
    expect((await descargar("?mes=2026-12")).status).toBe(403);
    expect(mock.payments).not.toHaveBeenCalled();
  });
});
