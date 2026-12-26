import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class EntregaCostoReal1798243200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    for (const tabla of ['venta', 'producto']) {
      await q.query(`ALTER TABLE ${migrationTable(q, tabla)}
        ADD COLUMN IF NOT EXISTS "entregaMedio" character varying(20),
        ADD COLUMN IF NOT EXISTS "entregaCosto" numeric(12,2)`);
    }
  }

  async down(q: QueryRunner): Promise<void> {
    for (const tabla of ['venta', 'producto']) {
      await q.query(`ALTER TABLE ${migrationTable(q, tabla)}
        DROP COLUMN IF EXISTS "entregaMedio", DROP COLUMN IF EXISTS "entregaCosto"`);
    }
  }
}
