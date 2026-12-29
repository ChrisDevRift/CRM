# Telegram en el CRM

Bot interno del CRM de Luxury Transfers Riviera: consultas de reservas por comandos y alertas automáticas a grupos con temas.

- **Última actualización:** 6 de noviembre de 2026
- **Código:** `api/` (Hono sobre Cloudflare Workers + D1). El panel solo tiene la vinculación de cuenta y el registro del webhook.
- **Documentos relacionados:** `Luxury-CRM-Documento-Maestro.docx` (plan general), `docs/ESTRUCTURA.md` (mapa del código), `docs/AGENCIAS-Y-CLIENTES-FIELES.md` (Fases 10 y 11).

---

## 1. Para qué sirve

1. **Consultar** reservas y cotizaciones desde Telegram (estado, búsqueda, servicios de hoy y mañana, pendientes, consumibles).
2. **Recibir alertas** del CRM en grupos, separadas por tema, al estilo de los canales de Discord: reservas nuevas, cotizaciones, resumen de mañana, comentarios por moderar y fallos de correo.
3. **Separar audiencias:** un grupo de Administración (todo) y uno de Operación (sin dinero), para poder incluir a quien ayuda a organizar sin mostrarle montos ni pagos.

El bot es **solo interno**. Clientes, agencias y afiliados no hablan con él (ver sección 12).

## 2. Estado de la implementación

| Pieza | Estado |
|---|---|
| Bot en chat privado: vinculación por código y comandos | Probado |
| Grupos autorizados con perfil y `/hoy` en ambos | Probado (6/11/2026) |
| Asignación de temas (`/asignar`) y alertas automáticas | Entregado; pendiente de validar de punta a punta |
| Alertas de reservas nuevas y cotizaciones nuevas por tema | Entregado el 6/11/2026; pendiente de probar |
| Retiro de las alertas del bot anterior (worker de pagos) | Pendiente: va en el hito de lanzamiento |

## 3. Guía rápida para el equipo

### 3.1 Vincular tu cuenta (una sola vez)

1. En el panel: **Mi cuenta → Telegram → Generar código de vinculación**.
2. Abre el bot en Telegram (**en privado**, nunca en un grupo) y envía `/vincular TU_CODIGO`.
3. El código dura **10 minutos** y sirve una sola vez. Si vence, genera otro.

Cada persona necesita su propio usuario del CRM. Si tu usuario se desactiva en el panel, el bot deja de responderte (también en los grupos).

### 3.2 Comandos

Funcionan en privado y en los grupos autorizados. Cada uno exige un permiso del CRM:

| Comando | Qué hace | Permiso |
|---|---|---|
| `/ayuda` | Lista los comandos que puedes usar | ninguno |
| `/estado CÓDIGO` | Detalle de una reserva o cotización | `reservas.ver` |
| `/buscar TEXTO` | Busca por nombre, correo, teléfono o código (mínimo 3 caracteres) | `reservas.ver` |
| `/hoy` | Servicios de hoy (ida y regreso, por hora) | `reservas.ver` |
| `/manana` | Servicios de mañana | `reservas.ver` |
| `/pendientes` | Cotizaciones por responder, con antigüedad | `reservas.ver` |
| `/consumibles` | Qué cargar hoy y mañana | `productos.ver` |
| `/desvincular` | Desconecta tu cuenta (solo en privado) | ninguno |

Comandos de administración de grupos (solo el **administrador del CRM**, dentro del grupo):

| Comando | Qué hace |
|---|---|
| `/autorizar_grupo administracion` o `operacion` | Autoriza el grupo y le asigna un perfil |
| `/asignar CATEGORÍA` | Dentro de un tema: las alertas de esa categoría llegarán a ese tema |
| `/desasignar CATEGORÍA` | Quita la asignación |
| `/temas` | Muestra el perfil y las categorías asignadas |
| `/desautorizar_grupo` | El bot deja de responder y de enviar alertas ahí |

Los comandos aceptan el formato de grupo `/hoy@NombreDelBot`.

### 3.3 Qué grupo es para qué

| Perfil | Quiénes | Qué ve | Categorías de alerta permitidas |
|---|---|---|---|
| **Administración** | Dueño y administrador | Todo: montos, pagos, método de pago y teléfonos | todas |
| **Operación** | Quien organiza los servicios | Datos operativos y **teléfonos**, **sin montos ni pagos** | `reservas` y `operacion` |

