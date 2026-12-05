export const MENU_EXTRACTION_PROMPT = `Lee la carta completa y extrae sus categorías y productos. Conserva nombres, descripciones y precios exactamente como aparecen; expresa los precios como números sin símbolos ni separadores de miles. No inventes datos ni completes precios ilegibles: usa null cuando un precio no sea visible con certeza. Clasifica tipo_producto solo como comida, bebida_no_alcoholica o bebida_alcoholica; si no puedes determinarlo, usa null. Incluye cabys únicamente cuando conozcas con confianza un código CABYS costarricense de 13 dígitos; no lo inventes y usa null si no puedes determinarlo. Si el menú no contiene categorías o productos, devuelve arreglos vacíos.`;

export const MENU_EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    categorias: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          nombre_categoria: { type: 'string' },
          productos: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                nombre: { type: 'string' },
                descripcion: { type: ['string', 'null'] },
                precio: { type: ['number', 'null'] },
                tipo_producto: { type: ['string', 'null'] },
                cabys: { type: ['string', 'null'] }
              },
              required: ['nombre', 'descripcion', 'precio', 'tipo_producto', 'cabys']
            }
          }
        },
        required: ['nombre_categoria', 'productos']
      }
    }
  },
  required: ['categorias']
} as const;

const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_PRODUCT_TYPES = new Set(['comida', 'bebida_no_alcoholica', 'bebida_alcoholica']);
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_BASE64_CHARS = 4_300_000;

export interface NormalizedMenuUpload {
  fileBase64: string;
  mimeType: string;
  filename: string;
}

export function normalizeMenuUpload(input: unknown): NormalizedMenuUpload {
  if (!input || typeof input !== 'object') throw new Error('No se envió ningún archivo.');
  const body = input as Record<string, unknown>;
  if (typeof body.fileBase64 !== 'string' || !body.fileBase64.trim()) {
    throw new Error('El contenido del archivo está vacío.');
  }

  const raw = body.fileBase64.trim();
  const dataUrl = raw.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  const mimeFromDataUrl = dataUrl?.[1]?.toLowerCase();
  const cleanBase64 = (dataUrl ? dataUrl[2] : raw).replace(/\s+/g, '');
  const requestedMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
  const mimeType = mimeFromDataUrl || (requestedMime === 'application/octet-stream' ? '' : requestedMime) || 'image/jpeg';

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error('Formato no soportado. Usa PDF, JPG, PNG o WEBP.');
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64) || cleanBase64.length % 4 !== 0) {
    throw new Error('El archivo enviado no tiene una codificación válida.');
  }
  if (cleanBase64.length > MAX_BASE64_CHARS) {
    throw new Error('El archivo supera el límite seguro de carga del servidor. Reduce el tamaño del PDF o utiliza una imagen más ligera; no se envió a OpenAI.');
  }
  const estimatedBytes = Math.floor(cleanBase64.length * 3 / 4) - (cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0);
  if (estimatedBytes > MAX_FILE_BYTES) throw new Error('El archivo excede el tamaño máximo permitido de 20 MB.');

  const extension = mimeType === 'application/pdf' ? 'pdf' : mimeType.split('/')[1];
  const filename = typeof body.fileName === 'string' && /^[\w .()-]{1,100}$/.test(body.fileName.trim())
    ? body.fileName.trim()
    : `menu.${extension}`;

  return { fileBase64: cleanBase64, mimeType, filename };
}

export function buildMenuExtractionPayload(upload: NormalizedMenuUpload): Record<string, unknown> {
  const filePart = upload.mimeType === 'application/pdf'
    ? {
        type: 'input_file',
        filename: upload.filename.toLowerCase().endsWith('.pdf') ? upload.filename : 'menu.pdf',
        file_data: `data:application/pdf;base64,${upload.fileBase64}`,
        detail: 'high'
      }
    : {
        type: 'input_image',
        image_url: `data:${upload.mimeType};base64,${upload.fileBase64}`,
        detail: 'high'
      };

  return {
    input: [{
      role: 'user',
      content: [filePart, { type: 'input_text', text: MENU_EXTRACTION_PROMPT }]
    }],
    text: {
      format: {
        type: 'json_schema',
        name: 'restaurant_menu_extraction',
        strict: true,
        schema: MENU_EXTRACTION_SCHEMA
      }
    },
    max_output_tokens: 8000
  };
}

export interface ParsedMenuProduct {
  nombre: string;
  descripcion: string;
  precio: number | null;
  tipo_producto?: string;
  cabys?: string;
}

export interface ParsedMenuCategory {
  nombre_categoria: string;
  productos: ParsedMenuProduct[];
}

export interface ParsedMenu {
  categorias: ParsedMenuCategory[];
}

export function normalizeMenuOutput(input: unknown): ParsedMenu {
  if (!input || typeof input !== 'object' || !Array.isArray((input as any).categorias)) {
    throw new Error('OpenAI no devolvió la estructura esperada de categorías.');
  }

  const categorias = (input as any).categorias.map((category: any): ParsedMenuCategory => {
    const nombreCategoria = typeof category?.nombre_categoria === 'string' ? category.nombre_categoria.trim() : '';
    const productos = Array.isArray(category?.productos) ? category.productos : [];
    return {
      nombre_categoria: nombreCategoria || 'Platos Fuertes',
      productos: productos
        .filter((product: any) => typeof product?.nombre === 'string' && product.nombre.trim())
        .map((product: any): ParsedMenuProduct => {
          const precio = typeof product.precio === 'number' && Number.isFinite(product.precio) && product.precio >= 0
            ? product.precio
            : null;
          const tipo = typeof product.tipo_producto === 'string' && ALLOWED_PRODUCT_TYPES.has(product.tipo_producto)
            ? product.tipo_producto
            : undefined;
          const cabys = typeof product.cabys === 'string' && /^\d{13}$/.test(product.cabys.trim())
            ? product.cabys.trim()
            : undefined;
          return {
            nombre: product.nombre.trim(),
            descripcion: typeof product.descripcion === 'string' ? product.descripcion.trim() : '',
            precio,
            ...(tipo ? { tipo_producto: tipo } : {}),
            ...(cabys ? { cabys } : {})
          };
        })
    };
  });

  return { categorias };
}
