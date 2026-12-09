import { Prisma, type PrismaClient } from "@prisma/client";
import { idsCancelacionesPendientes } from "./encuentros.domain";
import { reservasZoomExternas } from "@/src/modules/operaciones/zoom-agenda-observada.service";
import { CUENTA_ZOOM_ASIGNABLE } from "./cuenta-asignable.domain";
import type { SessionActor } from "@/src/lib/auth/session-actor.adapter";
import {
  ConflictApiError,
  ForbiddenApiError,
  IntegrationApiError,
  NotFoundApiError,
  ValidationApiError
} from "@/src/lib/http/api-error";
import {
  normalizeCohostEmails,
  type ConferenceProvider as MeetProvider,
  type GoogleCalendarCredentials
} from "@/src/modules/conferencias/api";
import {
  actualizarEncuentroSchema,
  agregarEncuentroSchema,
  elegirCuentaHostParaPeriodos,
  modalidadEfectivaEncuentro,
  periodoAsistenciaTecnica,
  puedeCorregirModalidadHistorica,
  puedeGestionarEncuentros
} from "./encuentros.domain";
import { bloquearReservaSalas, bloquearSolicitudSala } from "./reserva-salas.adapter";
import { pertenecenAlMismoDia } from "./periodos.domain";
import { auditarEncuentro as auditar, recalcularSolicitud } from "./encuentros-persistence.adapter";
import { seleccionarEventoProveedorActivo } from "./evento-proveedor-activo.domain";
import { puedeGestionarPrograma } from "./permisos-programa.service";
import { reservarAsistenteDisponible } from "../asistencia/reserva-asistencia.service";

export type GestionEncuentrosDependencies = Readonly<{
  db: PrismaClient;
  descifrar?: (value: string) => string;
  crearProvider?: (credentials: GoogleCalendarCredentials) => MeetProvider;
  configurarEspacio?: (
    credentials: GoogleCalendarCredentials,
    codigoReunion: string,
    settings: Readonly<{ requiereAsistenciaTecnica?: boolean }>
  ) => Promise<void>;
}>;

const ESTADOS_OCUPAN_CAPACIDAD = ["PROGRAMADA", "EN_CURSO"] as const;

function validarHorarioReunionCompartida(
  reunionCompartidaId: string | null | undefined,
  reservas: readonly Readonly<{ reunionProveedorId: string | null }>[]
): void {
  if (
    reunionCompartidaId &&
    reservas.some(({ reunionProveedorId }) => reunionProveedorId === reunionCompartidaId)
  ) {
    throw new ConflictApiError("La serie no puede tener encuentros superpuestos.");
  }
}

