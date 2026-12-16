import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { validate } from 'class-validator';
import { GastosService } from './gastos.service';
import { debitBalanceSign, isPrestamoClienteConcept } from './prestamo-cliente';
import { CreateDevolucionPrestamoDto, CreatePrestamoClienteDto } from './dto/prestamo-cliente.dto';

describe('Préstamos a clientes', () => {
  const makeService = () => {
    let nextId = 1;
    const rows: any[] = [];
    const repo: any = {
      create: jest.fn((value) => ({ ...value })),
      save: jest.fn(async (value) => {
        if (Array.isArray(value)) return Promise.all(value.map((item) => repo.save(item)));
        const row = { ...value, id: value.id || nextId++ };
        const existing = rows.findIndex((item) => item.id === row.id);
        if (existing < 0) rows.push(row);
        else rows[existing] = row;
        return row;
      }),
      findOne: jest.fn(async ({ where }) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null),
      update: jest.fn(async (where, values) => {
        const row = rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
        if (row) Object.assign(row, values);
        return { affected: row ? 1 : 0 };
      }),
      find: jest.fn(async ({ where }) => rows.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))),
      count: jest.fn(async ({ where }) => rows.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v)).length),
      remove: jest.fn(async (row) => { rows.splice(rows.indexOf(row), 1); return row; }),
    };
    const users = { findOne: jest.fn(async ({ where }) => ([1, 7, 9].includes(where.id) ? { id: where.id } : null)) };
    repo.manager = { transaction: (cb: any) => cb({ getRepository: () => repo }), getRepository: () => users };
    return { service: new GastosService(repo, {} as any, {} as any, {} as any, {} as any), rows };
  };
  const loanDto = { persona: ' Jorge ', monto: 200, banco: 'bcp', fecha: '2026-12-01' };

  it('el saldo del banco baja con el préstamo y sube con la devolución', () => {
    expect(debitBalanceSign('prestamo_cliente')).toBe(-1);
    expect(debitBalanceSign('devolucion_prestamo')).toBe(1);
    expect(debitBalanceSign('ingreso')).toBe(1);
    expect(debitBalanceSign('comida')).toBe(-1);
    expect(isPrestamoClienteConcept('prestamo_cliente')).toBe(true);
    expect(isPrestamoClienteConcept('cuota_prestamo')).toBe(false);
  });

  it('crea el préstamo como retiro de débito del banco elegido', async () => {
    const { service } = makeService();
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    expect(loan).toMatchObject({
      userId: 7, concepto: 'prestamo_cliente', metodoPago: 'debito', tarjeta: 'bcp',
      monto: '200.00', prestamoPersona: 'Jorge', moneda: 'PEN',
    });
    await expect(service.createPrestamoCliente(7, 'user' as any, { ...loanDto, fecha: '2026-02-31' })).rejects.toThrow(/fecha/);
    await expect(service.createPrestamoCliente(7, 'user' as any, { ...loanDto, persona: '  ' })).rejects.toThrow(/nombre/);
  });

  it('admin puede crear para otro usuario y un usuario normal no', async () => {
    const { service } = makeService();
    expect((await service.createPrestamoCliente(1, 'admin' as any, loanDto, 9)).userId).toBe(9);
    expect((await service.createPrestamoCliente(1, 'user' as any, loanDto, 9)).userId).toBe(1);
    await expect(service.createPrestamoCliente(1, 'admin' as any, loanDto, 404)).rejects.toThrow(/usuario destino/);
  });

  it('acepta efectivo como cuenta del préstamo y de su devolución', async () => {
    const { service } = makeService();
    const loanDtoCash = Object.assign(new CreatePrestamoClienteDto(), { ...loanDto, banco: 'efectivo' });
    const returnDtoCash = Object.assign(new CreateDevolucionPrestamoDto(), { monto: 50.29, banco: 'efectivo', fecha: '2026-12-02' });
    expect(await validate(loanDtoCash)).toEqual([]);
    expect(await validate(returnDtoCash)).toEqual([]);
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDtoCash);
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, returnDtoCash);
    expect([loan, payment].map((row) => row.tarjeta)).toEqual(['efectivo', 'efectivo']);
    expect([loan, payment].reduce((balance, row) => balance + debitBalanceSign(row.concepto) * Number(row.monto), 0)).toBeCloseTo(-149.71);
  });

  it('registra una devolución sobre el concepto prestamo anterior y mantiene su moneda', async () => {
    const { service, rows } = makeService();
    rows.push({ id: 70, userId: 7, concepto: 'prestamos', metodoPago: 'debito', moneda: 'USD', monto: '100.00', tasaUsdPen: '3.50' });
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, 70, { monto: 25, banco: 'efectivo', fecha: '2026-12-07' });
    expect(payment).toMatchObject({ prestamoId: 70, concepto: 'devolucion_prestamo', moneda: 'USD', monto: '25.00', montoPen: '87.50' });
    expect(rows[0]).toMatchObject({ id: 70, concepto: 'prestamos', monto: '100.00' });
  });

  it('edita el nombre de un préstamo histórico sin modificar su monto ni perder sus devoluciones', async () => {
    const { service, rows } = makeService();
    rows.push({ id: 70, userId: 7, concepto: 'prestamos', metodoPago: 'debito', moneda: 'PEN', monto: '100.00' });
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, 70, { monto: 100, banco: 'efectivo', fecha: '2026-12-07' });
    await expect(service.updatePrestamoPersona(8, 'user' as any, 70, 'Jorge')).rejects.toThrow(ForbiddenException);
    await expect(service.updatePrestamoPersona(7, 'user' as any, 70, '  ')).rejects.toThrow(/nombre/);
    await expect(service.updatePrestamoPersona(7, 'user' as any, 70, ' Jorge ')).resolves.toEqual({ id: 70, prestamoPersona: 'Jorge' });
    expect(rows[0]).toMatchObject({ id: 70, concepto: 'prestamos', monto: '100.00', prestamoPersona: 'Jorge' });
    expect(rows[1]).toEqual(payment);
  });

  it('guarda un préstamo importado con nombre como movimiento de capital', async () => {
    const { service } = makeService();
    const dto = { concepto: 'prestamos', metodoPago: 'debito' as const, moneda: 'PEN' as const, monto: 100, fecha: '2026-12-07', tarjeta: 'BCP' as any };
    await expect(service.create(7, dto)).rejects.toThrow(/nombre/);
    await expect(service.create(7, { ...dto, prestamoPersona: 'Jorge', moneda: 'USD' })).rejects.toThrow(/moneda/);
    await expect(service.create(7, { ...dto, prestamoPersona: 'Jorge', tarjeta: 'saga' })).rejects.toThrow(/banco/);
    await expect(service.create(7, { ...dto, prestamoPersona: ' Jorge ', clasificacionFinanciera: 'costo_directo' as any, ventaVinculadaId: 5 })).resolves.toMatchObject({
      concepto: 'prestamo_cliente', prestamoPersona: 'Jorge', monto: '100.00', metodoPago: 'debito', tarjeta: 'bcp',
      clasificacionFinanciera: null, ventaVinculadaId: null,
    });
  });

  it('convierte un gasto de débito en préstamo con nombre y conserva el registro original', async () => {
    const { service, rows } = makeService();
    const gasto = { id: 70, userId: 7, concepto: 'gusto', metodoPago: 'debito', moneda: 'PEN', monto: '100.00', tarjeta: 'efectivo', fecha: '2026-12-05', notas: 'Transferencia' };
    rows.push({ ...gasto });
    await expect(service.update(7, 'user' as any, 70, { concepto: 'prestamo_cliente' })).rejects.toThrow(/nombre/);
    expect(rows).toEqual([gasto]);
    const updated = await service.update(7, 'user' as any, 70, { concepto: 'prestamo_cliente', prestamoPersona: ' Jorge ' });
    expect(updated).toMatchObject({ ...gasto, concepto: 'prestamo_cliente', prestamoPersona: 'Jorge' });
    expect(rows).toEqual([updated]);
  });

  it('archiva un préstamo antiguo de forma idempotente y conserva su principal y devolución', async () => {
    const { service, rows } = makeService();
    const principal = { id: 70, userId: 7, concepto: 'prestamos', metodoPago: 'debito', moneda: 'PEN', monto: '100.00' };
    rows.push({ ...principal });
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, 70, { monto: 30, banco: 'efectivo', fecha: '2026-12-07' });
    await expect(service.archivePrestamoCliente(8, 'user' as any, 70)).rejects.toThrow(ForbiddenException);
    const archived = await service.archivePrestamoCliente(7, 'user' as any, 70);
    expect(archived).toEqual({ id: 70, prestamoArchivadoAt: expect.any(Date) });
    await expect(service.archivePrestamoCliente(7, 'user' as any, 70)).resolves.toEqual(archived);
    expect(rows).toEqual([{ ...principal, prestamoArchivadoAt: archived.prestamoArchivadoAt }, payment]);
  });

  it('registra devoluciones parciales sin pasar del pendiente y valida dueño', async () => {
    const { service, rows } = makeService();
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    const first = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 80.1, banco: 'interbank', fecha: '2026-12-02' });
    expect(first).toMatchObject({ concepto: 'devolucion_prestamo', prestamoId: loan.id, tarjeta: 'interbank', monto: '80.10', metodoPago: 'debito' });
    await expect(service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 119.91, banco: 'bcp', fecha: '2026-12-03' })).rejects.toThrow(BadRequestException);
    await expect(service.addDevolucionPrestamo(8, 'user' as any, loan.id, { monto: 1, banco: 'bcp', fecha: '2026-12-03' })).rejects.toThrow(ForbiddenException);
    await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 119.9, banco: 'bcp', fecha: '2026-12-03' });
    expect(rows.filter((r) => r.concepto === 'devolucion_prestamo')).toHaveLength(2);
    await expect(service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 0.01, banco: 'bcp', fecha: '2026-12-04' })).rejects.toThrow(/supera/);
  });

  it('anula una devolución y envía el préstamo a la papelera con las que le quedan', async () => {
    const { service, rows } = makeService();
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    const ret = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 50, banco: 'bcp', fecha: '2026-12-02' });
    const kept = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 20, banco: 'bcp', fecha: '2026-12-03' });
    await expect(service.removePrestamoCliente(8, 'user' as any, loan.id)).rejects.toThrow(ForbiddenException);
    await expect(service.removeDevolucionPrestamo(8, 'user' as any, ret.id)).rejects.toThrow(ForbiddenException);
    await service.removeDevolucionPrestamo(7, 'user' as any, ret.id);
    await service.removePrestamoCliente(7, 'user' as any, loan.id);
    expect(rows.map((row) => row.id)).toEqual([loan.id, kept.id]);
    expect(rows[0].deletedAt).toBeInstanceOf(Date);
    expect(rows[1].deletedAt).toEqual(rows[0].deletedAt);
  });

  it('edita los campos del préstamo y solo lo reclasifica sin devoluciones', async () => {
    const { service, rows } = makeService();
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 50, banco: 'bcp', fecha: '2026-12-05' });
    await expect(service.update(7, 'user' as any, loan.id, { monto: 40 })).rejects.toThrow(/menor que lo devuelto/);
    await expect(service.update(7, 'user' as any, loan.id, { moneda: 'USD' })).rejects.toThrow(/moneda/);
    const edited = await service.update(7, 'user' as any, loan.id, {
      concepto: 'prestamo_cliente', prestamoPersona: 'Ana', monto: 150, fecha: '2026-12-02', tarjeta: 'interbank',
    });
    expect(edited).toMatchObject({ id: loan.id, concepto: 'prestamo_cliente', prestamoPersona: 'Ana', monto: '150.00', fecha: '2026-12-02', tarjeta: 'interbank' });
    // Con devoluciones no se reclasifica ni pasa a crédito: quedarían huérfanas sumando al banco.
    await expect(service.update(7, 'user' as any, loan.id, { concepto: 'gusto', notas: 'Compra' })).rejects.toThrow(/Anula primero/);
    await expect(service.update(7, 'user' as any, loan.id, { metodoPago: 'credito' })).rejects.toThrow(/Anula primero/);
    expect(rows).toEqual([edited, payment]);
    await expect(service.remove(7, 'user' as any, loan.id)).rejects.toThrow(/D.Extra/);
    await service.removeDevolucionPrestamo(7, 'user' as any, payment.id);
    const expense = await service.update(7, 'user' as any, loan.id, { concepto: 'gusto', notas: 'Compra' });
    expect(expense).toMatchObject({ id: loan.id, concepto: 'gusto', prestamoPersona: null, monto: '150.00', fecha: '2026-12-02', tarjeta: 'interbank' });
    expect(rows).toEqual([expense]);
  });

  it('bloquea borrar el préstamo y editar su devolución desde la ruta genérica', async () => {
    const { service } = makeService();
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    const payment = await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 50, banco: 'bcp', fecha: '2026-12-05' });
    await expect(service.remove(7, 'user' as any, loan.id)).rejects.toThrow(/D\.Extra/);
    await expect(service.update(7, 'user' as any, payment.id, { monto: 1 })).rejects.toThrow(/D\.Extra/);
  });

  it('no convierte un cargo programado en préstamo ni acepta devoluciones o fechas incoherentes', async () => {
    const { service, rows } = makeService();
    rows.push({ id: 80, userId: 7, concepto: 'gastos_recurrentes', metodoPago: 'debito', moneda: 'PEN', monto: '50.00', tarjeta: 'bcp', fecha: '2026-12-01', scheduledChargeId: 3 });
    await expect(service.update(7, 'user' as any, 80, { concepto: 'prestamo_cliente', prestamoPersona: 'Ana' })).rejects.toThrow(/cargo programado/);
    const loan = await service.createPrestamoCliente(7, 'user' as any, loanDto);
    await expect(service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 10, banco: 'bcp', fecha: '2026-11-30' })).rejects.toThrow(/anterior al préstamo/);
    await service.addDevolucionPrestamo(7, 'user' as any, loan.id, { monto: 10, banco: 'bcp', fecha: '2026-12-03' });
    await expect(service.update(7, 'user' as any, loan.id, { fecha: '2026-12-04' })).rejects.toThrow(/posterior a sus devoluciones/);
    await expect(service.update(7, 'user' as any, loan.id, { fecha: '2026-12-02', moneda: 'PEN', tarjeta: 'bcp' as any })).resolves.toMatchObject({ fecha: '2026-12-02' });
  });
});
