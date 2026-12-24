import Link from "next/link";
import { AccountScreen } from "../acceso/account-screen";
import { solicitarRecuperacion } from "./actions";

export default async function RecuperarContrasenaPage({
  searchParams
}: Readonly<{ searchParams: Promise<{ enviado?: string }> }>) {
  const { enviado } = await searchParams;

  return (
    <AccountScreen title="Recuperar contraseña">
      {enviado === "1" ? (
        <p className="login-success" role="status">
          Si existe una cuenta asociada a ese correo, recibirás un enlace válido por 30 minutos. Revisá
          también la carpeta de spam.
        </p>
      ) : (
        <form className="login-form" action={solicitarRecuperacion}>
          <div className="login-field">
            <label htmlFor="email">Correo asociado a tu cuenta</label>
            <input id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <button className="login-submit-button" type="submit">
            Enviar enlace
          </button>
        </form>
      )}
      <p className="login-help">
        <Link className="login-inline-link" href="/acceso">
          Volver al inicio de sesión
        </Link>
      </p>
    </AccountScreen>
  );
}
