# Agencias, comisiones y clientes fieles

Requerimiento del cliente + diseño propuesto, para implementarse después (Fases 10 y 11 del plan).

- **Fecha:** 30 de octubre de 2026
- **Estado:** por definir. Pendiente de confirmación con el cliente (ver sección 7).
- **Documentos relacionados:** `Luxury-CRM-Documento-Maestro.docx` (plan general y registro de decisiones), `docs/ESTRUCTURA.md` (código).

---

## 1. Qué pidió el cliente

Resumen de lo hablado el 30 de octubre de 2026:

1. **Apartado de comisiones para agencias.** Hoy empresas cotizan con el negocio y le mandan clientes. A cada agencia se le da un **cupón** que ella vende y comisiona, y "siempre pagan lo que debe ser".
2. **Usuarios y contraseña para las agencias**, para que entren a ver **qué clientes usaron su cupón** y qué ventas han realizado. El negocio **crea y asigna** los cupones.
3. **Clientes fieles.** Quien complete cierto número de viajes con el negocio puede ganar **uno gratis**.

## 2. Interpretación: son dos funciones distintas

| | Agencias (afiliados) | Clientes fieles |
|---|---|---|
| Quién es | Empresas socias que venden o recomiendan el servicio | Clientes finales que reservan seguido |
| Qué obtienen | Comisión por cada venta atribuida a su cupón | Un viaje gratis al llegar a la meta |
| Cómo se identifica | Por el cupón (o por asignación manual en la reserva) | Por el historial de viajes completados del cliente |
| Acceso | Portal de solo lectura con su propio usuario | Ninguno (se gestiona desde el CRM) |

Comparten infraestructura: los cupones (como mecanismo de canje y atribución), el estado "completada" de las reservas y los permisos.

**Aclaración pendiente:** el cliente dijo "clientes fieles" sin distinguirlos de las agencias. La lectura más natural es la de clientes finales frecuentes, pero hay que confirmarlo (pregunta 14).

## 3. Agencias y comisiones: diseño propuesto

### 3.1 Concepto

- Un catálogo de **agencias**. Cada **cupón** puede pertenecer a una agencia (hoy los cupones ya se administran en el CRM; solo se les agrega un dueño). Una agencia puede tener varios cupones.
- Cada reserva con ese cupón queda **atribuida a la agencia**. La agencia se **guarda dentro de la reserva en el momento de la venta** (igual que los precios): si después se reasigna el cupón, el historial no cambia.
- También se puede **asignar una agencia a mano** en una reserva, para las cotizaciones que la agencia pide directamente y que no pasan por cupón. Se registra cómo se atribuyó (cupón o manual).
- La **comisión** se calcula con una regla por agencia y se guarda por venta.
- Cada cierto periodo se genera un **estado de cuenta** por agencia, con su registro de pagos.

### 3.2 El flujo del dinero (lo que más condiciona el diseño)

Hay dos modelos posibles y el módulo es distinto en cada uno:

- **Modelo A, comisión por pagar.** El turista paga al negocio (con el cupón, en el sitio o en efectivo) y el negocio **paga una comisión** a la agencia.
- **Modelo B, cuenta por cobrar.** La agencia cobra al turista y **le paga al negocio** lo que corresponde. Lo que el cliente dijo ("siempre nos pagan lo que debe ser") suena más a este modelo.

El diseño debe registrar, por cada venta atribuida: el monto de la venta, la comisión de la agencia y, en el modelo B, el monto que la agencia debe al negocio. Los pagos entre las partes se registran aparte.

### 3.3 Reglas de comisión (propuesta inicial)

- Un porcentaje (o monto fijo) por agencia, con valor por omisión editable en Configuración (Fase 3).
- Base de cálculo: el importe del traslado después del descuento del cupón, **sin consumibles**.
- La comisión **se devenga cuando el servicio queda "completado"** y se **anula** si la reserva se cancela o se reembolsa.
- Liquidación por periodos (propuesta: mensual).
- Moneda: la de la reserva. Los reportes consolidados usan el equivalente en USD de lista (regla: MXN = USD × 18.5; CAD = MXN ÷ 11.5).
- La regla se guarda copiada en cada comisión: un cambio posterior de porcentaje no altera lo ya generado.

### 3.4 Portal de agencias (solo lectura)