### 3.4 Categorías de alerta

| Categoría | Qué avisa | Perfiles |
|---|---|---|
| `reservas` | Cada reserva confirmada nueva | ambos |
| `cotizaciones` | Cada cotización nueva y un recordatorio si sigue sin responder | administración |
| `operacion` | Resumen de los servicios de mañana, a la hora configurada | ambos |
| `comentarios` | Un comentario de cliente nuevo por moderar | administración |
| `sistema` | Correos que fallaron definitivamente | administración |

### 3.5 Cosas que conviene saber

- **Quien esté en un grupo ve todo lo que el bot publique ahí**, aunque no escriba ningún comando. Mantén los grupos solo con personas de confianza.
- **El perfil del grupo decide qué datos se muestran; los permisos de cada persona deciden si puede ejecutar el comando.** Por eso `/hoy` se ve igual en ambos grupos, pero `/estado` en Operación no muestra la línea de dinero.
- Las direcciones largas de Google se acortan en las listas a lo que va antes de la primera coma. `/estado` muestra la dirección completa.
- Si el bot no te responde en un grupo, casi siempre es porque no vinculaste tu cuenta en privado.

---

## 4. Arquitectura

```
Telegram ──(webhook HTTPS)──► POST /telegram/webhook ──► manejarMensaje()  ──► responde con sendMessage
                                (crm-api)                  telegram-comandos.ts

Cron (cada minuto) ──► scheduled() en index.ts ──► procesarAlertasTelegram()  ──► sendMessage a los temas
                                                    telegram-alertas.ts
                                    (también procesa la cola de correos en la misma pasada)
```

- **El bot vive dentro de la API.** Lee la base de datos directamente, con los permisos de cada usuario. No usa token de servicio ni servicios externos.
- **El webhook responde 200 de inmediato** y el trabajo sigue en segundo plano (`waitUntil`).
- **Las alertas no usan la cola de correos** (`notificacion`) porque esa cola asume un destinatario por evento. Las alertas pueden ir a varios temas, así que se registran aparte (`telegram_alerta`).
- **Zona horaria:** Cancún es UTC-5 todo el año. Está fija en el código (`diaCancun` y los cálculos de hora).

### 4.1 Archivos

| Archivo | Para qué sirve |
|---|---|
| `api/migrations/0013_telegram.sql` | Tablas `telegram_enlace` y `telegram_codigo` |
| `api/migrations/0014_telegram_grupos.sql` | Tablas `telegram_grupo`, `telegram_tema` y `telegram_alerta` |
| `api/src/types.ts` | Declara los secretos `TELEGRAM_CRM_BOT_TOKEN` y `TELEGRAM_WEBHOOK_SECRET` |
| `api/src/lib/config.ts` | Ajustes de la categoría `telegram` en el catálogo de Configuración |
| `api/src/lib/telegram.ts` | `tgLlamar`, `enviarTelegram` (acepta tema) y `escHtml` |
| `api/src/lib/telegram-comandos.ts` | Comandos, perfiles, categorías (`CATEGORIAS_TEMA`) y control de acceso |
| `api/src/lib/telegram-alertas.ts` | Todas las alertas automáticas |
| `api/src/routes/telegram.ts` | Webhook, estado, código de vinculación, desvincular y registrar webhook |
| `api/src/routes/config.ts` | Informa si los secretos de Telegram están configurados |
| `api/src/index.ts` | Monta `/telegram` y ejecuta las alertas desde el cron |
| `panel/src/pages/mi-cuenta.astro` | Sección Telegram: generar código, estado y desvincular |
| `panel/src/pages/configuracion.astro` | Estado de los secretos y botón "Registrar webhook de Telegram" |
| `panel/src/pages/actividad.astro` | Etiquetas de auditoría de Telegram |

### 4.2 Tablas

| Tabla | Contenido |
|---|---|
| `telegram_enlace` | Un usuario del CRM = un chat privado. `chat_id` es el id de Telegram de la persona (en privado coincide con el id del chat), por eso también identifica a quien escribe en un grupo. La columna `alertas` existe pero **no se usa** todavía. |
| `telegram_codigo` | Códigos de vinculación de un solo uso, con vencimiento a 10 minutos |
| `telegram_grupo` | Grupos autorizados y su perfil (`administracion` u `operacion`) |
| `telegram_tema` | Qué categoría de alerta va a qué tema de qué grupo. `thread_id = 0` significa "el chat general". La categoría no tiene `CHECK`: se valida en código. |
| `telegram_alerta` | Una fila por alerta y destino ya enviados. Se limpian a los 30 días. |

