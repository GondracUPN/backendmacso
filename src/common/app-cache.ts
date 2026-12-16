import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, OnModuleInit } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { DataSource, EntitySubscriberInterface } from 'typeorm';
import { catchError, concatMap, from, throwError } from 'rxjs';

const registries = new WeakMap<Cache, { generation: number; keys: Set<string> }>();
function registry(cache: Cache) {
  let value = registries.get(cache);
  if (!value) {
    value = { generation: 0, keys: new Set() };
    registries.set(cache, value);
  }
  return value;
}

/** La generacion impide reutilizar una lectura que termino despues de invalidar. */
export function appCacheKey(cache: Cache, key: string): string {
  const state = registry(cache);
  const versioned = `${key}:generation:${state.generation}`;
  state.keys.add(versioned);
  return versioned;
}

export async function invalidateProductos(cache: Cache): Promise<void> {
  const state = registry(cache);
  state.generation++;
  const keys = [...state.keys];
  state.keys.clear();
  // Una sola cache compartida. Borrado acotado, sin consultar la base.
  for (let i = 0; i < keys.length; i += 5) {
    await Promise.all(keys.slice(i, i + 5).map((key) => cache.del(key)));
  }
}
export const invalidateResumen = invalidateProductos;
export const invalidateAnalytics = invalidateProductos;

// Conexiones que ejecutaron una escritura desde el inicio de su transaccion actual.
const dirtyRunners = new WeakSet<object>();
// Lista de lecturas permitidas: cualquier otra sentencia (incluido WITH ... UPDATE) cuenta como escritura.
const READ_ONLY_SQL = /^\s*(SELECT|SHOW|BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SET)\b/i;

/** Lo llama el logger SQL por cada consulta; marca la conexion si la sentencia puede escribir. */
export function trackQueryForCacheInvalidation(query: string, queryRunner?: object | null): void {
  if (!queryRunner || READ_ONLY_SQL.test(String(query || ''))) return;
  dirtyRunners.add(queryRunner);
}

/** Cubre tambien escrituras internas, scripts y el commit de transacciones. */
export function registerCacheInvalidation(dataSource: DataSource, cache: Cache) {
  const invalidate = () => invalidateProductos(cache);
  const invalidateWrite = (event?: { queryRunner?: object }) => {
    if (event?.queryRunner) dirtyRunners.add(event.queryRunner);
    return invalidate();
  };
  const subscriber: EntitySubscriberInterface = {
    afterInsert: invalidateWrite,
    afterUpdate: invalidateWrite,
    afterRemove: invalidateWrite,
    afterSoftRemove: invalidateWrite,
    afterRecover: invalidateWrite,
    afterTransactionStart: (event) => { if (event?.queryRunner) dirtyRunners.delete(event.queryRunner); },
    afterTransactionRollback: (event) => { if (event?.queryRunner) dirtyRunners.delete(event.queryRunner); },
    // Una transaccion solo de lectura (p. ej. los sondeos de catalogo cada 30 s) no vacia la cache.
    // Sin queryRunner conocido se invalida por precaucion.
    afterTransactionCommit: (event) => {
      const runner = event?.queryRunner;
      if (runner && !dirtyRunners.has(runner)) return;
      if (runner) dirtyRunners.delete(runner);
      return invalidate();
    },
  };
  dataSource.subscribers.push(subscriber);
  return subscriber;
}

@Injectable()
export class AppCacheInvalidator implements OnModuleInit {
  constructor(private readonly dataSource: DataSource, @Inject(CACHE_MANAGER) private readonly cache: Cache) {}
  onModuleInit() { registerCacheInvalidation(this.dataSource, this.cache); }
}

/** POST de solo lectura (listas grandes o cotizaciones): no invalidan la cache. */
export const READ_ONLY_POSTS = ['/ventas/ultimas', '/ventas/adelantos/ultimos', '/ventas/adelantos/resumen', '/ventas/accesorios/cotizar'];

/** Incluye handlers que escriben mediante SQL directo y errores con cambios parciales. */
export class CacheInvalidationInterceptor implements NestInterceptor {
  constructor(private readonly cache: Cache) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const method = context.switchToHttp().getRequest().method;
    const path = context.switchToHttp().getRequest().path;
    if (method === 'POST' && READ_ONLY_POSTS.includes(path)) return next.handle();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return next.handle();
    return next.handle().pipe(
      concatMap(async (value) => { await invalidateProductos(this.cache); return value; }),
      catchError((error) => from(invalidateProductos(this.cache)).pipe(
        concatMap(() => throwError(() => error)),
      )),
    );
  }
}
