import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class EntregaCobradaVenta1798156800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'venta')} ADD COLUMN IF NOT EXISTS "entregaCobrada" numeric(12,2)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'venta')} DROP COLUMN IF EXISTS "entregaCobrada"`);
  }
}