### 4.3 Endpoints (`/telegram`)

| Método y ruta | Quién | Para qué |
|---|---|---|
| `POST /telegram/webhook` | Telegram (secreto en cabecera) | Recibe los mensajes. Siempre responde 200, salvo secreto incorrecto (401). |
| `GET /telegram/estado` | Usuario con sesión | Si el bot está activo y si el usuario está vinculado |
| `POST /telegram/codigo` | Usuario con sesión | Genera el código de vinculación (8 caracteres, sin 0, O, 1, I) |
| `POST /telegram/desvincular` | Usuario con sesión | Desconecta su cuenta |
| `POST /telegram/registrar` | Administrador | Registra el webhook en Telegram y guarda el usuario del bot |

### 4.4 Ajustes (Configuración → Telegram, solo administrador)

| Clave | Por defecto | Qué hace |
|---|---|---|
| `telegram.habilitado` | No | Interruptor general del bot. Apagado: el webhook ignora los mensajes y no hay alertas. |
| `telegram.bot_usuario` | vacío | Usuario del bot sin `@`. Se llena solo al registrar el webhook. |
| `telegram.alertas_habilitadas` | No | Interruptor de las alertas automáticas a grupos |
| `telegram.alerta_cotizacion_min` | 30 | Minutos sin responder antes del recordatorio de cotización. `0` lo desactiva. |
| `telegram.resumen_hora` | 20 | Hora de Cancún (0 a 23) a partir de la cual se envía el resumen de mañana |

### 4.5 Secretos (nunca en la base de datos ni en el repositorio)

| Secreto | Qué es |
|---|---|
| `TELEGRAM_CRM_BOT_TOKEN` | Token del bot, de `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | Cadena de 16 a 256 caracteres (letras, números, `_` y `-`). Telegram la envía en cada petición y la API la compara. |

Se guardan con `npx wrangler secret put NOMBRE` desde `api/`. En local, en `api/.dev.vars`.

---

## 5. Reglas de las alertas

Las revisa el cron cada minuto (`* * * * *` en `wrangler.toml`). Cada alerta se envía **una sola vez por destino** (clave `tipo:id|chat|tema` en `telegram_alerta`). Si el envío falla, no se marca y se reintenta en la siguiente pasada. Las **ventanas de tiempo** evitan ráfagas y reintentos eternos.

| Alerta | Categoría | Condición | Ventana | Límite por pasada |
|---|---|---|---|---|
| Cotización nueva | `cotizaciones` | Estado `cotizacion_pendiente`, no importada | Última hora | 10 |
| Cotización sin responder | `cotizaciones` | Sigue `cotizacion_pendiente` pasados X minutos (ajuste) | Últimas 24 h | 10 |
| Reserva nueva | `reservas` | `es_venta = 1`, estado `confirmada`, no importada | Últimos 3 días | 10 |
| Resumen de mañana | `operacion` | Hora de Cancún ≥ `resumen_hora`; solo si hay servicios | Una vez por día | todos |
| Comentario por moderar | `comentarios` | Estado `recibido` | Últimos 3 días | 10 |
| Correo fallido | `sistema` | Notificación en estado `fallido` | Últimos 2 días | 10 |

Detalles importantes:

- **Nunca se alertan reservas ni cotizaciones importadas** (`fuente = 'importada'`), para que importar el Sheet no genere una ráfaga.
- **Al asignar `reservas` por primera vez** llegan de golpe las confirmadas de los últimos 3 días (hasta 10 por pasada). Es una sola vez.
- **El formato depende del perfil del destino:** en Operación, la alerta de reserva no incluye monto ni pago.
- **El resumen de mañana no se actualiza:** si una reserva se agrega después de enviado, no aparece en él. Se ve con `/manana`.
- **Alertas duplicadas con el bot anterior:** el worker de pagos todavía manda sus propias alertas de reserva y cotización a su chat original. Hasta el hito de lanzamiento, recibirás cada una en ambos lugares.

---

## 6. Seguridad

- **Webhook protegido:** Telegram envía `X-Telegram-Bot-Api-Secret-Token`; la API lo compara con `TELEGRAM_WEBHOOK_SECRET` y responde 401 si no coincide.
- **Solo responde a:** chats privados con una cuenta vinculada y grupos autorizados con una persona vinculada. A cualquier otro (grupo no autorizado, persona sin vincular) **no responde nada**, para no revelar que existe. Un chat privado sin vincular solo recibe la instrucción de vincular.
- **Vinculación:** código de 8 caracteres, vigencia de 10 minutos, un solo uso, y límite de intentos por chat (`tg:<chat>`, reutiliza el limitador de inicio de sesión). Un chat = un usuario y un usuario = un chat. `/vincular` en un grupo se rechaza y manda a hacerlo en privado.
- **Permisos reales:** se leen de la base en cada mensaje. Un usuario desactivado, o que debe cambiar su contraseña, no recibe nada.
- **Administración de grupos:** solo el administrador del CRM autoriza grupos y asigna temas. En un grupo no autorizado, solo él recibe ayuda para autorizarlo.
- **Contenido:** todo texto dinámico se escapa con `escHtml` antes de enviarse como HTML de Telegram.
- **Auditoría:** vincular, desvincular, autorizar grupo y registrar webhook quedan en la pestaña Actividad.

---

## 7. Puesta en marcha (procedimiento)

1. **Bot:** con `@BotFather`, `/newbot`. Guarda el token. Cuando ya hayas agregado el bot a los grupos, `/setjoingroups` → Disable evita que alguien lo agregue a otros.
2. **Secreto del webhook** (PowerShell):
   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
   ```