**Aislado del panel interno.** Hoy una sesión válida alcanza varias rutas internas (por ejemplo los catálogos). Mezclar agencias como otro rol de la misma tabla de usuarios sería un riesgo. Propuesta:

- Tabla de usuarios de agencia **separada** (`agencia_usuario`), con sus propias sesiones y su propia cookie.
- Rutas propias (`/portal/*`) que **siempre filtran por la agencia del usuario**. Ninguna ruta interna acepta esa sesión.
- Idealmente una pequeña app aparte, con su propio subdominio y marca.
- Reutiliza lo ya hecho: hash de contraseñas, límite de intentos, política de contraseñas y cambio obligatorio en el primer acceso.
- Auditoría: accesos y consultas relevantes quedan en el registro de actividad.

**Qué ve una agencia:** código de reserva, fecha y hora del servicio, ruta, estado, monto, su comisión (pendiente, devengada o liquidada) y sus estados de cuenta, con exportación a CSV.

**Qué no ve nunca:** costos, notas internas, datos de otras agencias, ni correo o teléfono del turista (propuesta: solo el nombre; a confirmar en la pregunta 4).

### 3.5 Modelo de datos (alto nivel, sin código)

- **agencia:** nombre, razón social y RFC (opcionales, para facturación), contacto, correo, teléfono, activa, notas, comisión por omisión (tipo y valor), modelo de cobro (A o B, por definir).
- **cupon:** nueva columna `agencia_id` (opcional). Tipos de cupón: público, de agencia, personal (lealtad).
- **reserva:** `agencia_id` (copia al vender) y `atribucion` (cupón o manual).
- **comision:** una por reserva atribuida: reserva, agencia, base, tipo y valor aplicados, monto, moneda, estado (pendiente, devengada, liquidada, anulada), fecha de devengo y estado de cuenta.
- **estado_cuenta:** agencia, periodo, totales por moneda, estado, fecha de pago, referencia y notas.
- **pago_agencia** (solo modelo B): pagos recibidos de la agencia.
- **agencia_usuario** y **agencia_sesion:** acceso al portal.

## 4. Clientes fieles: diseño propuesto

### 4.1 Concepto

- Se cuentan los **viajes completados** de cada cliente. Su progreso se ve en su ficha ("3 de N").
- Al llegar a la meta, el sistema **propone un premio**: un cupón **personal de un solo uso** para el viaje gratis.
- **En la primera versión lo aprueba una persona del equipo** antes de emitirse. Es más seguro contra abusos (varios correos de una misma persona) y permite afinar las reglas.
- El premio se envía por correo o WhatsApp cuando existan esos canales (Fases 4 y 7).
- Un listado de **"clientes que más reservan"** sirve como reconocimiento aunque no haya premio.

### 4.2 Reglas configurables (en Configuración, Fase 3)

Meta de viajes (N), qué viajes cuentan, vigencia del premio, tope de valor del viaje gratis y si los turistas de agencias cuentan.

### 4.3 Modelo de datos (alto nivel)

- **premio_lealtad:** cliente, viajes contados, estado (propuesto, aprobado, emitido, canjeado, vencido, rechazado), cupón generado, quién lo propuso y aprobó, fechas.
- **cupon:** tipo "personal" con uso único y, opcionalmente, ligado al cliente.
- El conteo se **deriva** de las reservas completadas; no se guarda como contador, para que no se desfase.

## 5. Dependencias

1. **El estado "completada" debe ser confiable.** Si el equipo no marca los servicios como completados, no se devenga ninguna comisión ni avanza ningún cliente hacia su premio. Hace falta un proceso (por ejemplo, una lista diaria de servicios ya pasados que siguen "confirmados", o una marca automática pasados unos días).
2. **Identificar al mismo cliente.** Hoy un cliente se identifica por correo; con otro correo cuenta como otra persona. Para la lealtad pesa mucho, por eso sube de prioridad el pendiente "fusionar clientes".
3. **Moneda por reserva** (subfase 9.0, ya hecha): comisiones y reportes dependen de ella.
4. **Permisos** (Fase 1) y **Configuración** (Fase 3) para los porcentajes y metas.
5. **Notificaciones** (Fases 4 y 7) para avisar premios y estados de cuenta.

## 6. Plan por fases

### Fase 10: Agencias y comisiones

