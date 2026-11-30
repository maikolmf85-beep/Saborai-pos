# Landing aislada de Saborai POS

Esta carpeta es una aplicación estática Vite/React destinada al Preview del proyecto Vercel independiente `saborai-landing-isolated-preview`. Su directorio raíz de Vercel debe permanecer en `landing/`.

## Integración de formularios

- El formulario de contratación envía JSON a `https://pos.saborai.site/api/auth/register`; únicamente tras una respuesta exitosa redirige al enlace TiloPay del plan elegido.
- El formulario de demo envía el correo a `https://pos.saborai.site/api/demo/register` y abre la demo de `https://pos.saborai.site?demo=true` solo si la API responde exitosamente.
- Los formularios envían datos a las APIs del POS y pueden crear registros o iniciar el flujo de pago cuando se usan en un Preview real. Las pruebas locales de este cambio usan fetch simulado y un servidor HTTP local; no envían datos al POS ni siguen enlaces de pago.
- Las funciones backend `/api/auth/register` y `/api/demo/register` siguen siendo las del proyecto POS raíz; no se copian ni se reescriben en `landing/`.
- El backend raíz incluye el origen exacto `https://saborai-landing-isolated-preview.vercel.app` en su allowlist por defecto. `ALLOWED_ORIGINS`, cuando está definido, reemplaza la lista por defecto completa; hay que confirmar su valor en el entorno objetivo antes de saber si el origen queda autorizado allí. Este trabajo no cambia esa variable.
- `git.deploymentEnabled: false` impide que pushes al repositorio disparen builds automáticos en este proyecto. El Preview se crea manualmente; la política del proyecto también debe impedir despliegues `production`.

## Marca

Los archivos solicitados con nombre exacto `NewFaviconapp.png` y `Newisotipoparaapp.png` no estaban disponibles en el workspace al preparar esta rama. Se usan como alternativa los assets actuales de marca `NewFavicon.png` y `NewIsotipoprincipal.png`; reemplazarlos por los archivos exactos cuando estén disponibles.
