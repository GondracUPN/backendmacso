import { MigrationInterface, QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

export class OrdenTarjetas1798329600000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${migrationTable(q, 'cards')} ADD COLUMN IF NOT EXISTS "orden" integer`);
  }

  async down(): Promise<void> {
    // Conserva el orden elegido por cada usuario.
  }
}