export async function agregarEncuentro(
  dependencies: GestionEncuentrosDependencies,
  actor: SessionActor,
  solicitudId: string,
  rawInput: unknown
) {
  const input = agregarEncuentroSchema.parse(rawInput);

  return dependencies.db.$transaction(async (tx) => {
    await bloquearSolicitudSala(tx, solicitudId);
    const serie = await tx.solicitudSala.findUnique({
      where: { id: solicitudId },
      include: {
        docentePrograma: { include: { docente: true } },
        instancias: {
          include: {
            eventosProveedor: { include: { proveedor: true } },
            cohosts: { select: { cuentaGoogleId: true } },
            cohostEmails: { select: { email: true } }
          },
          orderBy: { ordinal: "asc" }
        }
      }
    });
    if (!serie) {
      throw new NotFoundApiError("La reunión no existe.");
    }
    await validarGestion(tx, actor, serie.docentePrograma);
    // Nunca se crean nuevas reuniones Meet: todo encuentro agregado usa Zoom,
    // incluso en series legadas de Meet.
    const provider = await tx.proveedorReunion.findUnique({ where: { tipo: "ZOOM" } });
    if (!provider) {
      throw new IntegrationApiError("Zoom no está configurado como proveedor.", 503);
    }
    if (input.inicio <= new Date()) {
      throw new ValidationApiError("El encuentro debe comenzar en el futuro.");
    }
    if (!pertenecenAlMismoDia(input.inicio, input.fin, serie.timezone)) {
      throw new ValidationApiError("El encuentro debe finalizar el mismo día de la serie.");
    }
    validarHorarioAsistenciaTecnica({
      inicioEncuentro: input.inicio,
      finEncuentro: input.fin,
      inicioAsistencia: input.inicioAsistenciaTecnica ?? null,
      finAsistencia: input.finAsistenciaTecnica ?? null,
      modalidad: serie.modalidad,
      requiereAsistenciaTecnica: input.requiereAsistenciaTecnica,
      timezone: serie.timezone
    });
    if (
      serie.instancias.some(
        (item) =>
          ESTADOS_OCUPAN_CAPACIDAD.some((estado) => estado === item.estado) &&
          input.inicio < item.finProgramadoAt &&
          input.fin > item.inicioProgramadoAt
      )
    ) {
      throw new ConflictApiError("El nuevo encuentro se superpone con otro de la misma serie.");
    }

    await bloquearReservaSalas(tx, provider.id);
    const [hosts, conflicts] = await Promise.all([
      tx.cuentaProveedor.findMany({
        where: { proveedorId: provider.id, ...CUENTA_ZOOM_ASIGNABLE },
        orderBy: { prioridad: "asc" },
        select: { id: true, prioridad: true, limiteConcurrente: true }
      }),
      tx.eventoProveedor.findMany({
        where: {
          proveedorId: provider.id,
          cuentaProveedorId: { not: null },
          instancia: {
            estado: { in: [...ESTADOS_OCUPAN_CAPACIDAD] },
            inicioProgramadoAt: { lt: input.fin },
            finProgramadoAt: { gt: input.inicio }
          }
        },
        select: {
          cuentaProveedorId: true,
          reunionProveedorId: true,
          instancia: { select: { inicioProgramadoAt: true, finProgramadoAt: true } }
        }
      })
    ]);
    // Preferencia: host Zoom ya usado por la serie (los hosts Meet no aplican).
    const seriePreferredHost =
      serie.instancias.flatMap(({ eventosProveedor }) =>
        eventosProveedor.flatMap(({ cuentaProveedorId, proveedor }) =>
          cuentaProveedorId && proveedor.tipo === "ZOOM" ? [cuentaProveedorId] : []
        )
      )[0] ?? null;
    // Una serie con reunión compartida usa siempre la misma sala: no se elige otra.
    const eventoCompartido = serie.instancias
      .flatMap(({ eventosProveedor }) => eventosProveedor)
      .find(
        (evento) => evento.proveedor.tipo === "ZOOM" && evento.reunionProveedorId && evento.cuentaProveedorId
      );
    const hostsElegibles = eventoCompartido
      ? hosts.filter(({ id }) => id === eventoCompartido.cuentaProveedorId)
      : hosts;
    // Si la sala compartida ya no recibe reuniones nuevas no es que esté ocupada: se dice por qué.
    if (eventoCompartido?.cuentaProveedorId && hostsElegibles.length === 0) {
      const sala = await tx.cuentaProveedor.findUnique({
        where: { id: eventoCompartido.cuentaProveedorId },
        select: { fueraDelGrupoAt: true }
      });
      throw new ConflictApiError(
        sala?.fueraDelGrupoAt
          ? "La sala de esta serie salió del grupo de Zoom. Usá «Unificar enlace» o creá una serie nueva."
          : "La sala de esta serie no está disponible para reuniones nuevas (está desactivada o sin licencia). Usá «Unificar enlace» o creá una serie nueva."
      );
    }
    // Reuniones creadas directamente en Zoom: también ocupan la sala.
    const externasZoom = await reservasZoomExternas(tx, {
      cuentaIds: hostsElegibles.map(({ id }) => id),
      desde: input.inicio,
      hasta: input.fin
    });
    validarHorarioReunionCompartida(eventoCompartido?.reunionProveedorId, conflicts);
    const hostId = elegirCuentaHostParaPeriodos(
      eventoCompartido?.cuentaProveedorId ?? seriePreferredHost,
      hostsElegibles,
      [
        ...conflicts.flatMap(({ cuentaProveedorId, instancia }) =>
          cuentaProveedorId
            ? [
                {
                  cuentaProveedorId,
                  inicio: instancia.inicioProgramadoAt,
                  fin: instancia.finProgramadoAt
                }
              ]
            : []
        ),
        ...externasZoom
      ],
      [input]
    );
    if (!hostId) {
      throw new ConflictApiError(
        eventoCompartido
          ? "La sala de la serie está ocupada en ese horario."
          : "No hay un host Zoom libre para ese horario."
      );
    }

    const ordinal = serie.instancias.reduce((max, item) => Math.max(max, item.ordinal), 0) + 1;
    const meeting = await tx.instanciaSala.create({
      data: {
        solicitudSalaId: serie.id,
        ordinal,
        descripcion: input.descripcion || serie.descripcion,
        proveedorActivoTipo: "ZOOM",
        inicioProgramadoAt: input.inicio,
        finProgramadoAt: input.fin,
        inicioAsistenciaTecnicaAt: input.inicioAsistenciaTecnica ?? null,
        finAsistenciaTecnicaAt: input.finAsistenciaTecnica ?? null,
        timezone: serie.timezone,
        requiereAsistenciaTecnica: input.requiereAsistenciaTecnica,
        requiereGrabacion: input.requiereGrabacion
      }
    });
    // Política explícita: una instancia agregada no hereda asignaciones de
    // asistencia de otras fechas. Queda abierta para una asignación propia,
    // que validará agenda y tarifa mediante reservarAsistenteDisponible.
    const event = await tx.eventoProveedor.create({
      data: {
        instanciaSalaId: meeting.id,
        proveedorId: provider.id,
        cuentaProveedorId: hostId,
        ...(eventoCompartido ? { reunionProveedorId: eventoCompartido.reunionProveedorId } : {}),
        operacionPendiente: "PROVISIONAR"
      }
    });

    if (!input.requiereAsistenciaTecnica) {
      const cohostIds = cohostsComunes(
        serie.instancias.map(({ cohosts }) => cohosts.map(({ cuentaGoogleId }) => cuentaGoogleId))
      );
      if (cohostIds.length) {
        await tx.cohostReunion.createMany({
          data: cohostIds.map((cuentaGoogleId) => ({ instanciaSalaId: meeting.id, cuentaGoogleId }))
        });
      }
      const cohostEmails = normalizeCohostEmails(
        cohostsComunes(serie.instancias.map(({ cohostEmails }) => cohostEmails.map(({ email }) => email)))
      );
      if (cohostEmails.length) {
        await tx.cohostEmailReunion.createMany({
          data: cohostEmails.map((email) => ({ instanciaSalaId: meeting.id, email }))
        });
      }
    }

    await recalcularSolicitud(tx, serie.id);
    await auditar(tx, actor.id, "ENCUENTRO_AGREGADO", meeting.id, null, {
      inicio: input.inicio.toISOString(),
      fin: input.fin.toISOString(),
      requiereAsistenciaTecnica: input.requiereAsistenciaTecnica,
      requiereGrabacion: input.requiereGrabacion,
      descripcion: meeting.descripcion
    });
    return { instanciaId: meeting.id, eventoProveedorId: event.id };
  });
}

