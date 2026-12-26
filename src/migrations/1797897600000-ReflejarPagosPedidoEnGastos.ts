import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

const cents = (value: unknown) => Math.round(Number(value || 0) * 100);

/**
 * Los pagos registrados desde la venta no descontaban la deuda del cliente en Gastos
 * (fila de ingreso 'cash'). Aplica a esas filas solo la parte del pago que falta reflejar.
 * Repetirla no cambia nada: cada parte aplicada queda en el historial con su pagoId.
 */
export class ReflejarPagosPedidoEnGastos1797897600000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    const t = (name: string) => migrationTable(q, name);
    const pagos = await q.query(`SELECT p.id, p.venta_id, p.monto_pen, p.fecha_pago::text AS fecha,
        COALESCE(c.legacy_codigo, c.codigo) AS banco
      FROM ${t('venta_pagos')} p
      JOIN ${t('venta')} v ON v.id=p.venta_id
      LEFT JOIN ${t('cuentas_financieras')} c ON c.id=p.cuenta_receptora_id
      WHERE p.origen='manual' AND p.anulado_at IS NULL AND p.saldo_convertido=0
        AND v."anuladaAt" IS NULL AND v."estadoComercial"<>'cancelada'
        AND (v.cliente_id IS NOT NULL OR v.vendedor ~* '^\\s*gonzalo\\s*\\([^)]+\\)\\s*$')
        AND NOT EXISTS (SELECT 1 FROM ${t('pago_liquidaciones')} l
          WHERE l.pago_id=p.id AND l.tipo<>'liquidacion')
      ORDER BY p.id FOR UPDATE OF p`);
    for (const pago of pagos) {
      const filas = await q.query(`SELECT id, monto, sale_payment_type AS tipo, sale_received_amount AS recibido,
          sale_paid_at::text AS pagado_at, sale_payment_history AS historial
        FROM ${t('gastos')}
        WHERE sale_id=$1 AND concepto='ingreso' AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [pago.venta_id]);
      const historial = (fila: any): any[] => (Array.isArray(fila.historial) ? fila.historial : []);
      let restante = cents(pago.monto_pen) - filas.flatMap(historial)
        .filter((h: any) => h.pagoId === pago.id && !h.cancelledAt)
        .reduce((sum: number, h: any) => sum + cents(h.amount), 0);
      for (const fila of filas.filter((f: any) => f.tipo === 'cash')) {
        const recibido = cents(fila.recibido);
        const aplicar = Math.min(cents(fila.monto) - recibido, restante);
        if (aplicar <= 0) continue;
        const history = [...historial(fila)];
        if (!history.length && recibido > 0)
          history.push({ amount: recibido / 100, paidAt: fila.pagado_at || '' });
        history.push({ amount: aplicar / 100, paidAt: pago.fecha, pagoId: pago.id,
          ...(pago.banco ? { bank: pago.banco } : {}) });
        const ultimo = [fila.pagado_at, pago.fecha].filter(Boolean).sort().at(-1) || null;
        await q.query(`UPDATE ${t('gastos')} SET sale_payment_history=$1::jsonb,
          sale_received_amount=$2, sale_paid_at=$3 WHERE id=$4`,
          [JSON.stringify(history), ((recibido + aplicar) / 100).toFixed(2), ultimo, fila.id]);
        restante -= aplicar;
      }
    }
  }

  // Corrige datos: revertirla volvería a mostrar como pendientes deudas ya cobradas.
  async down(): Promise<void> {}
}
