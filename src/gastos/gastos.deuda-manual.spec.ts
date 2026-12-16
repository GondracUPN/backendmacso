import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GastosService } from './gastos.service';
import { DEUDA_RECUPERABLE_MS } from './deuda-manual';

test('registra deuda y pagos parciales en débito sin mover dinero ni permitir un pago ajeno', async () => {
  const rows = new Map();
  const repo = {
    create: (value) => value,
    save: async (value) => {
      const row = { ...value, id: value.id ?? rows.size + 1 };
      rows.set(row.id, row);
      return row;
    },
    findOne: jest.fn(async ({ where }) => rows.get(where.id)),
    manager: { transaction: (operation) => operation({ getRepository: () => repo }) },
  };
  const service = new GastosService(repo as any, {} as any, {} as any, {} as any, {} as any);
  const debt = await service.createDeudaManual(7, 'user', { monto: 100.01, moneda: 'USD', fecha: '2026-12-01' }, 9);
  expect(debt).toMatchObject({
    userId: 7, metodoPago: 'debito', moneda: 'USD', monto: '0.00', montoPen: '0.00',
    deudaManual: { totalCentavos: 10001, pagos: [] },
  });
  expect(debt.tarjeta).toBeUndefined();
  const payment = { monto: 40, fecha: '2026-12-05' };
  await expect(service.addPagoDeudaManual(9, 'user', debt.id, payment)).rejects.toThrow(ForbiddenException);
  await expect(service.addPagoDeudaManual(7, 'user', debt.id, { ...payment, fecha: '2026-11-30' })).rejects.toThrow(/anterior/);
  await service.addPagoDeudaManual(7, 'user', debt.id, payment);
  await expect(service.addPagoDeudaManual(7, 'user', debt.id, { ...payment, monto: 60.02 })).rejects.toThrow(/pendiente/);
  const paid = await service.addPagoDeudaManual(7, 'user', debt.id, { ...payment, monto: 60.01 });
  expect(paid).toMatchObject({ monto: '0.00', montoPen: '0.00', deudaManual: { pagos: [{ centavos: 4000 }, { centavos: 6001 }] } });
  expect(repo.findOne).toHaveBeenLastCalledWith({ where: { id: debt.id, concepto: 'deuda_manual' }, lock: { mode: 'pessimistic_write' } });
  expect(rows.size).toBe(1);
});

