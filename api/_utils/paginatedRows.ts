export interface PagedRowsResult<T> {
  data: T[] | null;
  error: { message?: string } | null;
}

export const PAGED_ROWS_PAGE_SIZE = 500;

/**
 * Reads a complete, uniquely ordered keyset-paginated result. One extra row is
 * requested at the configured ceiling so an oversized result fails closed.
 */
export async function readPagedRows<T extends { id: string }>(
  label: string,
  maxRows: number,
  buildPage: (cursor: string | null, limit: number) => PromiseLike<PagedRowsResult<T>>,
  pageSize = PAGED_ROWS_PAGE_SIZE
): Promise<T[]> {
  if (!Number.isSafeInteger(maxRows) || maxRows < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error(`La paginación de ${label} no tiene límites válidos.`);
  }

  const rows: T[] = [];
  let cursor: string | null = null;
  while (true) {
    const remaining = maxRows - rows.length;
    const limit = Math.min(pageSize, remaining + 1);
    const { data, error } = await buildPage(cursor, limit);
    if (error || !Array.isArray(data)) {
      throw new Error(`No se pudieron leer las páginas completas de ${label}${error?.message ? `: ${error.message}` : '.'}`);
    }
    if (data.length > remaining) {
      throw new Error(`El snapshot de ${label} supera el máximo seguro de ${maxRows} filas; se rechazó el resultado parcial.`);
    }
    if (data.length === 0) return rows;

    let previousId = cursor;
    for (const row of data) {
      if (!row || typeof row.id !== 'string' || !row.id || (previousId !== null && row.id <= previousId)) {
        throw new Error(`La paginación de ${label} no devolvió IDs únicos en orden ascendente; se rechazó el snapshot.`);
      }
      previousId = row.id;
    }
    rows.push(...data);
    cursor = data[data.length - 1].id;
    if (data.length < limit) return rows;
  }
}
