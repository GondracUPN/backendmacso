import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class EntregaPedidoCliente1797638400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    for (const tabla of ['venta', 'venta_adelanto']) {
      await q.query(`ALTER TABLE ${migrationTable(q, tabla)}
        ADD COLUMN IF NOT EXISTS "entregadoCliente" boolean,
        ADD COLUMN IF NOT EXISTS "fechaEntregaCliente" date`);
    }
  }

  async down(q: QueryRunner): Promise<void> {
    for (const tabla of ['venta', 'venta_adelanto']) {
      await q.query(`ALTER TABLE ${migrationTable(q, tabla)}
        DROP COLUMN IF EXISTS "entregadoCliente", DROP COLUMN IF EXISTS "fechaEntregaCliente"`);
    }
  }
}
