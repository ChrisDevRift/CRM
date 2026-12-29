# Fase 7 — WhatsApp: preguntas para poder construir

Objetivo: que las respuestas de este documento permitan pasar directo a la **subfase 7.0** (trámites y diseño final) sin
volver a preguntar. Está dividido en **A) lo que tú verificas en la cuenta**, **B) lo que se le pregunta al cliente** y
**C) decisiones que ya tengo recomendadas** (basta con que digas "de acuerdo" o cambies lo que no te guste).

Fecha de la revisión: 7 de noviembre de 2026. Lo de Meta cambia seguido; confirmar en la documentación vigente antes de pagar
o conectar algo.

---

## 0. Lo que ya está definido (de lo conversado)

- El negocio ya tiene un número de WhatsApp con **palomita de verificación**, de aproximadamente 1 año y medio, usado en el
  teléfono y en la computadora.
- Se quiere atender **desde el CRM y desde la aplicación a la vez**.
- Hasta **3 personas** a la vez en el CRM (normalmente 1).
- **Bot siempre en línea**, con el horario de atención indicado, respuestas determinadas editables desde el panel y
  herramientas (estado de reserva, cotizar con el mismo `calculate-price` del worker). El bot nunca inventa precios.
- Si una persona responde (desde el CRM o desde el teléfono), **el bot se pausa en esa conversación**.
- La consulta de estado del cliente ya existe (`POST /estado/api`) y la tabla `notificacion` ya admite el canal `whatsapp`.
- Cloudflare está en el plan gratuito; se recomienda **Workers Paid antes de abrir WhatsApp**.

## 1. Lo que encontré en la documentación (para que las preguntas tengan sentido)

- **Coexistencia** (usar la app de WhatsApp Business y la API a la vez) es para negocios que ya usan la app. Según 360dialog:
  - **No admite cuentas oficiales de empresa con la insignia de verificación de Meta (la "palomita" que otorga Meta como cuenta
    oficial).** Si la cuenta tiene **Meta Verified** (insignia azul de pago), la conserva.
  - Al conectar, **se desvinculan todos los dispositivos** y solo se pueden volver a vincular los compatibles. **WhatsApp para
    Windows no es compatible.**
  - La app debe abrirse al menos **una vez cada 13 días** y no desinstalarse, o la cuenta se desconecta.
  - Se pueden vincular hasta 4 dispositivos compatibles; los mensajes enviados desde un dispositivo no compatible no llegan al CRM.
  - Para **iniciar** una conversación desde la API hacen falta **plantillas** aprobadas.
  - La documentación consultada no dice si **México** está o no habilitado: hay que confirmarlo con Meta o el proveedor.
- **Precios (Meta, desde julio de 2025):** se cobra por mensaje entregado del negocio al cliente; los mensajes del cliente al negocio
  no cuestan. Las plantillas (marketing, utilidad, autenticación) cuestan según el país del cliente. Cada número tiene
  **1,000 mensajes de servicio gratis al mes** y los de servicio se cobran desde el 1 de octubre de 2026. México tiene tarifa propia
  y la de marketing sube el 1 de octubre de 2026. Se puede facturar en USD o en MXN (la moneda se fija al crear la cuenta de pagos).
- **Ventana de 24 horas:** cuando el cliente escribe, el negocio puede responder libremente 24 horas; fuera de eso, solo con plantilla.

Fuentes: [360dialog — WhatsApp Coexistence](https://docs.360dialog.com/docs/hub/embedded-signup/whatsapp-coexistence) ·
[Meta — Pricing on the WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)

---

## A) Lo que tú verificas (5 a 10 minutos)

Abre la app de WhatsApp Business en el teléfono del negocio y el **Administrador de WhatsApp / Meta Business Suite** y contesta:

1. **¿Qué tipo de palomita es?** Toca el nombre del negocio en su perfil.
   - a) Insignia **verde** de "cuenta oficial de empresa" (la da Meta, no se compra) → **no es compatible con coexistencia**.
   - b) Insignia **azul de Meta Verified** (de pago) → compatible.
   - c) No sabes → manda captura del perfil.
2. **¿Usan WhatsApp Web, WhatsApp para Windows o la app de escritorio?** (Windows **no** es compatible con coexistencia.)
   Dime cuál usan exactamente y quién la usa.
3. **¿Cuántos teléfonos/dispositivos tienen vinculados hoy?**
4. **¿El número está en un Portafolio comercial de Meta (Meta Business Suite) y el negocio está verificado ahí?**
   Dime quién es el administrador y si tienes acceso.
5. **¿Alguien ya conectó ese número a un proveedor de chatbots o a la API?** (Si es así, hay que saber con quién.)
6. **¿Cada cuánto abren la app en el teléfono?** (Debe abrirse al menos cada 13 días.)
7. **¿Tienen método de pago configurado en Meta?** ¿En qué moneda (USD o MXN)?
8. **¿Cuántas conversaciones nuevas al día y cuántos mensajes al día calculan?** (En temporada alta y normal.)
9. **¿Qué teléfono se usaría para pruebas?** (Un número distinto al del negocio, de alguien del equipo.)

