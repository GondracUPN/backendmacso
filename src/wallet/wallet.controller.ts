import { Controller, Get, Put, Body, Query, UseGuards } from '@nestjs/common';
import { WalletService } from './wallet.service';
import { LoansService } from '../schedules/loans.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  CurrentUser,
  JwtUserPayload,
} from '../auth/decorators/current-user.decorator';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('wallet')
export class WalletController {
  constructor(private readonly svc: WalletService, private readonly loans: LoansService) {}

  @Get()
  async get(
    @CurrentUser() user: JwtUserPayload,
    @Query('userId') userId?: string,
  ) {
    const uid = user.role === 'admin' && userId ? Number(userId) : user.userId;
    const [wallet, loans] = await Promise.all([this.svc.getOrCreate(uid), this.loans.list(uid)]);
    return { ...wallet, loans };
  }

  @Put()
  async put(
    @CurrentUser() user: JwtUserPayload,
    @Body() body: { efectivoPen?: number; efectivoUsd?: number },
  ) {
    const pen = Number(body?.efectivoPen ?? 0);
    const usd = Number(body?.efectivoUsd ?? 0);
    return this.svc.upsert(user.userId, pen, usd);
  }
}
