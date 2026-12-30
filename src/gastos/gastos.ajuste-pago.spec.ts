import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { GastosService } from './gastos.service';

test('ajusta pagos propios y restaura la asignación sin modificar fecha o importe', async () => {
  const row = { id: 4, userId: 7, metodoPago: 'debito', concepto: 'pago_tarjeta',
    tarjetaPago: 'bcp_amex', fecha: '2026-08-23', monto: 700 };
  const repo = { findOne: async () => row, save: jest.fn(async g => g) };
  const service = new GastosService(repo as any, {} as any, {} as any, {} as any, {} as any);
  const apply = (accion: string, mes = '2026-09', user = 7) => service.ajustarPago(user, 'user', 4, mes, accion);
  await expect(apply('normal', '2026-09', 8)).rejects.toThrow(ForbiddenException);
  await expect(apply('mover', '2026-13')).rejects.toThrow(BadRequestException);
  await expect(apply('otro')).rejects.toThrow(BadRequestException);
  expect(repo.save).not.toHaveBeenCalled();
  await apply('normal');
  await expect(apply('anticipado', '2026-10')).resolves.toMatchObject({
    ajustePago: { tipos: { '2026-09': 'normal', '2026-10': 'anticipado' } },
  });
  await apply('mover');
  await expect(apply('normal')).resolves.toMatchObject({ ajustePago: { ciclo: '2026-09', tipos: { '2026-09': 'normal' } } });
  await expect(apply('restaurar')).resolves.toMatchObject({ ajustePago: null, fecha: '2026-08-23', monto: 700 });
  Object.assign(row, { metodoPago: 'credito', concepto: 'cashback', tarjeta: 'io', monto: -30 });
  await expect(apply('mover')).resolves.toMatchObject({ ajustePago: { ciclo: '2026-09' }, monto: -30 });
  row.concepto = 'comida';
  await expect(apply('normal')).rejects.toThrow(BadRequestException);
});
