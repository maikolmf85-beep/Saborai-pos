# Landing aislada de Saborai POS

Esta carpeta es una aplicación estática Vite/React destinada al Preview del proyecto Vercel independiente `saborai-landing-isolated-preview`. Su directorio raíz de Vercel debe permanecer en `landing/`.

## Aislamiento

- Aquí no hay API, registro, almacenamiento de leads, servicio de correo, configuración de Supabase ni checkout de TiloPay.
- El modal de planes informa que la contratación está desactivada en Preview; no pide datos personales ni ejecuta solicitudes de red.
- El botón de demo abre `https://pos.saborai.site?demo=true`, donde vive la demo existente. Esta landing no registra correo.
- `/privacy-policy` y `/terms-of-service` se sirven desde la app estática. Las funciones `/api/auth/register` y `/api/demo/register` permanecen en el proyecto POS de raíz y no se copian ni se reescriben aquí.
- El helper CORS del backend raíz no autoriza por defecto orígenes `*.vercel.app`; este Preview no debe llamar directamente a las APIs de POS.
- `git.deploymentEnabled: false` impide que pushes al repositorio disparen builds automáticos en este proyecto. El Preview se crea manualmente; la política del proyecto también debe impedir despliegues `production`.

## Marca

Los archivos solicitados con nombre exacto `NewFaviconapp.png` y `Newisotipoparaapp.png` no estaban disponibles en el workspace al preparar esta rama. Se usan como alternativa los assets actuales de marca `NewFavicon.png` y `NewIsotipoprincipal.png`; reemplazarlos por los archivos exactos cuando estén disponibles.
