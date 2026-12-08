import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

const repoMock = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  create: jest.fn((value) => value),
  save: jest.fn(async (value) => value),
});

describe('CatalogService: conceptos de gasto por usuario', () => {
  it('lista solo los conceptos del dueño solicitado', async () => {
    const repo = repoMock();
    await new CatalogService(repo as any).listExpenseConcepts(7);
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { kind: 'expense_concept', active: true, ownerUserId: 7 },
      }),
    );
  });

  it('sin dueño no expone entradas anteriores del catálogo', async () => {
    const repo = repoMock();
    await expect(new CatalogService(repo as any).listExpenseConcepts()).resolves.toEqual([]);
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('el concepto creado pertenece a quien lo crea; las opciones de producto siguen siendo generales', async () => {
    const repo = repoMock();
    const svc = new CatalogService(repo as any);
    const concepto = await svc.createExpenseConcept(
      { label: 'Gimnasio', appliesDebit: true },
      7,
    );
    expect(concepto).toMatchObject({
      kind: 'expense_concept',
      value: 'gimnasio',
      ownerUserId: 7,
    });
    const opcion = await svc.createProductOption({
      productType: 'ipad',
      family: 'Air',
      value: 'M2',
    });
    expect(opcion.ownerUserId).toBeUndefined();
  });

  it('valida el concepto por cuenta y método de pago', async () => {
    const repo = repoMock();
    repo.findOne.mockResolvedValueOnce({ appliesDebit: true, appliesCredit: false });
    const svc = new CatalogService(repo as any);
    await expect(
      svc.isExpenseConceptAllowed('Gimnasio', 'debito', 7),
    ).resolves.toBe(true);
    expect(repo.findOne).toHaveBeenCalledWith({ where: {
      kind: 'expense_concept', value: 'gimnasio', active: true, ownerUserId: 7, appliesDebit: true,
    } });
    await expect(
      svc.isExpenseConceptAllowed('Gimnasio', 'debito', 8),
    ).resolves.toBe(false);
  });

  it('un cliente crea para sí mismo y solo un administrador consulta conceptos de otra cuenta', async () => {
    const repo = repoMock();
    const controller = new CatalogController(new CatalogService(repo as any));
    const user = { userId: 7, username: 'cliente', role: 'user' } as const;
    const admin = { userId: 1, username: 'admin', role: 'admin' } as const;
    await expect(controller.createExpenseConcept({ label: 'Taxi', appliesDebit: true, ownerUserId: 8 }, user))
      .resolves.toMatchObject({ ownerUserId: 7 });
    expect(() => controller.expenseConcepts(user, '8')).toThrow(ForbiddenException);
    await controller.expenseConcepts(admin, '8');
    expect(repo.find).toHaveBeenLastCalledWith(expect.objectContaining({ where: { kind: 'expense_concept', active: true, ownerUserId: 8 } }));
  });

  it('solo desactiva por la ruta del cliente el concepto privado de su cuenta', async () => {
    const repo = repoMock();
    const svc = new CatalogService(repo as any);
    repo.findOne.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ id: 3, ownerUserId: 7, active: true });
    await expect(svc.disableExpenseConcept(3, 8)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.save).not.toHaveBeenCalled();
    await expect(svc.disableExpenseConcept(3, 7)).resolves.toMatchObject({ active: false });
    expect(repo.findOne).toHaveBeenLastCalledWith({ where: { id: 3, kind: 'expense_concept', ownerUserId: 7 } });
  });

  it('no permite desactivar el concepto privado de otro usuario', async () => {
    const repo = repoMock();
    repo.findOne.mockResolvedValue({
      id: 3,
      kind: 'expense_concept',
      ownerUserId: 7,
      active: true,
    });
    const svc = new CatalogService(repo as any);
    await expect(svc.disable(3, 8)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.save).not.toHaveBeenCalled();
    await expect(svc.disable(3, 7)).resolves.toMatchObject({ active: false });
  });
});
