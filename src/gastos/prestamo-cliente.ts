// Préstamos a clientes: dinero que el usuario PRESTA (distinto de cuota_prestamo, que es un préstamo bancario).
// Son movimientos de capital: afectan el saldo del banco pero no son gasto ni ingreso.
export const PRESTAMO_CLIENTE_CONCEPT = 'prestamo_cliente';
export const DEVOLUCION_PRESTAMO_CONCEPT = 'devolucion_prestamo';
export const PRESTAMO_BANCOS = ['efectivo', 'bcp', 'interbank', 'bbva', 'io'] as const;
export const PRESTAMO_CLIENTE_CONCEPTS = [PRESTAMO_CLIENTE_CONCEPT, 'prestamo', 'préstamo', 'prestamos', 'préstamos'];

export const isPrestamoClientePrincipal = (concepto?: string | null) =>
  PRESTAMO_CLIENTE_CONCEPTS.includes(String(concepto || '').trim().toLowerCase());

export const isPrestamoClienteConcept = (concepto?: string | null) =>
  isPrestamoClientePrincipal(concepto) || concepto === DEVOLUCION_PRESTAMO_CONCEPT;

/** Signo con el que un movimiento de débito afecta el saldo del banco. */
export const debitBalanceSign = (concepto?: string | null): 1 | -1 =>
  concepto === 'ingreso' || concepto === DEVOLUCION_PRESTAMO_CONCEPT ? 1 : -1;

export const toMoneyCents = (value: unknown): number => Math.round(Number(value || 0) * 100);