3. **Despliegue** (desde `api/`):
   ```powershell
   npx wrangler secret put TELEGRAM_CRM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
   npm run db:migrate:remote
   npx wrangler deploy
   ```
   Luego el panel: `npm run build` y `npx wrangler pages deploy dist --project-name crm-panel --branch production --commit-dirty=true`.
4. **Activar y registrar:** Configuración → Telegram → "Bot de Telegram activo" en Sí. En Integraciones → **Registrar webhook de Telegram** (debe decir "Webhook registrado para @tubot").
5. **Grupos:** créalos y **activa Temas primero** (Editar → Temas); después agrega el bot (basta como miembro). Al activar Temas, Telegram convierte el grupo en supergrupo y su identificador cambia; si ya lo habías autorizado, hay que autorizarlo otra vez.
6. **Vincular** a cada persona (sección 3.1).
7. **Autorizar y asignar** (lo hace el administrador): en cada grupo `/autorizar_grupo …`; dentro de cada tema `/asignar categoría`.
8. **Alertas:** Configuración → Telegram → "Enviar alertas automáticas a los grupos" en Sí.

### 7.1 Estructura sugerida

| Grupo | Temas | Asignaciones |
|---|---|---|
| Administración | Reservas, Cotizaciones, Comentarios, Sistema, Operación | `reservas`, `cotizaciones`, `comentarios`, `sistema`, `operacion` |
| Operación | Reservas nuevas, Servicios de mañana | `reservas`, `operacion` |

### 7.2 Rotación y apagado

- **Cambiar el token:** `/revoke` en BotFather, `wrangler secret put TELEGRAM_CRM_BOT_TOKEN` y volver a **Registrar webhook**.
- **Cambiar el secreto del webhook:** `wrangler secret put TELEGRAM_WEBHOOK_SECRET` y volver a registrar.
- **Apagar todo:** "Bot de Telegram activo" en No (el webhook sigue respondiendo 200 pero ignora los mensajes, y no hay alertas). Solo las alertas: "Enviar alertas automáticas" en No.

### 7.3 Desarrollo local

Telegram solo acepta direcciones HTTPS públicas, así que **no se puede registrar el webhook desde `localhost`** (el endpoint lo rechaza). Lo práctico es probar con la API desplegada: el bot arranca apagado y no afecta a nadie. Las alertas, la migración y el cron sí se pueden revisar en local.

---

## 8. Lista de pruebas

