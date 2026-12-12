import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SchedulesService } from './schedules.service';
import { SchedulesController } from './schedules.controller';
import { ScheduledCharge } from './scheduled-charge.entity';
import { Gasto } from '../gastos/entities/gasto.entity';
import { LoansController } from './loans.controller';
import { LoansService } from './loans.service';

@Module({
  imports: [TypeOrmModule.forFeature([ScheduledCharge, Gasto])],
  providers: [SchedulesService, LoansService],
  controllers: [SchedulesController, LoansController],
  exports: [LoansService],
})
export class SchedulesModule {}

