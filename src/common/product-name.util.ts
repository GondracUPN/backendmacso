const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

const canonicalWatchLine = (value: unknown) => {
  const raw = clean(value).replace(/^apple\s+watch\s*/i, '').trim();
  if (/^normal$/i.test(raw)) return 'Series';
  if (/^series(?:\s|$)/i.test(raw)) return raw.replace(/^series/i, 'Series');
  if (/^se(?:\s|$)/i.test(raw)) return raw.replace(/^se/i, 'SE');
  if (/^ultra(?:\s|$)/i.test(raw)) return raw.replace(/^ultra/i, 'Ultra');
  return raw;
};

export const formatAppleWatchModel = (detail: Record<string, any> = {}) => {
  const rawLine = detail.gama || detail.linea || detail.tipoWatch || detail.modelo;
  const line = canonicalWatchLine(rawLine);
  const generation = canonicalWatchLine(detail.generacion || detail.serie);

  if (/^(Series|SE|Ultra)(?:\s|$)/i.test(generation)) return generation;
  if (line && generation && line.toLowerCase().endsWith(` ${generation.toLowerCase()}`)) return line;
  if (line) return generation ? `${line} ${generation}` : line;
  if (generation) return /^\d+$/.test(generation) ? `Series ${generation}` : generation;
  return '';
};

export const formatAppleWatchName = (detail: Record<string, any> = {}) => {
  const model = formatAppleWatchModel(detail);

  const rawSize = clean(detail.tamano ?? detail.tamanio ?? detail['tama\u00f1o']);
  // Todos los Ultra son de 49 mm.
  const size = /^\d+(?:[.,]\d+)?$/.test(rawSize) ? `${rawSize} mm` : rawSize || (/^Ultra/i.test(model) ? '49 mm' : '');
  const connection = clean(detail.conexion ?? detail.conectividad);

  return ['Apple Watch', model, size, connection].map(clean).filter(Boolean).join(' ');
};

/** Generación legible: "11" -> "Gen 11"; "Gen 4" se conserva. */
const generationLabel = (value: unknown) => {
  const raw = clean(value);
  return /^\d+$/.test(raw) ? `Gen ${raw}` : raw;
};

/** Pantalla de los iPad que solo se fabricaron en un tamaño, para cuando no quedó registrada. */
export const ipadScreen = (detail: Record<string, any>) => {
  const raw = clean(detail.tamano ?? detail.tamanio ?? detail['tama\u00f1o']);
  if (raw) return raw;
  const line = clean(detail.gama).toLowerCase() || 'normal';
  const chip = clean(detail.procesador).toLowerCase();
  const generation = clean(detail.generacion).match(/\d+/)?.[0] || '';
  if (line === 'air') return chip === 'm1' || (!chip && ['4', '5'].includes(generation)) ? '10.9' : '';
  if (line === 'mini') return ['6', '7'].includes(generation) ? '8.3' : '';
  if (line === 'normal') return ({ 7: '10.2', 8: '10.2', 9: '10.2', 10: '10.9', 11: '11' } as Record<string, string>)[generation] || '';
  return '';
};

const screenLabel = (detail: Record<string, any>) => {
  const raw = clean(detail.tamano ?? detail.tamanio ?? detail['tama\u00f1o']);
  return /^\d+(?:[.,]\d+)?$/.test(raw) ? `${raw}"` : raw;
};

const TYPE_LABELS: Record<string, string> = { macbook: 'MacBook', imac: 'iMac', macmini: 'Mac mini' };

/**
 * Nombre comercial del modelo, sin memoria ni conexión. En iPhone el número va en `numero` y la versión
 * en `modelo`; el iPad se identifica por chip (Air/Pro) o por generación (Normal/Mini).
 * Mantener igual en backend/src/common/product-name.util.ts y frontend-tailwind/src/utils/productName.js.
 */
export const formatProductModel = (tipo: unknown, detalle?: Record<string, any> | null) => {
  const detail = detalle || {};
  const type = clean(tipo).toLowerCase().replace(/\s+/g, '');
  const join = (...parts: unknown[]) => parts.map(clean).filter(Boolean).join(' ');
  const line = /^normal$/i.test(clean(detail.gama)) ? '' : clean(detail.gama);

  if (type === 'iphone') return join('iPhone', detail.numero, detail.modelo);
  if (type === 'ipad') {
    const byGeneration = !line || /^mini$/i.test(line) || !clean(detail.procesador);
    return join('iPad', line, byGeneration ? generationLabel(detail.generacion) : '', detail.procesador, screenLabel({ tamano: ipadScreen(detail) }));
  }
  if (type.includes('watch')) return formatAppleWatchName({ ...detail, conexion: '', conectividad: '' });
  if (type === 'airpods') return clean(detail.modelo || detail.descripcionOtro) || 'AirPods';
  if (type === 'accesorios') return [detail.modelo, detail.descripcionOtro].map(clean).filter(Boolean).join(' - ') || 'Accesorio';
  if (type === 'otro' || type === 'otros') return clean(detail.descripcionOtro) || 'Otros';
  if (TYPE_LABELS[type]) return join(TYPE_LABELS[type], detail.gama, detail.procesador, type === 'macmini' ? '' : screenLabel(detail));
  return join(tipo, detail.gama, detail.modelo, detail.procesador, screenLabel(detail)) || 'Producto';
};

/** "256" -> "256 GB"; "1" o "1024" -> "1 TB". Si ya trae unidad, se conserva. */
export const storageLabel = (value: unknown) => {
  const raw = clean(value);
  if (!/^\d+$/.test(raw)) return raw;
  const amount = Number(raw);
  if (amount <= 8) return `${amount} TB`;
  return amount % 1024 === 0 ? `${amount / 1024} TB` : `${amount} GB`;
};
export const ramLabel = (value: unknown) => {
  const raw = clean(value);
  if (!raw) return '';
  return `${/^\d+$/.test(raw) ? `${raw} GB` : raw} RAM`;
};

const RAM_TYPES = new Set(['macbook', 'imac', 'macmini']);

/** Modelo con sus especificaciones, para distinguir equipos iguales en listados. */
export const formatProductDisplay = (tipo: unknown, detalle?: Record<string, any> | null) => {
  const detail = detalle || {};
  const type = clean(tipo).toLowerCase();
  const model = formatProductModel(tipo, detail);
  if (type === 'accesorios' || type === 'otro') return model;
  return [
    model,
    RAM_TYPES.has(type) ? ramLabel(detail.ram) : '',
    storageLabel(detail.almacenamiento ?? detail.ssd),
    detail.conexion ?? detail.conectividad,
  ].map(clean).filter(Boolean).join(' · ');
};