| Subfase | Contenido | Estado |
|---|---|---|
| 10.0 | Proceso para cerrar servicios ("completada"): lista de servicios vencidos sin cerrar y marca automática opcional. | Propuesto |
| 10.1 | Catálogo de agencias, dueño del cupón, atribución (por cupón y manual) y reporte interno "ventas por agencia y por cupón". | Propuesto |
| 10.2 | Comisiones o cuentas por cobrar (según la respuesta 1): reglas, cálculo, anulaciones, estados de cuenta y pagos. | Propuesto |
| 10.3 | Portal de agencias aislado, de solo lectura. | Propuesto |
| 10.4 | Exportaciones a CSV, avisos de estado de cuenta y, opcional, segundo factor de autenticación. | Propuesto |

### Fase 11: Clientes fieles

| Subfase | Contenido | Estado |
|---|---|---|
| 11.0 | Fusionar clientes duplicados (pendiente 5 del repositorio). | Propuesto |
| 11.1 | Conteo y progreso en la ficha del cliente; listado "clientes que más reservan". | Propuesto |
| 11.2 | Premios: propuesta automática, aprobación y cupón personal de un solo uso. | Propuesto |
| 11.3 | Avisos automáticos y reporte del costo del programa. | Propuesto |

### Qué se puede avanzar sin esperar respuestas del cliente

- **10.0, 10.1 y 11.0**, y la parte de conteo y progreso de **11.1**: son válidas en cualquiera de los modelos.
- **10.2 y 10.3 esperan** la respuesta 1 (flujo del dinero) y la 2 (reglas de comisión).
- **11.2 espera** las respuestas 9 a 13.

### Permisos nuevos (Fase 1)

`agencias.ver`, `agencias.editar`, `comisiones.ver`, `comisiones.editar` (sensibles: solo admin por defecto), `lealtad.ver`, `lealtad.editar`. El portal de agencias no usa estos permisos: es un acceso aparte.

## 7. Qué confirmar con el cliente

Cada pregunta trae una **respuesta por defecto**. Si el cliente no contesta a tiempo, se avanza con ella y se ajusta después.

### Agencias y comisiones

- [ ] **1. Flujo del dinero.** ¿Quién cobra al turista final? (A) El turista paga al negocio con el cupón y el negocio paga una comisión a la agencia, o (B) la agencia cobra al turista y paga al negocio lo que corresponde.
  - *Por defecto:* se construye primero el reporte de ventas por agencia (10.1), que sirve en ambos modelos, y 10.2 espera la respuesta.
- [ ] **2. Cálculo de la comisión.** ¿Porcentaje o monto fijo? ¿Sobre qué base (precio con descuento, sin consumibles)? ¿Igual para todas las agencias o distinta por agencia, ruta o vehículo?
  - *Por defecto:* porcentaje sobre el traslado con descuento y sin consumibles, ajustable por agencia.
- [ ] **3. Cuándo se genera y se paga.** ¿Al completarse el servicio? ¿Cada cuánto se liquida? ¿Qué pasa si la reserva se cancela o se reembolsa después de liquidar (saldo a favor o descuento en el siguiente periodo)?
  - *Por defecto:* se devenga al completarse, liquidación mensual, y la anulación posterior se descuenta del siguiente periodo.
- [ ] **4. Datos del turista que ve la agencia.**
  - *Por defecto:* solo el nombre, sin correo ni teléfono.
- [ ] **5. El cupón de agencia.** ¿Da descuento al turista y de cuánto? ¿Una agencia puede tener varios cupones? ¿Vale en cualquier ruta o solo en algunas?
  - *Por defecto:* varios cupones por agencia, con las reglas de página que ya existen.
- [ ] **6. Reservas sin cupón.** Si la agencia cotiza directamente con el negocio, ¿también se atribuyen y comisionan?
  - *Por defecto:* sí, con asignación manual de la agencia en la reserva.
- [ ] **7. Usuarios del portal.** ¿Cuántos usuarios por agencia? ¿Quién los da de alta (el negocio)? ¿Qué más debería poder hacer la agencia en el futuro (por ejemplo, pedir cotizaciones)?
  - *Por defecto:* los crea el administrador; solo lectura.
- [ ] **8. Facturación de comisiones.** Si se pagan comisiones a empresas, ¿piden o se necesita factura? El CRM no la gestionaría. Conviene revisarlo con el contador.
  - *Por defecto:* el CRM solo registra montos y pagos.

