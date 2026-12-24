import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveSessionActor } from "@/src/lib/auth/session-actor.adapter";
import { db } from "@/src/lib/db";
import { requiereCompletarRegistro } from "@/src/modules/usuarios/registro-institucional.domain";
import { AccountScreen } from "../acceso/account-screen";
import { guardarRegistroInstitucional } from "./actions";

export default async function CompletarRegistroPage({
  searchParams
}: Readonly<{ searchParams: Promise<{ error?: string }> }>) {
  const session = await auth();
  if (!session?.user) {
    redirect("/acceso");
  }
  const actor = await resolveSessionActor(db, {
    id: session.user.id,
    email: session.user.email
  });
  if (!actor?.activo) {
    redirect("/acceso");
  }
  const [user, programs] = await Promise.all([
    db.usuario.findUnique({
      where: { id: actor.id },
      select: {
        rol: true,
        docente: { select: { _count: { select: { programas: { where: { activo: true } } } } } }
      }
    }),
    db.programa.findMany({
      where: { activo: true },
      orderBy: { nombre: "asc" },
      select: { id: true, nombre: true }
    })
  ]);
  if (
    !user ||
    !requiereCompletarRegistro({
      rol: user.rol,
      programasActivos: user.docente?._count.programas ?? 0
    })
  ) {
    redirect("/");
  }
  const { error } = await searchParams;

  return (
    <AccountScreen
      title="Completá tu registro"
      description="Para continuar, elegí un programa académico o ingresá el nombre de uno nuevo."
    >
      {error ? (
        <p className="login-error" role="alert">
          {error}
        </p>
      ) : null}
      <form className="login-form" action={guardarRegistroInstitucional}>
        <div className="login-field">
          <label htmlFor="programaId">Programa existente</label>
          <select id="programaId" name="programaId" defaultValue="">
            <option value="">Seleccionar programa</option>
            {programs.map(({ id, nombre }) => (
              <option key={id} value={id}>
                {nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="login-field">
          <label htmlFor="programaNuevo">Nombre del programa nuevo</label>
          <input id="programaNuevo" name="programaNuevo" maxLength={180} />
        </div>
        <button className="login-submit-button" type="submit">
          Completar registro
        </button>
      </form>
    </AccountScreen>
  );
}
