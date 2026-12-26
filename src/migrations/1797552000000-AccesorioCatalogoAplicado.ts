import { MigrationInterface, QueryRunner } from 'typeorm';
export class AccesorioCatalogoAplicado1797552000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query('ALTER TABLE accesorio_catalogo ADD COLUMN IF NOT EXISTS aplicado jsonb');
  }
  async down(q: QueryRunner) {
    await q.query('ALTER TABLE accesorio_catalogo DROP COLUMN IF EXISTS aplicado');
  }
}
