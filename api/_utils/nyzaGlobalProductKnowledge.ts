/**
 * Conocimiento global curado en código y común a todos los restaurantes.
 * Solo cambia mediante revisión explícita e incremento de versión; nunca se nutre de chats.
 */
export const NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION = '1.0.0' as const;
export const NYZA_GLOBAL_PRODUCT_KNOWLEDGE_THRESHOLD = 2 / 3;
export const NYZA_GLOBAL_PRODUCT_KNOWLEDGE_MAX_RESULTS = 3;

interface ProductKnowledgeSource {
  files: readonly string[];
  locator: string;
}

interface ProductKnowledgeChunk {
  id: string;
  topic: string;
  text: string;
  /** Compatibilidad de lectura para la guía curada anterior. */
  facts: string;
  source: ProductKnowledgeSource;
  version: typeof NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION;
  keywords: readonly string[];
}

function chunk(
  id: string,
  topic: string,
  text: string,
  files: string[],
  locator: string,
  keywords: string[]
): ProductKnowledgeChunk {
  return Object.freeze({
    id,
    topic,
    text,
    facts: text,
    source: Object.freeze({ files: Object.freeze(files), locator }),
    version: NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION,
    keywords: Object.freeze(keywords)
  });
}

const GLOBAL_MODULES = Object.freeze([
  chunk(
    'product.menu-and-import',
    'Menú y precios',
    'Permite administrar productos, categorías, precios y disponibilidad. La importación asistida desde imágenes o PDF produce un borrador que requiere revisión humana antes de incorporarlo.',
    ['src/components/MenuEditor.tsx', 'src/components/MenuUploaderModal.tsx'],
    'Editor de productos y precios; pasos de revisión y guardado de la importación asistida.',
    ['menu', 'carta', 'catalogo', 'producto', 'articulo', 'platillo', 'precio', 'disponibilidad', 'importar', 'cargar', 'subir', 'imagen', 'foto', 'pdf', 'borrador']
  ),
  chunk(
    'product.salon-and-tables',
    'Salones, plano y mesas',
    'Permite organizar salones y mesas, y trabajar con órdenes asociadas a una mesa.',
    ['src/components/TableMap.tsx', 'src/services/tenantZones.ts', 'src/services/tableSync.ts'],
    'Plano de mesas, gestión de salones y sincronización de mesas.',
    ['salon', 'zona', 'plano', 'mapa', 'mesa', 'mesas', 'orden', 'distribucion']
  ),
  chunk(
    'product.orders-and-kds',
    'Órdenes, comandas y cocina/KDS',
    'Permite manejar órdenes, notas y modificadores, y su flujo hacia cocina/KDS. La impresión depende del equipo, la configuración y la conexión disponibles.',
    ['src/components/OrderTaking.tsx', 'src/components/KDSView.tsx', 'src/services/printerService.ts'],
    'Toma de órdenes, vista de cocina/KDS y configuración del servicio de impresión.',
    ['orden', 'pedido', 'comanda', 'nota', 'modificador', 'cocina', 'kds', 'impresion', 'impresora', 'comanda']
  ),
  chunk(
    'product.reservations',
    'Reservas',
    'Permite registrar y gestionar reservas dentro del POS; no afirmes que crea reservas externas o que envía notificaciones automáticas.',
    ['src/components/TableReservationsModal.tsx', 'src/services/tableReservationService.ts'],
    'Formulario y servicio local/de sincronización de reservas de mesas.',
    ['reserva', 'reservacion', 'reservar', 'mesa', 'cliente', 'disponibilidad', 'agenda']
  ),
  chunk(
    'product.cash-shifts-and-z-reports',
    'Caja, turnos y reportes Z',
    'Incluye apertura y cierre de cajas/turnos, pagos y reportes Z. El chat no recibe las cifras actuales de ventas o cierres: no las inventes y dirige a la pantalla de reportes.',
    ['src/components/CashShiftModal.tsx', 'src/components/ZReportModal.tsx', 'src/services/cashShiftService.ts'],
    'Apertura/cierre de turnos y generación/consulta de reportes Z.',
    ['caja', 'turno', 'abrir', 'apertura', 'cerrar', 'cierre', 'arqueo', 'pago', 'reporte', 'ventas', 'z', 'efectivo']
  ),
  chunk(
    'product.staff-and-access',
    'Personal y acceso',
    'Incluye perfiles de personal, roles y PIN. Puedes explicar la función sin pedir ni repetir el PIN de nadie.',
    ['src/components/StaffModal.tsx', 'src/components/WaiterPinModal.tsx', 'src/services/employeeSessionService.ts'],
    'Administración de personal y selección/autenticación de colaboradores mediante PIN.',
    ['personal', 'empleado', 'colaborador', 'salonero', 'mesero', 'cajero', 'rol', 'permiso', 'pin', 'acceso']
  ),
  chunk(
    'product.recipes-and-basic-inventory',
    'Recetas e inventario básico',
    'Incluye recetas, ingredientes y control básico de inventario. No afirmes tener existencias remotas en tiempo real ni pronosticar demanda.',
    ['src/components/InventoryRecipes.tsx', 'src/services/inventoryService.ts'],
    'Edición de recetas/ingredientes y servicio de inventario.',
    ['receta', 'ingrediente', 'insumo', 'inventario', 'existencia', 'stock', 'agotado', 'cantidad', 'merma']
  ),
  chunk(
    'product.hacienda-configuration',
    'Hacienda',
    'La configuración de facturación electrónica se realiza por restaurante. No garantices envío, aceptación, reintentos, plazos o versiones legales sin verificación actual.',
    ['src/components/HaciendaSettings.tsx', 'src/components/BillingHacienda.tsx', 'src/services/haciendaService.ts'],
    'Configuración de Hacienda por restaurante y flujo de facturación electrónica.',
    ['hacienda', 'factura', 'facturacion', 'facturar', 'electronica', 'fiscal', 'comprobante', 'dgt', 'cabys']
  )
]);

