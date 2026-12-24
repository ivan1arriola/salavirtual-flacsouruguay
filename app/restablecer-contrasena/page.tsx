import Link from "next/link";
import { AccountScreen } from "../acceso/account-screen";
import { guardarNuevaPassword } from "./actions";

const MENSAJES_ERROR: Readonly<Record<string, string>> = Object.freeze({
  datos: "Revisá la contraseña: debe tener entre 8 y 72 caracteres y ambas entradas deben coincidir.",
  token: "El enlace de recuperación no es válido, ya fue utilizado o venció. Solicitá uno nuevo."
});

export default async function RestablecerContrasenaPage({
  searchParams
}: Readonly<{ searchParams: Promise<{ token?: string; error?: string }> }>) {
  const { token = "", error } = await searchParams;
  const mensaje = error ? MENSAJES_ERROR[error] : null;

  return (
    <AccountScreen
      title="Restablecer contraseña"
      description={token ? "Usá entre 8 y 72 caracteres." : undefined}
    >
      {mensaje || !token ? (
        <p className="login-error" role="alert">
          {mensaje ?? "Abrí el enlace que recibiste por correo o solicitá uno nuevo."}
        </p>
      ) : null}

      {token ? (
        <form className="login-form" action={guardarNuevaPassword}>
          <input type="hidden" name="token" value={token} />
          <div className="login-field">
            <label htmlFor="passwordNueva">Nueva contraseña</label>
            <input
              id="passwordNueva"
              name="passwordNueva"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
            />
          </div>
          <div className="login-field">
            <label htmlFor="confirmarPassword">Confirmar contraseña</label>
            <input
              id="confirmarPassword"
              name="confirmarPassword"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
            />
          </div>
          <button className="login-submit-button" type="submit">
            Guardar nueva contraseña
          </button>
        </form>
      ) : null}

      <p className="login-help">
        <Link className="login-inline-link" href="/recuperar-contrasena">
          Solicitar un nuevo enlace
        </Link>
      </p>
    </AccountScreen>
  );
}
