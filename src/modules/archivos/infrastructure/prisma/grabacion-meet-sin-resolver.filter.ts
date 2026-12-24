import type { Prisma } from "@prisma/client";

const DIA_MS = 24 * 60 * 60 * 1000;

function sinResolver(finAntesDe: Date, ahora: Date) {
  return {
    proveedor: { tipo: "GOOGLE_MEET" },
    estadoIntegracion: "SINCRONIZADA",
    archivosSincronizadosAt: null,
    instancia: {
      requiereGrabacion: true,
      finProgramadoAt: { gte: new Date(ahora.getTime() - 30 * DIA_MS), lt: finAntesDe },
      estado: { notIn: ["CANCELADA", "NO_REALIZADA"] }
    }
  } satisfies Prisma.EventoProveedorWhereInput;
}

/** La sincronización falló y alguien debe actuar. */
export function filtroGrabacionMeetConError(ahora: Date): Prisma.EventoProveedorWhereInput {
  return { ...sinResolver(ahora, ahora), errorArchivos: { not: null } };
}

/**
 * Pasaron 48 horas y Meet no tiene registro de la reunión: volver a sincronizar no lo resuelve.
 * Antes de ese plazo, o con registro en Meet, la grabación sigue en proceso.
 */
export function filtroReunionSinRegistroEnMeet(ahora: Date): Prisma.EventoProveedorWhereInput {
  return {
    ...sinResolver(new Date(ahora.getTime() - 2 * DIA_MS), ahora),
    errorArchivos: null,
    conferenceRecordName: null
  };
}
