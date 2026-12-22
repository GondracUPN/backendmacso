/**
 * Entrega al cliente de una venta a pedido. Es independiente del pago, de `estadoComercial`
 * (que mueve finanzas) y del tracking `recogido` (que solo indica que llegó a Lima).
 *
 * `entregadoCliente` nulo = nadie lo marcó: se aplica la situación inicial confirmada por el
 * negocio, igual en local y en producción. Lo anterior a diciembre de 2026 ya se entregó,
 * salvo estos pedidos de noviembre; desde diciembre todo empieza como no entregado.
 */
const INICIO_SIN_ENTREGAR = '2026-12-01';
const NOVIEMBRE_SIN_ENTREGAR = new Set(['MS-530', 'MS-529', 'MS-361', 'ACC-364']);

const diaIso = (fecha?: string | Date | null) =>
  fecha instanceof Date ? fecha.toLocaleDateString('en-CA', { timeZone: 'America/Lima' }) : String(fecha || '').slice(0, 10);

export function entregadoInicial(codigoProducto: string, fecha?: string | Date | null): boolean {
  const dia = diaIso(fecha);
  if (!dia || dia >= INICIO_SIN_ENTREGAR) return false;
  return !(dia >= '2026-11-01' && NOVIEMBRE_SIN_ENTREGAR.has(codigoProducto));
}

type ConEntrega = { entregadoCliente?: boolean | null; fechaEntregaCliente?: string | null } | null | undefined;

/** La primera marca manual manda (venta y, si no tiene, la reserva de la que salió). */
export function entregaPedido(codigoProducto: string, fecha: string | Date | null | undefined, ...marcas: ConEntrega[]) {
  const marca = marcas.find((m) => m?.entregadoCliente != null);
  return {
    entregado: marca ? Boolean(marca.entregadoCliente) : entregadoInicial(codigoProducto, fecha),
    fechaEntrega: marca?.entregadoCliente ? marca.fechaEntregaCliente ?? null : null,
  };
}
