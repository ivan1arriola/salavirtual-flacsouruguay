# E01 — Revisión de interfaz de Sala Virtual

Base de comparación: `a5c9060e`. Se reconciliaron 42 entradas `page.tsx` con el [catálogo E01](e01-catalogo-pantallas.md): 36 entradas de interfaz y seis redirecciones de compatibilidad. Inicio se evalúa por separado para cada rol. Zoom es el proveedor operativo. Google Meet se incluye para consultar registros y enlaces históricos. La matriz registra la decisión de revisión de código y el caso que se debe verificar al renderizar.

## Pantallas

| Entrada                                                        | Rol de referencia                  | Decisión y caso de verificación                                                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                            | Administración, docente, asistente | Encabezado compartido más compacto, fecha y acciones visibles. Verificar hoy, próxima actividad y ausencia de encuentros.                                              |
| `/acceso`                                                      | Público                            | Formulario y acceso con Google cuando esté configurado. Revisar error, contraseña visible y cuentas recordadas.                                                        |
| `/completar-registro`                                          | Docente sin programa               | Marco compartido con acceso y opciones de programa etiquetadas. Revisar programa nuevo, existente y error.                                                             |
| `/recuperar-contrasena`                                        | Público                            | Una instrucción junto al correo y confirmación genérica. Revisar formulario y estado enviado.                                                                          |
| `/restablecer-contrasena`                                      | Público                            | Una instrucción de longitud y alertas sin duplicación. Revisar con y sin enlace.                                                                                       |
| `/agenda-abierta`                                              | Asistente, administración          | Retirar el rótulo de sección redundante. Revisar disponibilidad, postulaciones y vacío.                                                                                |
| `/asistencia-tecnica`, `/monitoreo`                            | Administración                     | Mismo encabezado de monitoreo sin rótulo de navegación. Revisar fechas, filtros y cobertura.                                                                           |
| `/asistentes`                                                  | Administración                     | Retirar rótulo de rol en el listado. Revisar mes, búsqueda y orden.                                                                                                    |
| `/asistentes/[usuarioId]`                                      | Administración                     | Conservar contexto de monitoreo junto al nombre, horas, mes y acciones.                                                                                                |
| `/centro-operaciones/zoom`                                     | Administración                     | Retirar rótulo genérico. Revisar diagnósticos, cuentas y avisos de integración.                                                                                        |
| `/configuracion`                                               | Administración                     | Encabezado de Configuración y resumen sin descripción repetida. Revisar acceso a cada área.                                                                            |
| `/configuracion/correo`                                        | Administración                     | Encabezado de sección sin categoría repetida. Conservar estado y pruebas de correo.                                                                                    |
| `/configuracion/google`                                        | Administración                     | Encabezado de sección sin categoría repetida. Conservar estado, cuenta y permisos.                                                                                     |
| `/configuracion/historico`                                     | Administración                     | Conservar indicador Solo consulta, búsqueda y paginación.                                                                                                              |
| `/configuracion/notificaciones`                                | Administración                     | Encabezado de sección sin categoría repetida. Conservar destinatarios y guardado.                                                                                      |
| `/configuracion/salas`                                         | Administración                     | Encabezado de sección sin categoría repetida. Conservar capacidad y estado por cuenta.                                                                                 |
| `/configuracion/zoom`                                          | Administración                     | Encabezado de sección sin categoría repetida. Conservar conexión, grupo, avisos y agenda.                                                                              |
| `/docentes/[usuarioId]/reuniones`                              | Administración                     | Conservar la identificación de agenda docente cuando el título es un nombre. Revisar el regreso al listado.                                                            |
| `/grabaciones`                                                 | Administración, docente, asistente | Proveedor en filtros y resultados. Conservar conteos, búsqueda y avisos que distinguen los casos sin registro y con error.                                             |
| `/mi-agenda`                                                   | Asistente                          | Retirar rótulo repetido. Revisar tabs mensual, próximos e histórico, y los dos horarios.                                                                               |
| `/mi-perfil`                                                   | Administración, docente, asistente | Conservar identidad, preferencias, contraseña y mensajes de guardado.                                                                                                  |
| `/mis-clases`                                                  | Docente                            | Retirar rótulo y conservar monitoreo por encuentro (#291). Revisar próximas, en curso y anteriores.                                                                    |
| `/mis-programas`                                               | Docente                            | Retirar rótulo y conservar la distinción entre programas actuales y disponibles.                                                                                       |
| `/monitoreo/gestion`                                           | Administración                     | Retirar categoría redundante. Revisar búsqueda, estado y fecha.                                                                                                        |
| `/monitoreo/gestionar/[instanciaId]`                           | Administración                     | Retirar rótulo de rol y módulo. Conservar asignaciones, postulaciones y disponibilidad.                                                                                |
| `/notificaciones`                                              | Administración, docente, asistente | Retirar campanas decorativas y rótulo genérico. Conservar el conteo, filtro y acciones.                                                                                |
| `/operacion/[instanciaId]`                                     | Administración, asistente asignado | Conservar programa, horario y acciones propias de cada proveedor. Revisar Zoom operativo y Zoom histórico. Cubrir los registros de Meet como compatibilidad histórica. |
| `/reuniones`                                                   | Administración, docente            | Encabezado de agenda más compacto con fecha, título y acción. Revisar series, encuentros y pestaña Meet.                                                               |
| `/reuniones/[solicitudId]`                                     | Administración, docente            | Conservar programa o proveedor cuando identifican la serie, acciones y estado por encuentro.                                                                           |
| `/reuniones/[solicitudId]/encuentros/[instanciaId]/asistencia` | Administración, docente            | Conservar fuente de datos cuando explica el tipo de evidencia y las acciones disponibles.                                                                              |
| `/reuniones/buscar-meet`                                       | Administración                     | Conservar título, instrucciones para el formato admitido y estados de carga y búsqueda.                                                                                |
| `/reuniones/duplicados`                                        | Administración                     | Retirar categoría redundante. Conservar filtros y acciones de resolución.                                                                                              |
| `/reuniones/nueva`                                             | Administración, docente            | Retirar marca repetida en el formulario. Conservar campos, reglas y opciones de recurrencia.                                                                           |
| `/usuarios`                                                    | Administración                     | Retirar rótulo de rol. Revisar listados de personas, programas y solicitudes.                                                                                          |
| `/usuarios/[usuarioId]`                                        | Administración                     | Conservar el rol como dato de la persona. Revisar identidad, acceso y programas.                                                                                       |

## Redirecciones de compatibilidad

| Entrada                     | Destino esperado para el rol habilitado                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| `/centro-operaciones`       | `/`                                                                     |
| `/cobertura-asistencias`    | `/monitoreo` con los parámetros originales, incluidos valores repetidos |
| `/historico`                | `/configuracion/historico`                                              |
| `/mi-historico`             | `/mi-agenda?tab=historico`                                              |
| `/reuniones/migracion-zoom` | `/reuniones?proveedor=zoom&vista=series`                                |
| `/reuniones-del-mes`        | `/mi-agenda?tab=mes`                                                    |

## Seguimiento

- [#278](https://github.com/ivan1arriola/salavirtual-flacsouruguay/issues/278) sigue abierto. Esta matriz actualiza E01.1 y la revisión de presentación de E01.3. El cierre requiere completar los criterios de permisos, arquitectura y pruebas autenticadas.
- [#283](https://github.com/ivan1arriola/salavirtual-flacsouruguay/issues/283) queda bajo el trabajo independiente de autorización administrativa.
- [#291](https://github.com/ivan1arriola/salavirtual-flacsouruguay/issues/291) queda como caso de regresión en Mis clases.

## Evidencia local

- El inventario de Git y la matriz tienen las mismas 42 rutas. Por eso las redirecciones se incluyen en la cobertura aunque no tengan una pantalla propia.
- La instancia de desarrollo usa PostgreSQL 17 en loopback y cuentas y reuniones sintéticas. El inicio de sesión local se comprobó con los tres roles y con un docente pendiente de registro.
- Pasaron 65 comprobaciones de renderizado y redirección que cubren las 42 rutas. Se verificaron los seis destinos de compatibilidad y los parámetros repetidos de cobertura. Los casos afectados por demoras del entorno se volvieron a ejecutar con el servidor ya compilado.
- En Mis clases se comprobó el HTML de cuatro encuentros de prueba con dos asistentes distintos, uno pendiente y otro que no requiere monitoreo. Pasaron 56 pruebas focalizadas de acceso, recuperación, navegación, monitoreo docente, notificaciones, archivos, formularios y rutas por proveedor.
- La suite general pasó 3930 pruebas. Las 62 pruebas condicionadas a PostgreSQL se habilitaron en la base descartable de CI local, donde pasaron las 114 pruebas del workflow de integración. También pasaron los controles de esquema y dependencias.
- La compilación de producción completó TypeScript y la generación de páginas. También pasaron ESLint y Prettier para los archivos de código y documentación modificados. El entorno bloqueó el arranque local de la compilación de producción para repetir las comprobaciones HTTP.
- El navegador integrado devolvió un error de conexión. El acceso a las ventanas de Chrome también expiró. Las capturas antes y después a 360, 768 y 1440 px y las pruebas interactivas de foco, reflow y teclado siguen pendientes.