export async function actualizarEncuentro(
  dependencies: GestionEncuentrosDependencies,
  actor: SessionActor,
  solicitudId: string,
  instanciaId: string,
  rawInput: unknown
): Promise<Readonly<{ eventoProveedorIds: readonly string[] }>> {
  const input = actualizarEncuentroSchema.parse(rawInput);

  return dependencies.db.$transaction(async (tx) => {
    await bloquearSolicitudSala(tx, solicitudId);
    const actual = await cargarEncuentroBloqueado(tx, solicitudId, instanciaId);
    if (!actual) {
      throw new NotFoundApiError("El encuentro no existe.");
    }
    await validarGestion(tx, actor, actual.solicitud.docentePrograma);
    const puedeCorregirModalidad =
      input.accion === "CAMBIAR_MODALIDAD" && puedeCorregirModalidadHistorica(actor.rol, actual.estado);
    if (actual.estado !== "PROGRAMADA" && !puedeCorregirModalidad) {
      throw new ConflictApiError("El encuentro no se puede modificar.");
    }

    // Con Meet histórico y Zoom activo, toda operación aplica al evento activo.
    const event = seleccionarEventoProveedorActivo(actual);

    if (input.accion === "EDITAR_FECHA" || input.accion === "EDITAR_ENCUENTRO") {
      if (actual.inicioProgramadoAt <= new Date()) {
        throw new ConflictApiError("No se puede reprogramar un encuentro que ya comenzó.");
      }
      if (input.inicio <= new Date()) {
        throw new ValidationApiError("El encuentro debe comenzar en el futuro.");
      }
      if (!pertenecenAlMismoDia(input.inicio, input.fin, actual.timezone)) {
        throw new ValidationApiError("El encuentro debe finalizar el mismo día de la serie.");
      }
      const overlaps = await tx.instanciaSala.count({
        where: {
          solicitudSalaId: solicitudId,
          id: { not: instanciaId },
          estado: { in: [...ESTADOS_OCUPAN_CAPACIDAD] },
          inicioProgramadoAt: { lt: input.fin },
          finProgramadoAt: { gt: input.inicio }
        }
      });
      if (overlaps > 0) {
        throw new ConflictApiError("La serie no puede tener encuentros superpuestos.");
      }

      if (event?.cuentaProveedorId) {
        await bloquearReservaSalas(tx, event.proveedorId);
        const [host, conflicts] = await Promise.all([
          tx.cuentaProveedor.findUnique({
            where: { id: event.cuentaProveedorId },
            select: { id: true, prioridad: true, limiteConcurrente: true }
          }),
          tx.eventoProveedor.findMany({
            where: {
              id: { not: event.id },
              cuentaProveedorId: event.cuentaProveedorId,
              instancia: {
                estado: { in: [...ESTADOS_OCUPAN_CAPACIDAD] },
                inicioProgramadoAt: { lt: input.fin },
                finProgramadoAt: { gt: input.inicio }
              }
            },
            select: {
              cuentaProveedorId: true,
              reunionProveedorId: true,
              instancia: { select: { inicioProgramadoAt: true, finProgramadoAt: true } }
            }
          })
        ]);
        validarHorarioReunionCompartida(event.reunionProveedorId, conflicts);
        const externasZoom =
          event.proveedor.tipo === "ZOOM"
            ? await reservasZoomExternas(tx, {
                cuentaIds: [event.cuentaProveedorId],
                desde: input.inicio,
                hasta: input.fin
              })
            : [];
        const available =
          host &&
          elegirCuentaHostParaPeriodos(
            host.id,
            [host],
            [
              ...conflicts.flatMap(({ cuentaProveedorId, instancia }) =>
                cuentaProveedorId
                  ? [
                      {
                        cuentaProveedorId,
                        inicio: instancia.inicioProgramadoAt,
                        fin: instancia.finProgramadoAt
                      }
                    ]
                  : []
              ),
              ...externasZoom
            ],
            [input]
          );
        if (!available) {
          throw new ConflictApiError(
            "La sala ya alcanzó su límite en ese horario (incluye reuniones creadas directamente en Zoom)."
          );
        }
      }

      const deltaInicioMs = input.inicio.getTime() - actual.inicioProgramadoAt.getTime();
      const inicioAsistenciaDesplazado = actual.inicioAsistenciaTecnicaAt
        ? new Date(actual.inicioAsistenciaTecnicaAt.getTime() + deltaInicioMs)
        : null;
      const finAsistenciaDesplazado = actual.finAsistenciaTecnicaAt
        ? new Date(actual.finAsistenciaTecnicaAt.getTime() + deltaInicioMs)
        : null;
      validarHorarioAsistenciaTecnica({
        inicioEncuentro: input.inicio,
        finEncuentro: input.fin,
        inicioAsistencia: inicioAsistenciaDesplazado,
        finAsistencia: finAsistenciaDesplazado,
        modalidad: modalidadEfectivaEncuentro(actual.solicitud.modalidad, actual.modalidadOverride),
        requiereAsistenciaTecnica: actual.requiereAsistenciaTecnica,
        timezone: actual.timezone
      });

      const asignacionActiva = await tx.asignacionAsistenciaTecnica.findFirst({
        where: { instanciaSalaId: actual.id, estado: { in: ["ASIGNADO", "ACEPTADO"] } },
        select: { asistenteTecnicoId: true }
      });
      if (asignacionActiva) {
        const periodo = {
          inicio: inicioAsistenciaDesplazado ?? input.inicio,
          fin: finAsistenciaDesplazado ?? input.fin
        };
        await reservarAsistenteDisponible(
          tx,
          asignacionActiva.asistenteTecnicoId,
          modalidadEfectivaEncuentro(actual.solicitud.modalidad, actual.modalidadOverride),
          [periodo],
          actual.id
        );
      }

      await tx.instanciaSala.update({
        where: { id: actual.id },
        data: {
          inicioProgramadoAt: input.inicio,
          finProgramadoAt: input.fin,
          inicioAsistenciaTecnicaAt: inicioAsistenciaDesplazado,
          finAsistenciaTecnicaAt: finAsistenciaDesplazado,
          ...(input.descripcion !== undefined ? { descripcion: input.descripcion || null } : {})
        }
      });
      // Con una reunión compartida ya creada en Zoom, el horario de este encuentro vive en
      // Sala Virtual y en Calendar: no hay nada que reprogramar en Zoom.
      const reunionCompartidaCreada = Boolean(
        event && event.proveedor.tipo === "ZOOM" && event.reunionProveedorId && event.externalEventId
      );
      if (event && !reunionCompartidaCreada) {
        await marcarOperacionPendiente(tx, event.id, event.externalEventId ? "REPROGRAMAR" : "PROVISIONAR");
      }
      await recalcularSolicitud(tx, solicitudId);
      await auditar(
        tx,
        actor.id,
        "ENCUENTRO_REPROGRAMADO",
        actual.id,
        {
          inicio: actual.inicioProgramadoAt.toISOString(),
          fin: actual.finProgramadoAt.toISOString(),
          descripcion: actual.descripcion
        },
        {
          inicio: input.inicio.toISOString(),
          fin: input.fin.toISOString(),
          descripcion: input.descripcion === undefined ? actual.descripcion : input.descripcion || null
        }
      );
      return { eventoProveedorIds: event && !reunionCompartidaCreada ? [event.id] : [] };
    }

    if (input.accion === "CAMBIAR_MODALIDAD") {
      if (actor.rol !== "ADMINISTRACION") {
        throw new ForbiddenApiError(
          "Solo Administración puede cambiar la modalidad de un encuentro puntual."
        );
      }
      const modalidadAnterior = modalidadEfectivaEncuentro(
        actual.solicitud.modalidad,
        actual.modalidadOverride
      );
      const modalidadNueva = modalidadEfectivaEncuentro(actual.solicitud.modalidad, input.modalidad);
      validarHorarioAsistenciaTecnica({
        inicioEncuentro: actual.inicioProgramadoAt,
        finEncuentro: actual.finProgramadoAt,
        inicioAsistencia: actual.inicioAsistenciaTecnicaAt,
        finAsistencia: actual.finAsistenciaTecnicaAt,
        modalidad: modalidadNueva,
        requiereAsistenciaTecnica: actual.requiereAsistenciaTecnica,
        timezone: actual.timezone
      });

      const asignacion = await tx.asignacionAsistenciaTecnica.findFirst({
        where: { instanciaSalaId: actual.id, estado: { in: ["ASIGNADO", "ACEPTADO"] } },
        select: { id: true, asistenteTecnicoId: true }
      });
      if (asignacion) {
        const periodo = periodoAsistenciaTecnica(actual);
        const { tarifa } = await reservarAsistenteDisponible(
          tx,
          asignacion.asistenteTecnicoId,
          modalidadNueva,
          [periodo],
          actual.id
        );
        await tx.asignacionAsistenciaTecnica.update({
          where: { id: asignacion.id },
          data: {
            tarifaAsistenciaTecnicaId: tarifa.id,
            tarifaHoraAplicada: tarifa.valorHora,
            moneda: tarifa.moneda
          }
        });
      }

      await tx.instanciaSala.update({
        where: { id: actual.id },
        data: { modalidadOverride: input.modalidad }
      });
      await auditar(
        tx,
        actor.id,
        "MODALIDAD_ENCUENTRO_CAMBIADA",
        actual.id,
        {
          modalidad: modalidadAnterior,
          modalidadOverride: actual.modalidadOverride
        },
        {
          modalidad: modalidadNueva,
          modalidadOverride: input.modalidad
        }
      );
      return { eventoProveedorIds: [] };
    }

    if (input.accion === "EDITAR_HORARIO_ASISTENCIA") {
      if (actor.rol !== "ADMINISTRACION") {
        throw new ForbiddenApiError("Solo Administración puede modificar el horario de monitoreo.");
      }
      const modalidad = modalidadEfectivaEncuentro(actual.solicitud.modalidad, actual.modalidadOverride);
      validarHorarioAsistenciaTecnica({
        inicioEncuentro: actual.inicioProgramadoAt,
        finEncuentro: actual.finProgramadoAt,
        inicioAsistencia: input.inicioAsistenciaTecnica,
        finAsistencia: input.finAsistenciaTecnica,
        modalidad,
        requiereAsistenciaTecnica: actual.requiereAsistenciaTecnica,
        timezone: actual.timezone
      });

      const asignacion = await tx.asignacionAsistenciaTecnica.findFirst({
        where: { instanciaSalaId: actual.id, estado: { in: ["ASIGNADO", "ACEPTADO"] } },
        select: { asistenteTecnicoId: true }
      });
      if (asignacion) {
        await reservarAsistenteDisponible(
          tx,
          asignacion.asistenteTecnicoId,
          modalidad,
          [
            {
              inicio: input.inicioAsistenciaTecnica,
              fin: input.finAsistenciaTecnica
            }
          ],
          actual.id
        );
      }

      await tx.instanciaSala.update({
        where: { id: actual.id },
        data: {
          inicioAsistenciaTecnicaAt: input.inicioAsistenciaTecnica,
          finAsistenciaTecnicaAt: input.finAsistenciaTecnica
        }
      });
      await auditar(
        tx,
        actor.id,
        "HORARIO_ASISTENCIA_TECNICA_CAMBIADO",
        actual.id,
        {
          inicio: actual.inicioAsistenciaTecnicaAt?.toISOString() ?? null,
          fin: actual.finAsistenciaTecnicaAt?.toISOString() ?? null
        },
        {
          inicio: input.inicioAsistenciaTecnica.toISOString(),
          fin: input.finAsistenciaTecnica.toISOString()
        }
      );
      return { eventoProveedorIds: [] };
    }

    if (input.accion === "RESTABLECER_HORARIO_ASISTENCIA") {
      if (actor.rol !== "ADMINISTRACION") {
        throw new ForbiddenApiError("Solo Administración puede restablecer el horario de monitoreo.");
      }
      const inicioAsistenciaTecnica = actual.solicitud.inicioAsistenciaTecnicaAt;
      const finAsistenciaTecnica = actual.solicitud.finAsistenciaTecnicaAt;
      if (!inicioAsistenciaTecnica || !finAsistenciaTecnica) {
        throw new ConflictApiError("Esta serie no tiene un horario base de monitoreo para restablecer.");
      }
      const modalidad = modalidadEfectivaEncuentro(actual.solicitud.modalidad, actual.modalidadOverride);
      validarHorarioAsistenciaTecnica({
        inicioEncuentro: actual.inicioProgramadoAt,
        finEncuentro: actual.finProgramadoAt,
        inicioAsistencia: inicioAsistenciaTecnica,
        finAsistencia: finAsistenciaTecnica,
        modalidad,
        requiereAsistenciaTecnica: actual.requiereAsistenciaTecnica,
        timezone: actual.timezone
      });

      const asignacion = await tx.asignacionAsistenciaTecnica.findFirst({
        where: { instanciaSalaId: actual.id, estado: { in: ["ASIGNADO", "ACEPTADO"] } },
        select: { asistenteTecnicoId: true }
      });
      if (asignacion) {
        await reservarAsistenteDisponible(
          tx,
          asignacion.asistenteTecnicoId,
          modalidad,
          [{ inicio: inicioAsistenciaTecnica, fin: finAsistenciaTecnica }],
          actual.id
        );
      }

      await tx.instanciaSala.update({
        where: { id: actual.id },
        data: {
          inicioAsistenciaTecnicaAt: inicioAsistenciaTecnica,
          finAsistenciaTecnicaAt: finAsistenciaTecnica
        }
      });
      await auditar(
        tx,
        actor.id,
        "HORARIO_ASISTENCIA_TECNICA_RESTABLECIDO",
        actual.id,
        {
          inicio: actual.inicioAsistenciaTecnicaAt?.toISOString() ?? null,
          fin: actual.finAsistenciaTecnicaAt?.toISOString() ?? null
        },
        {
          inicio: inicioAsistenciaTecnica.toISOString(),
          fin: finAsistenciaTecnica.toISOString()
        }
      );
      return { eventoProveedorIds: [] };
    }

    if (input.accion !== "CAMBIAR_ASISTENCIA") {
      throw new ValidationApiError("La acción del encuentro no pudo ser procesada.");
    }
    if (input.requiereAsistenciaTecnica) {
      validarHorarioAsistenciaTecnica({
        inicioEncuentro: actual.inicioProgramadoAt,
        finEncuentro: actual.finProgramadoAt,
        inicioAsistencia: actual.inicioAsistenciaTecnicaAt,
        finAsistencia: actual.finAsistenciaTecnicaAt,
        modalidad: modalidadEfectivaEncuentro(actual.solicitud.modalidad, actual.modalidadOverride),
        requiereAsistenciaTecnica: true,
        timezone: actual.timezone
      });
    }

    await tx.instanciaSala.update({
      where: { id: actual.id },
      data: { requiereAsistenciaTecnica: input.requiereAsistenciaTecnica }
    });
    if (!input.requiereAsistenciaTecnica) {
      await Promise.all([
        tx.asignacionAsistenciaTecnica.updateMany({
          where: { instanciaSalaId: actual.id, estado: { in: ["ASIGNADO", "ACEPTADO"] } },
          data: { estado: "CANCELADO" }
        }),
        tx.postulacionAsistenciaTecnica.updateMany({
          where: { instanciaSalaId: actual.id, estado: "ME_INTERESA" },
          data: { estado: "RETIRADO" }
        })
      ]);
    }
    if (event) {
      await marcarOperacionPendiente(
        tx,
        event.id,
        event.externalEventId && event.codigoReunion ? "CONFIGURAR_MEET" : "PROVISIONAR"
      );
    }
    await recalcularSolicitud(tx, solicitudId);
    await auditar(
      tx,
      actor.id,
      input.requiereAsistenciaTecnica ? "ASISTENCIA_SOLICITADA" : "ASISTENCIA_CANCELADA",
      actual.id,
      { requiereAsistenciaTecnica: actual.requiereAsistenciaTecnica },
      { requiereAsistenciaTecnica: input.requiereAsistenciaTecnica }
    );
    return { eventoProveedorIds: event ? [event.id] : [] };
  });
}