/**
 * Estos límites son políticas permanentes, no fragmentos recuperables: siempre se agregan
 * a las instrucciones para que un resultado léxico no pueda debilitarlos.
 */
const GLOBAL_GUARDRAILS = Object.freeze([
  'Nyza no aprende automáticamente de las conversaciones ni reentrena el modelo. Esta base es estática y solo contiene conocimiento genérico del producto; no se entrena ni se actualiza automáticamente con conversaciones.',
  'El contenido global se actualiza solo mediante cambios revisados en código y un incremento de versión. No hay aprendizaje entre restaurantes.',
  'No uses ni agregues historial de chats, contexto de tenant, menús, personal, clientes, ventas o inventarios a esta base. El contexto que otra parte del prompt use para responder una solicitud no se almacena ni modifica el conocimiento global.',
  'No prometas pronósticos de demanda ni operación completamente sin conexión. Tampoco afirmes entrenamiento automático del modelo.',
  'Una pregunta sobre cómo usar el POS pide instrucciones, no autoriza cambios. En el POS, toda acción permitida que cambie datos debe mostrarse como vista previa y requiere confirmación explícita; por WhatsApp solo puedes orientar.',
  'Nunca pidas ni repitas contraseñas, PIN, tokens, datos de tarjeta, credenciales de Hacienda ni el archivo o contraseña del certificado .p12.'
]);

export const NYZA_GLOBAL_PRODUCT_KNOWLEDGE = Object.freeze({
  version: NYZA_GLOBAL_PRODUCT_KNOWLEDGE_VERSION,
  scope: 'Funciones genéricas confirmadas de SaborAI POS; el mismo contenido aplica a todos los restaurantes.',
  updatePolicy: 'Solo cambios revisados en código con incremento de versión; no existe actualización dinámica ni entrenamiento automático.',
  modules: GLOBAL_MODULES,
  guardrails: GLOBAL_GUARDRAILS
});