describe('corrección de deudas manuales', () => {
  // Reproduce lo que hace TypeORM: oculta lo eliminado salvo con withDeleted.
  const matches = (row, { where, withDeleted = false }) => (withDeleted || !row.deletedAt)
    && ['id', 'userId', 'concepto', 'prestamoId'].every((key) => where[key] === undefined || row[key] === where[key])
    && (!where.deletedAt || (row.deletedAt && (where.deletedAt.type === 'moreThan'
      ? row.deletedAt > where.deletedAt.value : row.deletedAt <= where.deletedAt.value)));
  const setup = () => {
    const rows = new Map<number, any>();
    const repo: any = {
      create: (value) => value,
      save: async (value) => { for (const row of [value].flat()) rows.set(row.id, row); return value; },
      remove: jest.fn(),
      find: jest.fn(async (options) => [...rows.values()].filter((row) => matches(row, options))),
      findOne: jest.fn(async (options) => [...rows.values()].find((row) => matches(row, options)) ?? null),
      exists: jest.fn(async (options) => [...rows.values()].some((row) => matches(row, options))),
      delete: jest.fn(async (where) => { for (const row of [...rows.values()]) if (matches(row, { where, withDeleted: true })) rows.delete(row.id); }),
      manager: { transaction: (operation) => operation({ getRepository: () => repo }) },
    };
    rows.set(1, { id: 1, userId: 7, concepto: 'deuda_manual', fecha: '2026-12-01', monto: '0.00', montoPen: '0.00',
      deudaManual: { totalCentavos: 10000, pagos: [{ centavos: 3000, fecha: '2026-12-02' }, { centavos: 2000, fecha: '2026-12-03' }] } });
    rows.set(2, { id: 2, userId: 7, concepto: 'comida', deudaManual: null });
    return { rows, repo, service: new GastosService(repo, {} as any, {} as any, {} as any, {} as any) };
  };

  test('anula un pago por índice con lock y devuelve la deuda actualizada', async () => {
    const { service, repo } = setup();
    const result = await service.removePagoDeudaManual(7, 'user', 1, 0);
    expect(result.deudaManual?.pagos).toEqual([{ centavos: 2000, fecha: '2026-12-03' }]);
    expect(repo.findOne).toHaveBeenLastCalledWith({ where: { id: 1, concepto: 'deuda_manual' }, lock: { mode: 'pessimistic_write' } });
  });

  test('rechaza índices inválidos, deuda inexistente y usuarios ajenos', async () => {
    const { service } = setup();
    await expect(service.removePagoDeudaManual(7, 'user', 1, -1)).rejects.toThrow(BadRequestException);
    await expect(service.removePagoDeudaManual(7, 'user', 1, 1.5)).rejects.toThrow(BadRequestException);
    await expect(service.removePagoDeudaManual(7, 'user', 1, 2)).rejects.toThrow(NotFoundException);
    await expect(service.removePagoDeudaManual(7, 'user', 99, 0)).rejects.toThrow(NotFoundException);
    await expect(service.removePagoDeudaManual(9, 'user', 1, 0)).rejects.toThrow(ForbiddenException);
    await expect(service.removePagoDeudaManual(9, 'admin', 1, 0)).resolves.toBeDefined();
  });

  test('elimina la deuda manual; otro gasto o usuario ajeno no', async () => {
    const { service, rows, repo } = setup();
    await expect(service.removeDeudaManual(7, 'user', 2)).rejects.toThrow(NotFoundException);
    await expect(service.removeDeudaManual(9, 'user', 1)).rejects.toThrow(ForbiddenException);
    expect(rows.get(1).deletedAt).toBeUndefined();
    await expect(service.removeDeudaManual(7, 'user', 1)).resolves.toEqual({ ok: true });
    expect(repo.remove).not.toHaveBeenCalled();
    expect(rows.get(1).deletedAt).toBeInstanceOf(Date);
    await expect(service.removeDeudaManual(7, 'user', 1)).rejects.toThrow(NotFoundException);
    await expect(service.addPagoDeudaManual(7, 'user', 1, { monto: 10, fecha: '2026-12-05' })).rejects.toThrow(NotFoundException);
  });

  test('cada usuario ve y restaura solo sus deudas eliminadas, con sus pagos', async () => {
    const { service, rows } = setup();
    rows.set(3, { ...rows.get(1), id: 3, userId: 9, user: { id: 9, username: 'ana', passwordHash: 'secreto' } });
    await service.removeDeudaManual(7, 'user', 1);
    await service.removeDeudaManual(9, 'user', 3);
    expect((await service.findDeudasEliminadas(7, 'user')).map((row) => row.id)).toEqual([1]);
    const todas = await service.findDeudasEliminadas(1, 'admin');
    expect(todas.map((row) => [row.id, row.userId])).toEqual([[1, 7], [3, 9]]);
    expect(todas[1]).toMatchObject({ username: 'ana', totalCentavos: 10000, pagadoCentavos: 5000 });
    expect(JSON.stringify(todas)).not.toContain('secreto');
    await expect(service.restaurarDeuda(7, 'user', 3)).rejects.toThrow(ForbiddenException);
    const restored = await service.restaurarDeuda(7, 'user', 1);
    expect(restored).toMatchObject({ id: 1, deletedAt: null, deudaManual: { pagos: [{ centavos: 3000 }, { centavos: 2000 }] } });
    expect(await service.findDeudasEliminadas(7, 'user')).toEqual([]);
    await expect(service.restaurarDeuda(7, 'user', 1)).rejects.toThrow(NotFoundException);
  });

  test('un préstamo eliminado se restaura con sus devoluciones y solo por su dueño', async () => {
    const { service, rows } = setup();
    const loan = { id: 4, userId: 7, concepto: 'prestamos', metodoPago: 'debito', moneda: 'PEN', monto: '100.00', prestamoPersona: 'Jorge' };
    const payment = { id: 5, userId: 7, concepto: 'devolucion_prestamo', prestamoId: 4, monto: '30.00' };
    rows.set(4, { ...loan });
    rows.set(5, { ...payment });
    await service.removePrestamoCliente(7, 'user', 4);
    const eliminadas = await service.findDeudasEliminadas(7, 'user');
    expect(eliminadas).toHaveLength(1);
    expect(eliminadas[0]).toMatchObject({ id: 4, tipo: 'prestamo', persona: 'Jorge', totalCentavos: 10000, pagadoCentavos: 3000 });
    expect(await service.findDeudasEliminadas(9, 'user')).toEqual([]);
    await expect(service.restaurarDeuda(9, 'user', 4)).rejects.toThrow(ForbiddenException);
    await expect(service.restaurarDeuda(7, 'user', 5)).rejects.toThrow(NotFoundException);
    await service.restaurarDeuda(7, 'user', 4);
    expect(rows.get(4)).toEqual({ ...loan, deletedAt: null });
    expect(rows.get(5)).toEqual({ ...payment, deletedAt: null });
  });

  test('a las 24 h ya no se puede restaurar y se borra definitivamente', async () => {
    const { service, rows, repo } = setup();
    await service.purgarDeudasEliminadas();
    expect(repo.delete).not.toHaveBeenCalled();
    rows.get(1).deletedAt = new Date(Date.now() - DEUDA_RECUPERABLE_MS + 60_000);
    await service.purgarDeudasEliminadas();
    expect(rows.has(1)).toBe(true);
    rows.get(1).deletedAt = new Date(Date.now() - DEUDA_RECUPERABLE_MS);
    expect(await service.findDeudasEliminadas(7, 'user')).toEqual([]);
    await expect(service.restaurarDeuda(7, 'user', 1)).rejects.toThrow(/24 horas/);
    await service.purgarDeudasEliminadas();
    expect([...rows.keys()]).toEqual([2]);
  });
});
