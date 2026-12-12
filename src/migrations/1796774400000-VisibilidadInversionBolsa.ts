import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class VisibilidadInversionBolsa1796774400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'users')}
      ADD COLUMN IF NOT EXISTS show_investment_bolsa boolean NOT NULL DEFAULT true`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'users')}
      DROP COLUMN IF EXISTS show_investment_bolsa`);
  }
}
