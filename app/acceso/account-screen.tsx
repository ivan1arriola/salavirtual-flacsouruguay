import type { ReactNode } from "react";
import "./acceso.css";

export function AccountScreen({
  title,
  description,
  children
}: Readonly<{ title: string; description?: string; children: ReactNode }>) {
  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="account-title">
        <header className="login-header">
          <p className="login-brand">
            Sala Virtual{" "}
            <a href="https://flacso.edu.uy/" target="_blank" rel="noreferrer">
              FLACSO Uruguay
            </a>
          </p>
          <h1 id="account-title">{title}</h1>
          {description ? <p className="login-description">{description}</p> : null}
        </header>
        {children}
      </section>
    </main>
  );
}