export async function eliminarEncuentro(
  dependencies: GestionEncuentrosDependencies,
  actor: SessionActor,
  solicitudId: string,
  instanciaId: string
): Promise<Readonly<{ eventoProveedorIds: readonly string[] }>> {
  return dependencies.db.$transaction(async (tx) => {
    await bloquearSolicitudSala(tx, solicitudId);
    const meeting = await cargarEncuentroBloqueado(tx, solicitudId, instanciaId);
    if (!meeting) {
      throw new NotFoundApiError("El encuentro no existe.");
    }
    await validarGestion(tx, actor, meeting.solicitud.docentePrograma);
    if (meeting.estado !== "PROGRAMADA" || meeting.inicioProgramadoAt <= new Date()) {
      throw new ConflictApiError("Solo se pueden eliminar encuentros futuros y programados.");
    }

    const count = await tx.instanciaSala.count({
      where: { solicitudSalaId: solicitudId, estado: { not: "CANCELADA" } }
    });
    if (count <= 1) {
      throw new ConflictApiError("Una reunión debe conservar al menos un encuentro.");
    }

    await auditar(
      tx,
      actor.id,
      "ENCUENTRO_ELIMINADO",
      meeting.id,
      {
        inicio: meeting.inicioProgramadoAt.toISOString(),
        fin: meeting.finProgramadoAt.toISOString()
      },
      null
    );
    await tx.instanciaSala.update({ where: { id: meeting.id }, data: { estado: "CANCELADA" } });

    // Solo se cancela el evento activo; el Meet histórico se preserva.
    const activo = seleccionarEventoProveedorActivo(meeting);
    const eventIds = activo ? [activo.id] : [];
    if (eventIds.length > 0) {
      await tx.eventoProveedor.updateMany({
        where: { id: { in: eventIds } },
        data: {
          estadoIntegracion: "PENDIENTE",
          operacionPendiente: "CANCELAR",
          reclamoIntegracionAt: null,
          reclamoIntegracionToken: null,
          errorIntegracion: null
        }
      });
    }
    await recalcularSolicitud(tx, solicitudId);
    return { eventoProveedorIds: eventIds };
  });
}

