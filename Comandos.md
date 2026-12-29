# Recompilar y desplegar el panel:

```
cd panel
$env:PUBLIC_API_URL = "https://crm-api.luxurytransfersriviera.com.mx"
npm run build
npx wrangler pages deploy dist --project-name crm-panel --branch production --commit-dirty=true
Remove-Item Env:PUBLIC_API_URL

```
o

```
npm run build
npx wrangler pages deploy dist --project-name crm-panel --branch production --commit-dirty=true

```
# Regenerar Contraseña:

```
npm run create-admin -- "Christopher Arturo" tucorreo@ejemplo.com admin
npx wrangler d1 execute crm-db --remote --file=crear-usuario.sql
Remove-Item crear-usuario.sql
npx wrangler deploy

```
# Recompilar y desplegar el api:

```
cd api
npm run db:migrate:local
npm run db:migrate:remote
npx wrangler deploy

```
# Ver los logs de la api

Desde api, deja corriendo:

```
npx wrangler tail crm-api --format pretty

```
# Para aplicar cambios a las anclas

```
cd api
npm run db:migrate:local ; npm run db:migrate:remote
node scripts/sync-anclas.mjs src\data\zoneAnchors.json
npx wrangler d1 execute crm-db --remote --file=anclas.sql
Remove-Item anclas.sql
npx wrangler deploy

```
Después, para el histórico, usa la simulación primero (node scripts/import-sheet.mjs ..\hoja.tsv --dry-run)

# Probar una consulta

```
(Invoke-RestMethod "http://localhost:8787/consulta?q=nombre-de-un-cliente" -Headers $h).reservas | Format-Table codigo, estado_texto, fecha_servicio, cliente_nombre

Invoke-RestMethod "http://localhost:8787/consulta?codigo=LTR-XXXXXX" -Headers $h


(Invoke-RestMethod "http://localhost:8787/productos/catalogo?moneda=MXN" -Headers $h).categorias | ForEach-Object { $_.productos } | Format-Table codigo, precio, restringido_edad

Invoke-RestMethod "http://localhost:8787/cupones/validar" -Headers $h | Format-List *

$h = @{
    "Authorization" = "Bearer 8565e7e837c2f32b85f30587acdf233cf4a86a337dfe6e77c970c31b4f6fa4b6"
    "Content-Type"  = "application/json"
}

$b = @{ codigo = "LTR-PRUEBA1327"; nombre = "García López"; email = "christopherpolanco402@gmail.com"; esVenta = $true; tipoViaje = "ONE WAY"; vehiculo = "CLASSIC SEDAN"; origen = "Aeropuerto Cancun"; destino = "Akumal"; fecha = $hoy; hora = "7:35 PM"; pasajeros = 2; precio = '$106 USD'; precioTotal = '$106 USD'; pago = "Cash on Arrival"; idioma = "es" }
```

# Subir cambios de correos

```
cd api
npx wrangler r2 bucket create crm-vouchers
npx wrangler secret put RESEND_API_KEY
npm run db:migrate:remote
npx wrangler deploy
cd ..\panel
npm run build
npx wrangler pages deploy dist --project-name crm-panel --branch production --commit-dirty=true


npx wrangler secret put RESEND_API_KEY
```
$pdf = [Convert]::ToBase64String([IO.File]::ReadAllBytes(""C:\Users\chris\Downloads\Voucher-LTR-YSPHPC.pdf""))