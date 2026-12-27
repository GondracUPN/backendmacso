import { BadRequestException } from '@nestjs/common';
import { CardsService } from './cards.service';

describe('CardsService: orden de tarjetas', () => {
  const build = (owned: number[]) => {
    const qb: any = { execute: jest.fn(async () => ({ affected: owned.length })) };
    for (const method of ['update', 'set', 'where', 'andWhere', 'setParameters']) qb[method] = jest.fn(() => qb);
    const repo: any = {
      find: jest.fn(async () => owned.map((id) => ({ id }))),
      createQueryBuilder: jest.fn(() => qb),
    };
    return { service: new CardsService(repo, {} as any, {} as any, {} as any), repo, qb };
  };

  it('guarda el orden solo en las tarjetas del usuario', async () => {
    const { service, qb } = build([10, 20, 30]);
    await expect(service.saveOrder(7, [30, 10, 20])).resolves.toEqual({ ids: [30, 10, 20] });
    expect(qb.where).toHaveBeenCalledWith('user_id = :userId');
    expect(qb.setParameters).toHaveBeenCalledWith({ userId: 7, ids: [30, 10, 20] });
  });

  it.each([[[10, 99]], [[10, 10]], [[]], [['10']], [undefined], [[1.5]]])('rechaza una lista inválida: %j', async (ids) => {
    const { service, repo } = build([10, 20]);
    await expect(service.saveOrder(7, ids)).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('lista por el orden guardado y deja al final las tarjetas sin orden', async () => {
    const { service, repo } = build([]);
    await service.findMine(7);
    expect(repo.find).toHaveBeenCalledWith({
      where: { userId: 7 }, order: { orden: { direction: 'ASC', nulls: 'LAST' }, id: 'ASC' },
    });
  });
});
