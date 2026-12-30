# Reset de datos y administrador inicial

Borra los datos operativos, los choferes y unidades, y **todos los usuarios** de la base **remota**. Conserva catálogos, cupones, productos, configuración y grupos de Telegram.

Entre los pasos 2 y 3 nadie puede entrar al CRM. Hazlo seguido y en un momento sin reservas: si el sitio registra una durante el reset, se borra o queda mezclada con los datos nuevos.

Todos los comandos son de PowerShell. Usa **la misma ventana** de principio a fin, desde la carpeta `api`:

```powershell
cd C:\Users\chris\Desktop\LuxuryTransfersRiviera\Luxury-CRM\api
```

## 1. Respaldo completo, fuera del repositorio

```powershell
$carpeta = "$env:USERPROFILE\Respaldos-CRM"
New-Item -ItemType Directory -Force $carpeta | Out-Null
$respaldo = "$carpeta\crm-db-$(Get-Date -Format 'yyyyMMdd-HHmmss').sql"
npx wrangler d1 export crm-db --remote --output="$respaldo"
```

Comprueba que el archivo tiene contenido. El segundo comando debe mostrar un número mayor que 0:

```powershell
Get-Item $respaldo | Select-Object FullName, Length
(Select-String -Path $respaldo -Pattern '^INSERT INTO').Count
```

Anota el marcador de Time Travel. Es la forma más rápida de volver atrás:

```powershell
npx wrangler d1 time-travel info crm-db
```

Comprueba que existe la tabla `reembolso_stripe` (migración 0034). Debe devolver `1`; si devuelve `0`, **no sigas**: aplica antes las migraciones pendientes.

```powershell
npx wrangler d1 execute crm-db --remote --command "SELECT COUNT(*) AS existe FROM sqlite_master WHERE type = 'table' AND name = 'reembolso_stripe'"
```

Cuenta los catálogos y **guarda el resultado** para compararlo en el paso 5:

```powershell
$conteo = "SELECT (SELECT COUNT(*) FROM zona) AS zona, (SELECT COUNT(*) FROM vehiculo) AS vehiculo, (SELECT COUNT(*) FROM ancla) AS ancla, (SELECT COUNT(*) FROM cupon) AS cupon, (SELECT COUNT(*) FROM cupon_regla) AS cupon_regla, (SELECT COUNT(*) FROM producto_categoria) AS producto_categoria, (SELECT COUNT(*) FROM producto) AS producto, (SELECT COUNT(*) FROM configuracion) AS configuracion, (SELECT COUNT(*) FROM telegram_grupo) AS telegram_grupo, (SELECT COUNT(*) FROM telegram_tema) AS telegram_tema, (SELECT COUNT(*) FROM d1_migrations) AS migraciones"
npx wrangler d1 execute crm-db --remote --command $conteo
```

**No continúes si algo de este paso falló.**

## 2. Ejecutar el reset

```powershell
npx wrangler d1 execute crm-db --remote --file=scripts/reset-datos.sql
```

Si da error, no pases al paso 3: revisa el mensaje y, si hace falta, usa «Volver atrás».

## 3. Crear al superadministrador

Requiere las migraciones hasta la 0032.

```powershell
node scripts/create-admin.mjs
```

Pide nombre y correo, y muestra la contraseña provisional **una sola vez**. Guárdala en tu gestor de contraseñas. No lo ejecutes con `Start-Transcript` activo, porque la consola quedaría grabada en un archivo.

```powershell
npx wrangler d1 execute crm-db --remote --file=scripts/salida/crear-admin.sql
Remove-Item scripts/salida/crear-admin.sql
```

La contraseña provisional vence a los 3 días. Si la pierdes o vence, repite este paso con el mismo correo: genera otra y cierra las sesiones abiertas.

Errores posibles al aplicar el archivo (en los dos casos no se cambia nada):

- `UNIQUE constraint failed: usuario.rol`: ya hay un superadministrador con otro correo.
- `NOT NULL constraint failed: usuario_permiso.usuario_id`: ese correo es de un administrador o de un agente.

## 4. Verificar el inicio de sesión