1. `/ayuda` en privado muestra solo los comandos permitidos.
2. Un código inventado o vencido responde "inválido o vencido".
3. Escribirle al bot desde una cuenta no vinculada: solo pide vincular, sin datos.
4. En ambos grupos: `/hoy` igual; `/estado CÓDIGO` con 💰 en Administración y sin ella en Operación.
5. En Operación, `/asignar cotizaciones` se rechaza.
6. Un miembro del grupo sin vincular: sin respuesta. Un usuario sin `reservas.ver`: "No tienes permiso".
7. `/vincular` en un grupo: manda al privado.
8. Desactivar a un usuario en el panel: el bot deja de responderle.
9. Alertas (con `alerta_cotizacion_min` en 1 y `resumen_hora` igual o menor a la hora actual):
   - Cotización nueva: llega en 1 a 2 minutos, con teléfono.
   - Reserva confirmada nueva: llega a ambos grupos (con 💰 solo en Administración).
   - Reserva para mañana: llega el resumen a Operación.
   - Opinión enviada desde el enlace: llega al tema Comentarios.
   - Remitente de correo inválido más una reserva: aviso de correo fallido en Sistema.
10. Repetir el mismo evento: no se envía de nuevo.

---

## 9. Solución de problemas

Para ver los registros en vivo: `npx wrangler tail` dentro de `api/`.

| Síntoma | Causas probables |
|---|---|
| El panel muestra 404 en `/config` | La API desplegada es una versión vieja. Ya pasó: el `deploy` fallaba porque el binding de R2 apuntaba a un bucket inexistente. Comentar el bloque `[[r2_buckets]]` de `wrangler.toml` mientras R2 no esté activado, y desplegar. |
| El bot no responde en privado | `telegram.habilitado` en No · webhook sin registrar o con secreto distinto (401 en los registros) · cuenta no vinculada · usuario desactivado o con contraseña provisional |
| Revisar el webhook | `Invoke-RestMethod https://api.telegram.org/bot<TOKEN>/getWebhookInfo` (no pegues el token en chats ni lo dejes en documentos) |
| No responde en un grupo | Grupo no autorizado · la persona no está vinculada · le falta el permiso del comando · el identificador del grupo cambió al activar Temas (volver a autorizar) |
| No llegan alertas | Interruptor de alertas en No · categoría sin asignar (`/temas`) · el bot ya no está en el grupo (errores 403 en registros) · la reserva es importada o fuera de la ventana de tiempo · la alerta ya se envió (existe su clave en `telegram_alerta`) |
| `message thread not found` | El tema se borró o se asignó mal: volver a hacer `/asignar` dentro del tema |
| `can't parse entities` | Texto dinámico sin pasar por `escHtml` en un mensaje nuevo |
| Alertas repetidas en dos chats | Normal hasta el lanzamiento: el worker de pagos aún tiene sus propias alertas |
| Llegaron de golpe muchas reservas | Se asignó `reservas` por primera vez (ventana de 3 días). Ocurre una sola vez. |

---

## 10. Cómo extenderlo

### 10.1 Agregar un comando

En `manejarMensaje` (`telegram-comandos.ts`): añade un `case` en el `switch` final, usa `requiere('permiso', fn)` para exigir un permiso, respeta la variable `vis` (qué datos mostrar), escapa con `escHtml`, limita el largo con `unir`, y agrégalo a `ayuda()`. Actualiza la tabla de la sección 3.2.

### 10.2 Agregar una categoría de alerta

1. Agrégala a `CATEGORIAS_TEMA` con su etiqueta y los perfiles en que se permite. **Si contiene datos sensibles, solo `administracion`.**
2. En `procesarAlertasTelegram` (`telegram-alertas.ts`) agrega un bloque con `destinos(db, 'categoria')` y `enviarUnaVez` usando una clave única (`prefijo:id`), con una **ventana de tiempo** y un `LIMIT`.
3. Si el contenido cambia por perfil, calcula el texto dentro de la función que pasa a `enviarUnaVez` usando `visGrupo(d.perfil)`.
4. Actualiza las secciones 3.4 y 5.

### 10.3 Agregar un ajuste

En `DEFINICIONES` de `config.ts` (categoría `telegram`) y léelo con `cfgBool`, `cfgNum` o `cfgTexto`. Aparece solo en el panel.

### 10.4 Agregar un perfil de grupo

