export type NyzaIntent = 'support' | 'learning' | 'menu' | 'order' | 'stock' | 'reports' | 'layout' | 'general';

function normalizeNyzaText(text: string): string {
  return text
    .toLocaleLowerCase('es-CR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function getNyzaIntent(text: string): NyzaIntent {
  const normalized = normalizeNyzaText(text);

  // Las preguntas de procedimiento deben llegar al modelo con la guía de producto,
  // no a los atajos locales que responden datos de stock, reportes o notas de aprendizaje.
  if (/\b(como|pasos|instrucciones|usar|uso|configurar|donde|guia)\b/.test(normalized)) return 'general';

  if (/reglas? locales?|notas? locales?|\biq\b|evoluc|heuristic|aprendizaje local|aprendizaje global|nyza.{0,30}aprend|aprend.{0,30}nyza/.test(normalized)) return 'learning';
  if (/impres|hacienda|\bdgt\b|factur|base de datos|lento|error|falla|repar|soporte|caja|turno/.test(normalized)) return 'support';
  if (/mejor/.test(normalized)) return 'learning';
  if (/stock|inventar|insumo|existencia|agotad|bajo|critico/.test(normalized)) return 'stock';
  if (/reporte|ventas|vendimos|venta|ingres|ticket promedio|propina|estadistica|cierre/.test(normalized)) return 'reports';
  if (/salon|mesa|terraza|patio|barra|zona|area/.test(normalized)) return 'layout';
  if (/comanda|pedido|platillo|producto|menu|hamburgues|rib eye|carne|sin cebolla|pepinillo|termino/.test(normalized)) return 'order';
  if (/precio|carta|categoria|disponib|bebida|postre/.test(normalized)) return 'menu';
  return 'general';
}
