import { BadRequestException, Body, Controller, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, JwtUserPayload } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateLoanDto, LoanDto, PayLoanDto } from './dto/loan.dto';
import { LoansService } from './loans.service';

@Controller('schedules/loans')
@UseGuards(JwtAuthGuard)
export class LoansController {
  constructor(private readonly loans: LoansService) {}

  @Post()
  create(@CurrentUser() user: JwtUserPayload, @Body() dto: CreateLoanDto, @Query('userId') target?: string) {
    return this.loans.create(this.owner(user, target), dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: LoanDto, @Query('userId') target?: string) {
    return this.loans.update(this.owner(user, target), id, dto);
  }

  @Post(':id/payments')
  pay(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: PayLoanDto, @Query('userId') target?: string) {
    return this.loans.pay(this.owner(user, target), id, dto);
  }

  private owner(user: JwtUserPayload, target?: string): number {
    if (!target || user.role !== 'admin') return user.userId;
    const id = Number(target);
    if (!/^\d+$/.test(target) || id < 1 || id > 2_147_483_647) throw new BadRequestException('Usuario inválido.');
    return id;
  }
}