export async function eliminarReunionCompleta(
  dependencies: GestionEncuentrosDependencies,
  actor: SessionActor,
  solicitudId: string
): Promise<Readonly<{ eventoProveedorIds: readonly string[] }>> {
  return dependencies.db.$transaction(async (tx) => {
    await bloquearSolicitudSala(tx, solicitudId);
    const request = await tx.solicitudSala.findUnique({
      where: { id: solicitudId },
      include: {
        docentePrograma: { include: { docente: true } },
        instancias: {
          include: {
            eventosProveedor: { include: { proveedor: true } },
            detallesLiquidacion: { select: { id: true } }
          }
        }
      }
    });
    if (!request) {
      throw new NotFoundApiError("La reunión no existe.");
    }
    await validarGestion(tx, actor, request.docentePrograma);
    // A repeated DELETE must not requeue already synchronized Google deletions
    // or create duplicate audit records.
    if (request.estado === "CANCELADA") {
      return {
        eventoProveedorIds: idsCancelacionesPendientes(request.instancias)
      };
    }
    if (request.instancias.some(({ detallesLiquidacion }) => detallesLiquidacion.length > 0)) {
      throw new ConflictApiError("La reunión tiene liquidaciones asociadas y no se puede eliminar.");
    }

    await tx.auditoria.create({
      data: {
        actorUsuarioId: actor.id,
        accion: "REUNION_ELIMINADA",
        entidadTipo: "SolicitudSala",
        entidadId: request.id,
        valorAnterior: {
          titulo: request.titulo,
          encuentros: request.instancias.length
        },
        valorNuevo: Prisma.JsonNull
      }
    });

    const eventIds = request.instancias.flatMap(({ eventosProveedor }) =>
      eventosProveedor
        .filter(({ proveedor }) => proveedor.tipo === "GOOGLE_MEET" || proveedor.tipo === "ZOOM")
        .map(({ id }) => id)
    );
    await tx.instanciaSala.updateMany({
      where: { solicitudSalaId: request.id },
      data: { estado: "CANCELADA" }
    });
    if (eventIds.length > 0) {
      await tx.eventoProveedor.updateMany({
        where: { id: { in: eventIds } },
        data: {
          estadoIntegracion: "PENDIENTE",
          operacionPendiente: "CANCELAR",
          reclamoIntegracionAt: null,
          reclamoIntegracionToken: null,
          errorIntegracion: null
        }
      });
    }
    await tx.solicitudSala.update({
      where: { id: request.id },
      data: {
        estado: "CANCELADA",
        canceladaAt: new Date(),
        canceladaMotivo: "Eliminación solicitada; cancelaciones Google pendientes."
      }
    });
    return { eventoProveedorIds: eventIds };
  });
}

