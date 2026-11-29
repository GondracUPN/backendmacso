import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Wallet } from './wallet.entity';
import { Repository } from 'typeorm';

@Injectable()
export class WalletService {
  constructor(
    @InjectRepository(Wallet) private readonly repo: Repository<Wallet>,
  ) {}

  async getOrCreate(userId: number) {
    const wallet = await this.repo.findOne({ where: { userId } });
    if (wallet) return wallet;
    await this.repo.createQueryBuilder().insert().values({ userId }).orIgnore().execute();
    return this.repo.findOneByOrFail({ userId });
  }

  async upsert(userId: number, pen: number, usd: number) {
    const w = await this.getOrCreate(userId);
    w.efectivoPen = (Number(pen) || 0).toFixed(2);
    w.efectivoUsd = (Number(usd) || 0).toFixed(2);
    return this.repo.save(w);
  }
}
