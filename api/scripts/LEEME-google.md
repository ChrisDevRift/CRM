# Acceso con Google

Es opcional. Cada persona lo activa en **Mi cuenta**, con la cuenta de Google que tiene el mismo correo que su usuario del CRM. La contraseña sigue funcionando siempre, y con Google nunca se crean usuarios.

Mientras falte el id de cliente o el secreto, la función está deshabilitada y el botón no aparece.

## Variables

| Variable | Qué es | Producción | Desarrollo |
|---|---|---|---|
| `GOOGLE_CLIENT_ID` | Id de cliente OAuth. No es secreto. | `[vars]` de `wrangler.toml` | `.dev.vars` |
| `GOOGLE_CLIENT_SECRET` | Secreto del cliente OAuth. | `wrangler secret put` | `.dev.vars` |
| `GOOGLE_REDIRECT_URI` | Dirección de regreso. Opcional. | No se define | `.dev.vars` |
| `CORS_ORIGIN` | Ya existe. Su **primer** origen es el panel al que se regresa. | Ya está en `wrangler.toml` | `.dev.vars` |

El secreto nunca va en `wrangler.toml`, en un commit ni en un chat.

## 1. Crear el cliente en Google

En [Google Cloud Console](https://console.cloud.google.com/), con un proyecto propio del CRM:

1. Configura la **pantalla de consentimiento** (Google Auth Platform):
   - Tipo **Externo**, salvo que todos los usuarios sean de tu Google Workspace; en ese caso, **Interno**.
   - Permisos: solo `openid`, `email` y `profile`.
   - Si es Externo, publícala. En modo de prueba solo entran las cuentas que agregues como usuarios de prueba.
2. En **Clientes**, crea uno de tipo **Aplicación web** para producción, con esta URI de redireccionamiento autorizada, exacta:

   ```
   https://crm-api.luxurytransfersriviera.com.mx/auth/google/callback
   ```

3. Crea **otro** cliente para desarrollo, para no usar el secreto de producción en tu equipo, con esta URI:

   ```
   http://localhost:8787/auth/google/callback
   ```

No hace falta llenar «Orígenes autorizados de JavaScript».

## 2. Desarrollo local

Agrega a `api/.dev.vars`, con los datos del cliente de desarrollo:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`, con `http://localhost:8787/auth/google/callback`

La última es necesaria porque `wrangler dev` hace creer a la API que está en su dominio de producción. Si tu API local usa otro puerto, cámbialo aquí y en Google.

Aplica las migraciones a la base local y arranca, desde `api/`:

```powershell
npm run db:migrate:local
npm run dev
```

Abre el panel con `localhost`, no con `127.0.0.1`: para el navegador son sitios distintos y la cookie no llegaría.

## 3. Producción

Desde `api/`, en este orden:

1. Aplica las migraciones. La 0032 va **antes** que la API: sin ella falla la carga de la sesión.

   ```powershell
   npm run db:migrate:remote
   ```

2. Escribe el id de cliente en `GOOGLE_CLIENT_ID`, en `wrangler.toml`.
3. Guarda el secreto. El comando lo pide y no lo muestra:

   ```powershell
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

4. Publica la API y después el panel.

Para comprobarlo, abre `https://crm-api.luxurytransfersriviera.com.mx/auth/google/config`: debe decir `{"habilitado":true}`.

## Apagarlo

Deja `GOOGLE_CLIENT_ID = ""` en `wrangler.toml` y publica la API. Desaparece el botón y todos entran con su contraseña. Los vínculos se conservan por si lo vuelves a encender.

## Qué desactiva el acceso de una persona

- Ella misma, en **Mi cuenta**, con su contraseña.
- Un administrador, en la ficha del usuario. A un administrador solo se lo quita el superadministrador. Esto **no cierra** las sesiones abiertas.
- Restablecer su contraseña (también con `npm run create-admin`) o cambiar su correo. Ambas cosas sí cierran sus sesiones.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| Google muestra `redirect_uri_mismatch` | La URI registrada no es idéntica a la que usa la API |
| «No se pudo entrar con Google» | Id o secreto equivocados. `npx wrangler tail` muestra la causa en la línea `google:` |
| «El intento con Google venció» | Pasaron más de 10 minutos, se recargó la página de regreso o el navegador bloquea cookies |
| «Esta cuenta de Google no está activada…» | La causa exacta está en **Actividad**, en el motivo del intento fallido |
