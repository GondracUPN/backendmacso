import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class RepartoVentaCompartida1797465600000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'venta')} ADD COLUMN IF NOT EXISTS "ajusteRepartoGonzalo" numeric(12,2) NOT NULL DEFAULT 0`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'venta')} DROP COLUMN IF EXISTS "ajusteRepartoGonzalo"`);
  }
}