> No editar el perfil del negocio, el nombre ni la verificación mientras se decide: puede afectar la elegibilidad.

## B) Preguntas para el cliente

**Operación**
1. ¿Quién atiende WhatsApp hoy y en qué horario? ¿Cuál es el horario de atención que debe anunciar el bot?
2. ¿Qué hacen hoy cuando escribe alguien de madrugada o en fin de semana?
3. ¿Qué preguntas se repiten más? (Pídele 10 ejemplos reales; sirven para las respuestas determinadas.)
4. ¿Qué **nunca** debe contestar el bot? (Pagos especiales, quejas, cambios de reserva, servicios a la medida, descuentos…)
5. ¿Quién debe recibir el aviso cuando el bot pasa la conversación a una persona? ¿Por Telegram, por el CRM o por ambos?
6. ¿Idiomas? ¿Español e inglés siempre, o solo cuando el cliente escribe en ese idioma?
7. ¿Tono? (Formal, cercano, con o sin emojis.) ¿Con qué nombre se presenta el bot? ¿Debe decir que es un asistente automático?

**Mensajes automáticos** (cada uno se podrá encender o apagar en Configuración)
8. ¿Cuáles quiere? Confirmación de reserva, recordatorio 24 horas antes, datos de recogida (conductor, vehículo, punto),
   petición de reseña, aviso de cotización respondida, enlace del voucher, enlace de estado.
9. ¿A qué hora puede mandar recordatorios? (Para no escribir de madrugada.)
10. ¿Se manda el **enlace del voucher** y el de **estado** por WhatsApp? (Ya los genera el CRM; el equipo hoy los copia a mano.)

**Consentimiento y privacidad**
11. ¿Se acepta agregar en el formulario de reserva una casilla "Acepto recibir mensajes por WhatsApp sobre mi reserva"?
    (Meta lo pide para mensajes iniciados por el negocio.)
12. ¿Cuánto tiempo se guardan las conversaciones? ¿Quién puede leerlas?
13. ¿Se guardan **fotos, audios y documentos** que manden los clientes? (Eso requiere activar R2 en Cloudflare.)

**Presupuesto**
14. ¿Cuánto están dispuestos a gastar al mes? Hay tres costos: Meta (por plantillas), Cloudflare Workers Paid (aprox. US$5 al mes) y
    el modelo de IA del bot (depende de la cantidad de conversaciones).
15. ¿Prefieren pagar a Meta directamente o a través de un proveedor (con comisión pero más soporte)?

## C) Decisiones con recomendación (di "de acuerdo" o cámbialas)

| # | Tema | Recomendación | Por qué |
|---|---|---|---|
| 1 | Número | Si la palomita es **verde (cuenta oficial)** o usan **Windows**: **número nuevo dedicado al CRM** para el bot y los avisos, y el número actual sigue como línea humana. Si es azul o sin insignia y no usan Windows: **coexistencia** | Evita perder la verificación y que se desvinculen los equipos de oficina |
| 2 | Conexión | **API de Meta directa**, sin intermediario, si el número es nuevo; con intermediario solo si se necesita soporte | Menos costo y menos piezas |
| 3 | Dónde vive | Dentro de la API del CRM (webhook con firma), igual que Telegram | Una sola base y un solo plan |
| 4 | Bandeja | Bandeja en el CRM con permisos `mensajes.ver` y `mensajes.enviar` | Hasta 3 personas a la vez |
| 5 | Bot | Respuestas determinadas editables + herramientas; **IA solo para entender** y redactar dentro de límites | No inventa precios ni promesas |
| 6 | Traspaso | El bot se pausa al responder una persona y se reactiva con botón o tras X horas sin actividad | Evita que el bot pise al humano |
| 7 | Pruebas | Primero solo con tu número de pruebas; abrir a clientes al final | Seguro ante errores |
| 8 | Plan de Cloudflare | **Workers Paid** antes de abrir WhatsApp | La bandeja y el bot acercan el tope de 100,000 peticiones al día y de 10 ms de CPU |
| 9 | Orden de construcción | 7.0 trámites → 7.1 canal base → 7.2 bandeja → 7.3 avisos automáticos → 7.4 bot → 7.5 métricas | Cada paso se prueba solo |

## Qué hago en cuanto me contestes

1. Reviso con la documentación vigente si **México** admite coexistencia y si tu tipo de cuenta es compatible.
2. Cierro el diseño final y lo dejo en `docs/WHATSAPP.md` (tablas `conversacion` y `mensaje`, webhook, permisos, ajustes en
   Configuración, plantillas a redactar y aprobar).
3. Te doy la **7.0** (qué trámites hacer ya, porque la aprobación de plantillas tarda) y después el código de la **7.1**.