1. Abre https://crm.luxurytransfersriviera.com.mx/login en una ventana privada.
2. Entra con el correo y la contraseña provisional. Debe llevarte a «Mi cuenta» y pedir una nueva.
3. Cámbiala, cierra sesión y entra con la nueva.
4. Vuelve a vincular tu Telegram en Mi cuenta → Telegram. Los grupos siguen autorizados.

## 5. Verificar los datos

**Catálogos:** repite el conteo. Los números deben ser **idénticos** a los del paso 1.

```powershell
npx wrangler d1 execute crm-db --remote --command $conteo
```

**Datos borrados:** todo debe salir en `0`, salvo `usuarios`, que debe ser `1`. Si entró una reserva nueva del sitio después del reset, es normal verla aquí.

```powershell
npx wrangler d1 execute crm-db --remote --command "SELECT (SELECT COUNT(*) FROM reserva) AS reservas, (SELECT COUNT(*) FROM reserva_grupo) AS grupos, (SELECT COUNT(*) FROM pago) AS pagos, (SELECT COUNT(*) FROM reembolso) AS reembolsos, (SELECT COUNT(*) FROM cliente) AS clientes, (SELECT COUNT(*) FROM notificacion) AS notificaciones, (SELECT COUNT(*) FROM chofer) AS choferes, (SELECT COUNT(*) FROM unidad) AS unidades, (SELECT COUNT(*) FROM usuario) AS usuarios"
```

**Referencias:** no debe devolver filas.

```powershell
npx wrangler d1 execute crm-db --remote --command "PRAGMA foreign_key_check"
```

## Volver atrás

### Opción A: Time Travel (recomendada)

Devuelve la base completa al momento del marcador que anotaste en el paso 1. **Se pierde todo lo registrado después**, incluidas las reservas nuevas. Cloudflare guarda el historial un tiempo limitado (7 días en el plan gratuito, 30 en el de pago).

```powershell
npx wrangler d1 time-travel restore crm-db --bookmark=PEGA_AQUI_EL_MARCADOR
```

### Opción B: desde el archivo de respaldo

Úsala si Time Travel ya no alcanza. El archivo también crea las tablas, así que **no se puede ejecutar sobre `crm-db`**: se carga en una base nueva y vacía.

```powershell
npx wrangler d1 create crm-db-restaurada
npx wrangler d1 execute crm-db-restaurada --remote --file="$respaldo"
```

Si abriste otra ventana, `$respaldo` estará vacío: escribe la ruta completa del archivo.

Después, en `wrangler.toml`, cambia `database_name` y `database_id` por los de la base nueva y despliega la API con `npx wrangler deploy`. No borres la base anterior hasta comprobar que todo funciona.

## Modo de operación (migración 0031)

El superadministrador puede limpiar los datos operativos desde el panel, en **Mantenimiento**, sin borrar usuarios. Solo funciona en modo `pruebas`; al pasar a `produccion` queda bloqueado y desde el panel no se puede revertir.

Este bloqueo **no protege** de `reset-datos.sql`: ejecutado con wrangler, borra en cualquier modo.

Para consultar el modo:

```powershell
npx wrangler d1 execute crm-db --remote --command "SELECT valor, updated_at FROM configuracion WHERE clave = 'sistema.modo'"
```

Para volver a `pruebas`:

```powershell
npx wrangler d1 execute crm-db --remote --command "UPDATE configuracion SET valor = 'pruebas', actualizado_por = NULL, updated_at = datetime('now') WHERE clave = 'sistema.modo'"
```

Úsalo solo si se pasó a producción por error y **todavía no hay reservas, pagos ni clientes reales**. Con datos reales no lo hagas: la limpieza los borraría a todos, sin distinguirlos de los de prueba. Este cambio no queda en Actividad; anótalo aparte y vuelve a pasar a producción desde el panel en cuanto termines.

## Qué cambia aunque no se borre

- **Cupones con límite de usos:** los usos se cuentan a partir de las reservas, así que vuelven a empezar en 0.
- **Números internos:** `reserva`, `pago`, `reembolso`, `reembolso_stripe` y `notificacion` siguen su numeración, para no repetir claves ya enviadas a Stripe y Resend.
- **Stripe:** el reset no cancela ni devuelve cobros. Lo hecho en Stripe sigue allí.
