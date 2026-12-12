import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { GastosService } from './gastos.service';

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
  const setup = () => {
    const rows = new Map<number, any>();
    const repo: any = {
      create: (value) => value,
      save: async (value) => { rows.set(value.id, value); return value; },
      remove: jest.fn(async (value) => { rows.delete(value.id); return value; }),
      findOne: jest.fn(async ({ where }) => {
        const row = rows.get(where.id);
        return row && (!where.concepto || row.concepto === where.concepto) ? row : null;
      }),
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
    expect(rows.has(1)).toBe(true);
    await expect(service.removeDeudaManual(7, 'user', 1)).resolves.toEqual({ ok: true });
    expect(repo.remove).toHaveBeenCalledTimes(1);
    expect(rows.has(1)).toBe(false);
    await expect(service.removeDeudaManual(7, 'user', 1)).rejects.toThrow(NotFoundException);
  });
});