El perfil tiene un `CHECK` en `telegram_grupo`: hay que reconstruir la tabla con una migración. Además: tipo `PerfilGrupo`, función `visGrupo`, el campo `perfiles` de `CATEGORIAS_TEMA`, y el parseo en `autorizarGrupo`.

### 10.5 Otras ampliaciones posibles

- **Alertas a chats privados** (la columna `telegram_enlace.alertas` ya está reservada para un interruptor personal).
- **Acciones desde Telegram** (por ejemplo, marcar una cotización como respondida con botones): requiere agregar `callback_query` a `allowed_updates` en `/telegram/registrar` y volver a registrar el webhook.
- **Alertas de agencias y comisiones** (Fase 10): una categoría nueva solo para administración.
- **Alerta de cliente que llegó a su viaje gratis** (Fase 11): igual, solo administración.
- **Alertas de fallos de pago o de Stripe** (Fase 9).

---

## 11. Limitaciones conocidas

- **Telegram no tiene permisos por tema:** todos los miembros de un grupo ven todos los temas. Por eso la separación de audiencias se hace con grupos distintos.
- **Solo alertas en grupos**, no en chats privados.
- **Los nombres de los temas no se pueden consultar** por la API de Telegram: `/temas` muestra números de tema, no nombres.
- **Zona horaria fija** (Cancún, UTC-5). Si algún día cambiara el horario de verano, hay que ajustar el código.
- **Las consultas de búsqueda están duplicadas** con las de `api/src/routes/consulta.ts` (mismo SQL en dos lugares). Si cambian los campos de reserva o cliente, revisar ambos.
- **Longitud:** los mensajes se recortan a unos 3,800 caracteres con la leyenda "… y N más".
- **Un cambio en `allowed_updates`** exige volver a registrar el webhook.

## 12. Qué NO va en este bot

- **Agencias, afiliados e intermediarios:** no entran a estos grupos (verían todo lo que se publica). Su canal es el portal de solo lectura de la Fase 10 y el correo. En Administración puede haber un tema de "Agencias" con avisos internos.
- **Clientes finales:** hablan con el negocio por correo y, más adelante, WhatsApp (Fase 7).
- **Datos financieros completos:** el panel de inicio con Stripe (Fase 9) es el lugar; el bot solo muestra monto y estado de pago de una reserva.

## 13. Decisiones de diseño

| # | Decisión |
|---|---|
| D31 | El bot vive dentro de la API del CRM (webhook): consulta la base directamente, sin tokens de servicio. |
| D32 | Bot nuevo, separado del bot de alertas del worker de pagos; las del worker siguen hasta el lanzamiento. |
| D33 | Vinculación por código de un solo uso (10 minutos) enviado en privado. Un chat = un usuario. |
| D34 | Solo responde en privado (vinculados) y en grupos autorizados; ante lo demás, silencio. |
| D35 | En grupos, el perfil del grupo decide qué datos se muestran; los permisos de la persona deciden si puede ejecutar el comando. |
| D36 | Dos perfiles: Administración (todo) y Operación (teléfonos sí, montos y pagos no). |
| D37 | Solo el administrador del CRM autoriza grupos y asigna temas. |
| D38 | Los temas se crean a mano y se asignan con `/asignar`; el bot no necesita ser administrador del grupo. |
| D39 | Las alertas van solo a temas asignados y se envían una vez por destino (`telegram_alerta`). |
| D40 | Las alertas salen del cron del CRM (cada minuto), no de la cola de correos, por tener varios destinos. |
| D41 | Ventanas de tiempo y exclusión de reservas importadas en toda alerta, para evitar ráfagas. |
| D42 | Afiliados, agencias y clientes quedan fuera de los grupos (portal en la Fase 10). |
| D43 | Zona horaria fija de Cancún (UTC-5). |

## 14. Bitácora

| Fecha | Qué pasó |
|---|---|
| 2026-11-05 | Se diseña y entrega el bot: vinculación, comandos de consulta y registro del webhook |
| 2026-11-05 | Se agregan grupos autorizados con perfiles y temas, y las alertas automáticas |
| 2026-11-06 | Se detecta que la API en producción estaba desactualizada por el binding de R2; se comenta temporalmente |
| 2026-11-06 | Grupos autorizados; `/hoy` funcionando en ambos perfiles |
| 2026-11-06 | Se agregan las categorías `reservas` y alertas de cotización nueva, y direcciones cortas en listas |
| | |