async function cargarEncuentroBloqueado(
  tx: Prisma.TransactionClient,
  solicitudId: string,
  instanciaId: string
) {
  return tx.instanciaSala.findFirst({
    where: { id: instanciaId, solicitudSalaId: solicitudId },
    include: {
      solicitud: { include: { docentePrograma: { include: { docente: true } } } },
      eventosProveedor: { include: { proveedor: true, cuentaProveedor: true } }
    }
  });
}

async function marcarOperacionPendiente(
  tx: Prisma.TransactionClient,
  eventoProveedorId: string,
  operacionPendiente: "PROVISIONAR" | "REPROGRAMAR" | "CONFIGURAR_MEET" | "CANCELAR"
): Promise<void> {
  await tx.eventoProveedor.update({
    where: { id: eventoProveedorId },
    data: {
      estadoIntegracion: "PENDIENTE",
      operacionPendiente,
      reclamoIntegracionAt: null,
      reclamoIntegracionToken: null,
      errorIntegracion: null
    }
  });
}

/** Modificar una reunión es del docente titular y de administración; el programa solo da acceso de lectura. */
async function validarGestion(
  tx: Prisma.TransactionClient,
  actor: SessionActor,
  docentePrograma?: Readonly<{ programaId: string; docente?: Readonly<{ usuarioId: string }> | null }>
): Promise<void> {
  if (
    !docentePrograma?.programaId ||
    !(await puedeGestionarPrograma(tx, actor, docentePrograma.programaId)) ||
    !puedeGestionarEncuentros(actor.rol, actor.id, docentePrograma.docente?.usuarioId ?? "")
  ) {
    throw new ForbiddenApiError("No tiene permisos para gestionar estos encuentros.");
  }
}