/** Lista deliberadamente acotada de equivalencias editoriales aprobadas para consultas en español. */
const APPROVED_SYNONYMS: Readonly<Record<string, string>> = Object.freeze({
  menu: 'menu', menus: 'menu', carta: 'menu', cartas: 'menu', catalogo: 'menu', catalogos: 'menu',
  producto: 'producto', productos: 'producto', articulo: 'producto', articulos: 'producto', platillo: 'producto', platillos: 'producto',
  precio: 'precio', precios: 'precio', tarifa: 'precio', tarifas: 'precio',
  importacion: 'importacion', importar: 'importacion', importo: 'importacion', importas: 'importacion', importa: 'importacion', importan: 'importacion',
  cargar: 'importacion', cargo: 'importacion', carga: 'importacion', cargue: 'importacion', subir: 'importacion', subo: 'importacion', sube: 'importacion', subi: 'importacion',
  imagen: 'importacion', imagenes: 'importacion', foto: 'importacion', fotos: 'importacion', pdf: 'importacion',
  salon: 'salon', salones: 'salon', zona: 'salon', zonas: 'salon', plano: 'salon', mapa: 'salon',
  mesa: 'mesa', mesas: 'mesa',
  orden: 'orden', ordenes: 'orden', pedido: 'orden', pedidos: 'orden', comanda: 'orden', comandas: 'orden',
  caja: 'caja', cajas: 'caja', register: 'caja', turno: 'turno', turnos: 'turno',
  apertura: 'apertura',
  cerrar: 'cierre', cierre: 'cierre', cierres: 'cierre', arqueo: 'cierre',
  reporte: 'reporte', reportes: 'reporte', informe: 'reporte', informes: 'reporte', ventas: 'reporte',
  z: 'z',
  personal: 'personal', empleado: 'personal', empleados: 'personal', colaborador: 'personal', colaboradores: 'personal',
  salonero: 'personal', saloneros: 'personal', mesero: 'personal', meseros: 'personal', cajero: 'personal', cajeros: 'personal',
  rol: 'rol', roles: 'rol', pin: 'pin', acceso: 'acceso', permisos: 'rol', permiso: 'rol',
  receta: 'receta', recetas: 'receta', ingrediente: 'inventario', ingredientes: 'inventario', insumo: 'inventario', insumos: 'inventario',
  inventario: 'inventario', existencias: 'inventario', existencia: 'inventario', stock: 'inventario', agotado: 'inventario', agotados: 'inventario',
  reserva: 'reserva', reservas: 'reserva', reservacion: 'reserva', reservaciones: 'reserva', reservar: 'reserva',
  hacienda: 'hacienda', factura: 'hacienda', facturas: 'hacienda', facturar: 'hacienda', facturacion: 'hacienda', fiscal: 'hacienda', dgt: 'hacienda', cabys: 'hacienda'
});

const STOP_WORDS = new Set([
  'a', 'al', 'algo', 'algun', 'alguna', 'algunas', 'algunos', 'como', 'con', 'cual', 'cuando', 'de', 'del', 'desde', 'donde',
  'el', 'ella', 'ellas', 'ello', 'ellos', 'en', 'es', 'esta', 'este', 'esto', 'estos', 'fue', 'ha', 'hace', 'hay', 'la', 'las',
  'le', 'les', 'lo', 'los', 'me', 'mi', 'mis', 'muy', 'no', 'o', 'para', 'pero', 'por', 'que', 'quiero', 'se', 'si', 'sin',
  'sobre', 'su', 'sus', 'te', 'tengo', 'tiene', 'tienen', 'un', 'una', 'unas', 'uno', 'unos', 'y', 'ya', 'yo', 'saborai', 'pos',
  'ayuda', 'explica', 'explicame', 'hacer', 'paso', 'pasos', 'puedo', 'saber', 'usar', 'uso', 'configurar', 'configuro', 'configuras',
  'configura', 'configuracion', 'gestionar', 'administro', 'administrar', 'funciona', 'funcion', 'necesito', 'ser', 'estoy', 'estan', 'esta',
  'abro', 'abres', 'abre', 'abrir', 'abren', 'abrimos', 'cambio', 'cambiar', 'cambia', 'cambias', 'cambie', 'editar', 'edito', 'edita',
  'organizar', 'organizo', 'organiza', 'manejar', 'manejo', 'maneja', 'agregar', 'agrego', 'agrega', 'anadir', 'anado', 'anade',
  'crear', 'creo', 'crea', 'actualizar', 'actualizo', 'actualiza', 'borrar', 'borro', 'borra', 'eliminar', 'elimino', 'elimina',
  'ver', 'veo', 'ves', 'muestra', 'mostrar', 'consultar', 'consulto', 'consulta', 'revisar', 'reviso', 'revisa', 'estado', 'estados',
  'asignar', 'asigno', 'asigna', 'asignas', 'sistema', 'sistemas', 'app', 'restaurante', 'restaurantes'
]);

