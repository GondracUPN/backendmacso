import { appCacheKey, invalidateProductos, registerCacheInvalidation, trackQueryForCacheInvalidation } from './app-cache';

describe('cache compartida entre modulos', () => {
  it.each(['producto', 'venta', 'tracking', 'inventario', 'gastos', 'venta_pagos'])(
    'invalida listas, resumen y analytics al escribir %s', async (tableName) => {
      const cache: any = { del: jest.fn() };
      const ds: any = { subscribers: [] };
      const keys = ['productos:list:all', 'productos:resumen:2026', 'analytics:universe:v3']
        .map((key) => appCacheKey(cache, key));
      const subscriber = registerCacheInvalidation(ds, cache);
      await subscriber.afterUpdate!({ metadata: { tableName } } as any);
      keys.forEach((key) => expect(cache.del).toHaveBeenCalledWith(key));
      expect(appCacheKey(cache, 'productos:list:all')).not.toBe(keys[0]);
    },
  );
  it('una transaccion solo de lectura no vacia la cache al confirmar', async () => {
    const cache: any = { del: jest.fn() };
    const subscriber = registerCacheInvalidation({ subscribers: [] } as any, cache);
    const queryRunner = {};
    const key = appCacheKey(cache, 'analytics:universe:v3');
    await subscriber.afterTransactionStart!({ queryRunner } as any);
    for (const sql of ['START TRANSACTION', 'SELECT pg_advisory_xact_lock(hashtext($1))', '  select * from producto', 'COMMIT']) {
      trackQueryForCacheInvalidation(sql, queryRunner);
    }
    await subscriber.afterTransactionCommit!({ queryRunner } as any);
    expect(cache.del).not.toHaveBeenCalled();
    expect(appCacheKey(cache, 'analytics:universe:v3')).toBe(key);
  });
  it.each(['INSERT INTO gastos VALUES (1)', 'UPDATE producto SET x = 1', 'WITH t AS (UPDATE venta SET x=1 RETURNING id) SELECT * FROM t', 'DELETE FROM venta'])(
    'una transaccion con escritura SQL directa invalida al confirmar: %s', async (sql) => {
      const cache: any = { del: jest.fn() };
      const subscriber = registerCacheInvalidation({ subscribers: [] } as any, cache);
      const queryRunner = {};
      const key = appCacheKey(cache, 'productos:list:all');
      await subscriber.afterTransactionStart!({ queryRunner } as any);
      trackQueryForCacheInvalidation(sql, queryRunner);
      await subscriber.afterTransactionCommit!({ queryRunner } as any);
      expect(cache.del).toHaveBeenCalledWith(key);
      // La marca se consume: el siguiente commit solo de lectura no invalida.
      cache.del.mockClear();
      appCacheKey(cache, 'productos:list:all');
      await subscriber.afterTransactionStart!({ queryRunner } as any);
      await subscriber.afterTransactionCommit!({ queryRunner } as any);
      expect(cache.del).not.toHaveBeenCalled();
    },
  );
  it('un evento de entidad marca la transaccion y el commit vuelve a invalidar', async () => {
    const cache: any = { del: jest.fn() };
    const subscriber = registerCacheInvalidation({ subscribers: [] } as any, cache);
    const queryRunner = {};
    await subscriber.afterTransactionStart!({ queryRunner } as any);
    await subscriber.afterInsert!({ queryRunner, metadata: { tableName: 'venta' } } as any);
    const key = appCacheKey(cache, 'productos:list:all');
    await subscriber.afterTransactionCommit!({ queryRunner } as any);
    expect(cache.del).toHaveBeenCalledWith(key);
  });
  it('sin queryRunner conocido invalida por precaucion', async () => {
    const cache: any = { del: jest.fn() };
    const subscriber = registerCacheInvalidation({ subscribers: [] } as any, cache);
    const key = appCacheKey(cache, 'productos:list:all');
    await subscriber.afterTransactionCommit!({} as any);
    expect(cache.del).toHaveBeenCalledWith(key);
  });
  it('no reutiliza resultados en vuelo iniciados antes de una escritura', async () => {
    const cache: any = { del: jest.fn() };
    const oldKey = appCacheKey(cache, 'productos:list:all');
    await invalidateProductos(cache);
    expect(appCacheKey(cache, 'productos:list:all')).not.toBe(oldKey);
  });
});
