# Luxury Transfers CRM — reglas del proyecto

## Idioma y estilo
- Responde y comenta el código en español. Código claro, sin abstracciones innecesarias.
- Cambios mínimos y enfocados: no refactorices ni toques archivos que la tarea no menciona.

## Estructura
- `api/`: Hono sobre Cloudflare Workers + D1 (base "crm-db"). Rutas en `api/src/routes/`, lógica de dinero en `api/src/lib/pagos.ts` y `api/src/lib/reembolsos.ts`.
- `panel/`: Astro en Cloudflare Pages. Componentes en `panel/src/components/`, módulo compartido de traslados en `panel/src/lib/traslado.ts`.
- Cada reserva pertenece a un grupo (`reserva_grupo`); cada traslado es una fila de `reserva`. Los pagos se registran por grupo (`pago.grupo_id`).

## Seguridad (obligatorio)
- Nunca escribas claves, tokens ni secretos en archivos, commits ni respuestas. Solo nombres de variables.
- No leas ni modifiques `.dev.vars` ni archivos `.env`.
- No ejecutes `wrangler deploy`, `wrangler d1 migrations apply --remote`, `wrangler d1 execute --remote` ni nada que toque producción. Eso lo ejecuta la persona después de revisar.
- Las migraciones nuevas se crean como archivo en `api/migrations/` pero NO se aplican; se avisa y se espera.

## Reglas de negocio
- Los permisos y bloqueos se validan siempre en la API. La pantalla solo los explica.
- Todo reembolso y todo cálculo de dinero pasa por `lib/pagos.ts` y `lib/reembolsos.ts`. No dupliques esa lógica.
- Todo cambio sensible deja registro en `reserva_evento` con quién, qué y el motivo.
- Las monedas son USD, MXN y CAD. Nunca mezcles montos de distinta moneda sin conversión explícita.

## Antes de dar algo por terminado
- Antes de terminar cualquier fase, corre las pruebas de `api/pruebas/` con `npm test` (desde `api/`; sin red ni secretos). Todas deben pasar.
- Revisa que el panel compile (`npm run build` o `npm run dev` sin errores) y que la API pase el chequeo de tipos.
- Entrega un resumen: archivos tocados, qué cambió en cada uno y cómo probarlo.