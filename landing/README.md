# Landing aislada de Saborai POS

Esta carpeta es una aplicación estática Vite/React destinada al Preview del proyecto Vercel independiente `saborai-landing-isolated-preview`. Su directorio raíz de Vercel debe permanecer en `landing/`.

## Integración de formularios

- El formulario de contratación envía JSON a `https://pos.saborai.site/api/auth/register`; tras una respuesta exitosa muestra la confirmación y acceso para iniciar sesión. El alta crea una prueba de 14 días y no redirige a TiloPay ni procesa un pago inmediato.
- El formulario de demo envía el correo a `https://pos.saborai.site/api/demo/register` y abre la demo de `https://pos.saborai.site?demo=true` solo si la API responde exitosamente.
- En `saborai.site` los formularios usan las APIs del POS. En otros hosts, incluido Vercel Preview, el cliente bloquea las llamadas si el destino sería `pos.saborai.site`; para probar altas desde Preview, configura `VITE_POS_API_ORIGIN` con un backend de staging. El alta directa no configura cobros recurrentes. Las pruebas locales usan fetch simulado y no envían datos al POS ni siguen enlaces de pago.
- Las funciones backend `/api/auth/register` y `/api/demo/register` siguen siendo las del proyecto POS raíz; no se copian ni se reescriben en `landing/`.
- El backend raíz incluye el origen exacto `https://saborai-landing-isolated-preview.vercel.app` en su allowlist por defecto. `ALLOWED_ORIGINS`, cuando está definido, reemplaza la lista por defecto completa; hay que confirmar su valor en el entorno objetivo antes de saber si el origen queda autorizado allí. Este trabajo no cambia esa variable.
- `git.deploymentEnabled: false` impide que pushes al repositorio disparen builds automáticos en este proyecto. El Preview se crea manualmente; la política del proyecto también debe impedir despliegues `production`.

## Marca

Los archivos solicitados con nombre exacto `NewFaviconapp.png` y `Newisotipoparaapp.png` no estaban disponibles en el workspace al preparar esta rama. Se usan como alternativa los assets actuales de marca `NewFavicon.png` y `NewIsotipoprincipal.png`; reemplazarlos por los archivos exactos cuando estén disponibles.