### Clientes fieles

- [ ] **9. La meta.** ¿Cuántos viajes dan uno gratis? ¿Un viaje redondo cuenta como uno o como dos?
  - *Por defecto:* configurable; un redondo cuenta como uno.
- [ ] **10. Qué es "gratis".** ¿Cualquier traslado, solo sencillos, hasta cierto monto o vehículo? ¿Incluye consumibles?
  - *Por defecto:* un traslado sencillo hasta un tope en USD configurable, sin consumibles.
- [ ] **11. Vigencia.** ¿El premio caduca? ¿Los viajes se cuentan de por vida o en un periodo (por ejemplo, 12 meses)?
  - *Por defecto:* el premio vence a los 12 meses; los viajes se cuentan de por vida.
- [ ] **12. Turistas de agencias.** ¿Los viajes de quienes llegan por una agencia suman para su premio?
  - *Por defecto:* no suman.
- [ ] **13. Aprobación y entrega.** ¿Quién aprueba los premios? ¿Cómo se le avisa al cliente (correo, WhatsApp)?
  - *Por defecto:* los aprueba el administrador y se avisa por correo.
- [ ] **14. Alcance de "clientes fieles".** Confirmar que se refiere a clientes finales frecuentes y no a agencias afiliadas. ¿Quieren además un listado de "clientes que más reservan" aunque no haya premio?
  - *Por defecto:* clientes finales; el listado se incluye en 11.1.

### Registro de respuestas

| # | Respuesta del cliente | Fecha | Quién la dio |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |
| 6 | | | |
| 7 | | | |
| 8 | | | |
| 9 | | | |
| 10 | | | |
| 11 | | | |
| 12 | | | |
| 13 | | | |
| 14 | | | |

## 8. Decisiones de diseño (continúan el registro D1 a D20 del documento maestro)

| # | Decisión | Estado |
|---|---|---|
| D21 | Agencias y clientes fieles son funciones distintas que comparten cupones, el estado "completada" y los permisos. | Propuesta |
| D22 | Los cupones de agencia llevan dueño (`agencia_id`); la agencia se copia a la reserva al venderse. | Propuesta |
| D23 | Atribución por cupón y también manual en la reserva. | Propuesta |
| D24 | La comisión se devenga al completarse el servicio y se anula si se cancela o reembolsa; la regla se guarda copiada en cada comisión. | Propuesta |
| D25 | El portal de agencias es un acceso aislado (tabla, sesiones y rutas propias), de solo lectura y con datos mínimos del turista. | Propuesta |
| D26 | Permisos de agencias, comisiones y lealtad solo para el admin por defecto en lo sensible. | Propuesta |
| D27 | El conteo de lealtad se deriva de las reservas completadas, no se guarda como contador. | Propuesta |
| D28 | En la primera versión, los premios de lealtad los aprueba una persona. | Propuesta |
| D29 | Premio de lealtad = cupón personal de un solo uso. | Propuesta |
| D30 | El modelo de cobro (A o B) se decide con la respuesta 1 antes de construir 10.2. | Por verificar |

## 9. Riesgos y notas

- **Ambigüedad del flujo del dinero:** es el mayor riesgo; por eso 10.2 espera la respuesta 1.
- **Reservas sin cerrar:** sin un proceso para marcar "completada", comisiones y premios no avanzan (dependencia 1).
- **Cupones de agencia que circulan fuera de la agencia:** hay que poder limitarlos por usos y vigencia, y desactivarlos por agencia.
- **Abuso del programa de lealtad:** varios correos de una misma persona. Por eso la aprobación manual y la fusión de clientes.
- **Privacidad:** el portal muestra datos de turistas a un tercero. Mostrar lo mínimo y revisar el aviso de privacidad del negocio.
- **Fiscal:** pago de comisiones a empresas y viaje gratis como descuento. Revisar con el contador; esta documentación no sustituye esa revisión.
- **Costo del premio:** el viaje gratis tiene costo real; el reporte de 11.3 debe medirlo.
- **Reembolsos posteriores a la liquidación:** definir la regla (pregunta 3) para no pagar comisiones de ventas devueltas.

## 10. Bitácora

| Fecha | Qué pasó | Estado |
|---|---|---|
| 2026-10-30 | Requerimiento recibido del cliente; documento creado. | Por definir |
| | | |
| | | |