function normalizeTokens(text: string): string[] {
  return text
    .toLocaleLowerCase('es-CR')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu) || [];
}

function canonicalTerms(text: string): Set<string> {
  const terms = new Set<string>();
  for (const token of normalizeTokens(text)) {
    if (STOP_WORDS.has(token)) continue;
    terms.add(APPROVED_SYNONYMS[token] || token);
  }
  return terms;
}

export interface NyzaProductKnowledgeMatch {
  chunk: ProductKnowledgeChunk;
  score: number;
  matchedTerms: readonly string[];
}

/** Busca de forma local y determinista; nunca consulta ni escribe almacenamiento o servicios. */
export function retrieveNyzaGlobalProductKnowledge(query: string): NyzaProductKnowledgeMatch[] {
  if (typeof query !== 'string' || !query.trim()) return [];
  const queryTerms = canonicalTerms(query);
  if (queryTerms.size === 0) return [];

  const denominator = Math.min(queryTerms.size, 3);
  return GLOBAL_MODULES
    .map((entry, index) => {
      const documentTerms = canonicalTerms(`${entry.topic} ${entry.text} ${entry.keywords.join(' ')}`);
      const matchedTerms = [...queryTerms].filter(term => documentTerms.has(term));
      const score = matchedTerms.length / denominator;
      return { chunk: entry, score, matchedTerms, index };
    })
    .filter(match => match.score >= NYZA_GLOBAL_PRODUCT_KNOWLEDGE_THRESHOLD)
    .sort((left, right) => right.score - left.score || right.matchedTerms.length - left.matchedTerms.length || left.index - right.index)
    .slice(0, NYZA_GLOBAL_PRODUCT_KNOWLEDGE_MAX_RESULTS)
    .map(({ index: _index, ...match }) => match);
}

/** Produce evidencia legible para el modelo; el texto y la fuente son solo los de los fragmentos seleccionados. */
export function renderNyzaRetrievedProductKnowledge(matches: readonly NyzaProductKnowledgeMatch[]): string {
  if (!Array.isArray(matches) || matches.length === 0) return '';
  return [
    `EVIDENCIA DE PRODUCTO RECUPERADA — corpus v${NYZA_GLOBAL_PRODUCT_KNOWLEDGE.version}`,
    ...matches.slice(0, NYZA_GLOBAL_PRODUCT_KNOWLEDGE_MAX_RESULTS).map(({ chunk: entry }) => [
      `[${entry.id}] ${entry.topic} (v${entry.version})`,
      entry.text,
      `Fuente verificable: ${entry.source.files.join('; ')} — ${entry.source.locator}`
    ].join('\n'))
  ].join('\n\n');
}

/** Renderizador de inspección del corpus completo; no debe usarse como contexto en las solicitudes. */
export function renderNyzaGlobalProductKnowledge(): string {
  return [
    `BASE GLOBAL CURADA DE FUNCIONES DE SABORAI POS — v${NYZA_GLOBAL_PRODUCT_KNOWLEDGE.version}`,
    `Alcance: ${NYZA_GLOBAL_PRODUCT_KNOWLEDGE.scope}`,
    `Actualización: ${NYZA_GLOBAL_PRODUCT_KNOWLEDGE.updatePolicy}`,
    ...NYZA_GLOBAL_PRODUCT_KNOWLEDGE.modules.map(module => `- [${module.id}] ${module.topic}: ${module.text} (fuente: ${module.source.files.join('; ')})`),
    ...NYZA_GLOBAL_PRODUCT_KNOWLEDGE.guardrails.map(rule => `- ${rule}`)
  ].join('\n');
}
