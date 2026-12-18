/**
 * Compatibilidad oficial de accesorios Apple, por id de `accessoryCompatibleModels`.
 * Fuentes: support.apple.com/108937 (Apple Pencil), guía del iPad ipad4b92bd12 (teclados), 111910 y 111937.
 * Al salir un iPad nuevo, agregar su id aquí: nunca se deduce la compatibilidad de un modelo no listado.
 */
const PRO_11_ANTERIOR = ['ipad-pro-a12x:11', 'ipad-pro-a12z:11', 'ipad-pro-m1:11', 'ipad-pro-m2:11'];
const PRO_129_ANTERIOR = ['ipad-pro-a12x:12.9', 'ipad-pro-a12z:12.9', 'ipad-pro-m1:12.9', 'ipad-pro-m2:12.9'];
const PRO_11_NUEVO = ['ipad-pro-m4:11', 'ipad-pro-m5:11'];
const PRO_13_NUEVO = ['ipad-pro-m4:13', 'ipad-pro-m5:13'];
const AIR_4_5 = ['ipad-air-a14:10.9', 'ipad-air-m1:10.9'];
const AIR_11 = ['ipad-air-m2:11', 'ipad-air-m3:11', 'ipad-air-m4:11'];
const AIR_13 = ['ipad-air-m2:13', 'ipad-air-m3:13', 'ipad-air-m4:13'];
const MINI_PRO = ['ipad-mini-a17-pro:8.3', 'ipad-mini-a20-pro:8.5'];
const IPAD_10_A16 = ['ipad-10:10.9', 'ipad-a16:11'];

export const COMPATIBILIDAD_ACCESORIO = {
  'pencil-pro': [...PRO_11_NUEVO, ...PRO_13_NUEVO, ...AIR_11, ...AIR_13, ...MINI_PRO],
  'pencil-usbc': [...PRO_11_NUEVO, ...PRO_13_NUEVO, ...PRO_11_ANTERIOR, ...PRO_129_ANTERIOR,
    ...AIR_11, ...AIR_13, ...AIR_4_5, ...IPAD_10_A16, ...MINI_PRO, 'ipad-mini-6:8.3'],
  'pencil-2': [...PRO_11_ANTERIOR, ...PRO_129_ANTERIOR, ...AIR_4_5, 'ipad-mini-6:8.3'],
  'pencil-1': ['ipad-6', 'ipad-7:10.2', 'ipad-8:10.2', 'ipad-9:10.2', ...IPAD_10_A16, 'ipad-air-a12:10.5',
    'ipad-mini-5:7.9', 'ipad-pro-a10x:10.5', 'ipad-pro-a10x:12.9'],
  // A1998: en el M1 cierra con ajuste limitado, por eso no se anuncia solo.
  a1998: ['ipad-pro-a12x:12.9', 'ipad-pro-a12z:12.9'],
  a2261: [...PRO_11_ANTERIOR, ...AIR_4_5, ...AIR_11],
  a2480: [...PRO_129_ANTERIOR, ...AIR_13],
  a2974: PRO_13_NUEVO,
  a2975: PRO_11_NUEVO,
  a3339: [...AIR_4_5, ...AIR_11],
  a3340: AIR_13,
  a2695: IPAD_10_A16,
} as const satisfies Record<string, readonly string[]>;
export type ClaveAccesorio = keyof typeof COMPATIBILIDAD_ACCESORIO;

const normalizar = (nombre: string) => nombre.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/(\d),(\d)/g, '$1.$2').replace(/[^a-z0-9.]+/g, ' ').replace(/\busbc\b/g, 'usb c').trim();

/**
 * Identifica el accesorio Apple por su nombre. Devuelve null si no es Apple o si el nombre es ambiguo
 * ("Apple Pencil" a secas, "Funda para Apple Pencil 2"…): es mejor no sugerir que anunciar mal.
 */
export function claveAccesorioApple(nombre?: string | null): ClaveAccesorio | null {
  const n = normalizar(String(nombre || ''));
  if (/\b(funda|case|compatible|generico|replica|esr|logitech|puntas?|soporte|protector|mica)\b/.test(n)) return null;
  const unica = (claves: (ClaveAccesorio | false)[]) => {
    const halladas = claves.filter(Boolean) as ClaveAccesorio[];
    return halladas.length === 1 ? halladas[0] : null;
  };
  if (/^(apple )?pencil\b/.test(n)) return unica([
    /\bpro\b/.test(n) && 'pencil-pro',
    /\b(usb c|tipo c)\b/.test(n) && 'pencil-usbc',
    /\bpencil 2\b|\b2 ?(\. ?a|da|nd|a)?\.? ?gen|\b(2da|2nd|segunda)\b/.test(n) && 'pencil-2',
    /\bpencil 1\b|\b1 ?(\. ?a|ra|st|a)?\.? ?gen|\b(1ra|1st|primera)\b/.test(n) && 'pencil-1',
  ]);
  if (!/^(apple )?magic keyboard\b/.test(n)) return null;
  const codigos = [...new Set(n.match(/\ba\d{4}\b/g) || [])];
  if (codigos.length) return codigos.length === 1 && codigos[0] in COMPATIBILIDAD_ACCESORIO ? codigos[0] as ClaveAccesorio : null;
  if (/\bfolio\b/.test(n)) return 'a2695';
  const air = /\bair\b/.test(n), pro = /\bpro\b/.test(n);
  if (air === pro) return null;
  // "iPad Pro 11" existe en dos generaciones de teclado: sin código ni chip M4/M5 no se puede saber.
  return unica([
    air && /\b11\b/.test(n) && 'a3339',
    air && /\b13\b/.test(n) && 'a3340',
    pro && /\b11\b/.test(n) && /\bm[45]\b/.test(n) && 'a2975',
    pro && /\b13\b/.test(n) && 'a2974',
  ]);
}

/** Etiquetas del catálogo compatibles con el accesorio, o lista vacía si no se reconoce. */
export function modelosCompatiblesAccesorio(nombre: string | null | undefined, filas: { id: string; label: string }[]): string[] {
  const clave = claveAccesorioApple(nombre);
  if (!clave) return [];
  const ids = new Set<string>(COMPATIBILIDAD_ACCESORIO[clave]);
  return filas.filter((fila) => ids.has(fila.id)).map((fila) => fila.label);
}
