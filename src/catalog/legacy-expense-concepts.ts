import { QueryRunner } from 'typeorm';
import { migrationTable } from '../common/migration-table';

const ADMIN_CONCEPTS = ['itf', 'jorge', 'l', 'l_comi', 'l_extras', 'prestamos'];

/** Recupera los conceptos que la cuenta Admin creó antes de registrar su dueño. */
export async function restoreLegacyAdminExpenseConcepts(q: QueryRunner): Promise<void> {
  const catalog = migrationTable(q, 'app_catalog_items');
  const users = migrationTable(q, 'users');
  const [result] = await q.query(
    `WITH legacy AS (
       SELECT id FROM ${catalog}
        WHERE kind = 'expense_concept' AND active AND "ownerUserId" IS NULL
          AND value = ANY($1::text[]) AND lower(label) = replace(value, '_', ' ')
     ), owner AS (
       SELECT min(id) AS id FROM ${users}
        WHERE lower(username) = 'admin' AND role = 'admin'
       HAVING count(*) = 1
     ), assigned AS (
       UPDATE ${catalog} AS item SET "ownerUserId" = owner.id FROM owner, legacy
        WHERE item.id = legacy.id AND item."ownerUserId" IS NULL
       RETURNING item.id
     )
     SELECT (SELECT count(*)::int FROM legacy) AS legacy_count, count(*)::int AS assigned_count FROM assigned`,
    [ADMIN_CONCEPTS],
  );
  if (result.legacy_count !== result.assigned_count) {
    throw new Error('No se pudo identificar la cuenta Admin para conservar sus conceptos de gasto históricos.');
  }
}