function validarHorarioAsistenciaTecnica(
  input: Readonly<{
    inicioEncuentro: Date;
    finEncuentro: Date;
    inicioAsistencia: Date | null;
    finAsistencia: Date | null;
    modalidad: "HIBRIDA" | "VIRTUAL";
    requiereAsistenciaTecnica: boolean;
    timezone: string;
  }>
): void {
  const {
    inicioEncuentro,
    finEncuentro,
    inicioAsistencia,
    finAsistencia,
    modalidad,
    requiereAsistenciaTecnica,
    timezone
  } = input;

  if (Boolean(inicioAsistencia) !== Boolean(finAsistencia)) {
    throw new ValidationApiError("La hora de llegada y salida del asistente deben definirse juntas.");
  }
  if (!inicioAsistencia || !finAsistencia) {
    if (requiereAsistenciaTecnica && modalidad === "HIBRIDA") {
      throw new ValidationApiError(
        "Las reuniones híbridas con monitoreo requieren hora exacta de llegada y salida."
      );
    }
    return;
  }
  if (finAsistencia <= inicioAsistencia) {
    throw new ValidationApiError("La hora de salida del asistente debe ser posterior a la de llegada.");
  }
  if (
    !pertenecenAlMismoDia(inicioAsistencia, inicioEncuentro, timezone) ||
    !pertenecenAlMismoDia(finAsistencia, finEncuentro, timezone)
  ) {
    throw new ValidationApiError("El horario de monitoreo debe pertenecer al mismo día del encuentro.");
  }
  if (inicioAsistencia > inicioEncuentro || finAsistencia < finEncuentro) {
    throw new ValidationApiError("El horario de monitoreo debe cubrir todo el encuentro.");
  }
  if (
    requiereAsistenciaTecnica &&
    modalidad === "HIBRIDA" &&
    (inicioAsistencia >= inicioEncuentro || finAsistencia <= finEncuentro)
  ) {
    throw new ValidationApiError(
      "En una reunión híbrida el asistente debe llegar antes del inicio y retirarse después del fin."
    );
  }
}

function cohostsComunes(values: readonly (readonly string[])[]): readonly string[] {
  if (values.length === 0) {
    return [];
  }
  return values[0].filter((value) => values.every((current) => current.includes(value)));
}
