import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { resolveSessionActor } from "@/src/lib/auth/session-actor.adapter";
import { db } from "@/src/lib/db";
import { obtenerFilasPlanillaPagos } from "@/src/modules/asistencia/planilla-pagos.adapter";
import { crearPlanillaPagos } from "@/src/modules/asistencia/planilla-pagos.xlsx";
import { periodoMesAnteriorUtc3 } from "@/src/modules/asistencia/reporte-mensual.domain";
import { resolverPeriodoMes } from "@/src/modules/asistencia/resumen-administracion.domain";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMINISTRACION") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // The role in an existing session can be stale after a demotion or deactivation.
  const actor = await resolveSessionActor(db, {
    id: session.user.id,
    email: session.user.email
  });
  if (!actor?.activo || actor.rol !== "ADMINISTRACION") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const ahora = new Date();
  const mes = new URL(request.url).searchParams.get("mes");
  const periodo = mes === null ? periodoMesAnteriorUtc3(ahora) : resolverPeriodoMes(mes, ahora);
  // resolverPeriodoMes cae al mes actual si el valor es inválido: no entregar pagos de otro mes.
  if (mes !== null && periodo.clave !== mes) {
    return NextResponse.json({ error: "El mes debe tener el formato AAAA-MM." }, { status: 400 });
  }

  const filas = await obtenerFilasPlanillaPagos(db, periodo);
  const workbook = await crearPlanillaPagos(filas, periodo);
  const sufijo = periodo.hastaMs > ahora.getTime() ? "-anticipada" : "";
  const filename = `pagos-asistencia-tecnica-${periodo.clave}${sufijo}.xlsx`;

  return new NextResponse(new Uint8Array(workbook), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store"
    }
  });
}
