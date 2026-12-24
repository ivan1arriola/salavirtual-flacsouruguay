import { describe, expect, it } from "vitest";
import {
  filtroGrabacionMeetConError,
  filtroReunionSinRegistroEnMeet
} from "@/src/modules/archivos/infrastructure/prisma/grabacion-meet-sin-resolver.filter";

const ahora = new Date("2026-12-24T15:00:00Z");
const desde = new Date("2026-11-24T15:00:00Z");

describe("grabaciones de Meet sin resolver", () => {
  it("alerta solo por errores, desde que termina la reunión", () => {
    expect(filtroGrabacionMeetConError(ahora)).toMatchObject({
      errorArchivos: { not: null },
      archivosSincronizadosAt: null,
      instancia: { requiereGrabacion: true, finProgramadoAt: { gte: desde, lt: ahora } }
    });
  });

  it("espera 48 horas para dar una reunión por no registrada y excluye las que tienen error", () => {
    expect(filtroReunionSinRegistroEnMeet(ahora)).toMatchObject({
      errorArchivos: null,
      conferenceRecordName: null,
      instancia: { finProgramadoAt: { gte: desde, lt: new Date("2026-12-22T15:00:00Z") } }
    });
  });
});
