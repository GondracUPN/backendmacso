// src/gastos/gastos.controller.ts
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { GastosService } from './gastos.service';
import { VentaService } from '../venta/venta.service';
import { CreateGastoDto } from './dto/create-gasto.dto';
import { UpdateGastoDto } from './dto/update-gasto.dto';
import { CreateDevolucionPrestamoDto, CreatePrestamoClienteDto, UpdatePrestamoPersonaDto } from './dto/prestamo-cliente.dto';
import { CrearDeudaManualDto, PagoDeudaManualDto } from './dto/deuda-manual.dto';
import { UpsertGastoBudgetDto } from './dto/upsert-gasto-budget.dto';
import { UpsertBolsaInvestmentDto } from './dto/upsert-bolsa-investment.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CurrentUser,
  JwtUserPayload,
} from '../auth/decorators/current-user.decorator';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('gastos')
export class GastosController {
  constructor(private readonly svc: GastosService, private readonly ventaService: VentaService) {}

  // Cualquier usuario: sus propios gastos
  @Get()
  async findMine(@CurrentUser() user: JwtUserPayload) {
    return this.ventaService.describirDeudasCliente(await this.svc.findAllByUser(user.userId));
  }

  // ADMIN: ver todos, o filtrar por ?userId=#
  @Roles('admin')
  @Get('all')
  async findAll(@Query('userId') userId?: string) {
    const rows = userId ? await this.svc.findAllByUser(Number(userId)) : await this.svc.findAll();
    return this.ventaService.describirDeudasCliente(rows);
  }

  @Get('budget')
  getBudget(
    @CurrentUser() user: JwtUserPayload,
    @Query('month') month: string,
    @Query('userId') userId?: string,
  ) {
    return this.svc.getBudget(user.userId, user.role, month, userId ? Number(userId) : undefined);
  }

  @Post('budget')
  upsertBudget(
    @CurrentUser() user: JwtUserPayload,
    @Body() dto: UpsertGastoBudgetDto,
    @Query('userId') userId?: string,
  ) {
    return this.svc.upsertBudget(user.userId, user.role, dto, userId ? Number(userId) : undefined);
  }

  @Get('bolsa-registro')
  getBolsaInvestments(
    @CurrentUser() user: JwtUserPayload,
    @Query('userId') userId?: string,
  ) {
    return this.svc.findBolsaInvestments(user.userId, user.role, userId ? Number(userId) : undefined);
  }

  @Patch('sale-income/:id')
  async updateSaleIncome(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { paymentAmount?: number; paymentCount?: number; paidAt?: string; exchangeRate?: number; bank?: string; cancelPaymentIndex?: number },
  ) {
    await this.svc.findOneAuth(user.userId, user.role, id);
    const saved = await this.ventaService.updateSaleIncomePayment(id, body);
    return (await this.ventaService.describirDeudasCliente([saved]))[0];
  }

  // Cada usuario ve las suyas; el admin, las de todos con su dueño.
  @Get('deudas/eliminadas')
  findDeudasEliminadas(@CurrentUser() user: JwtUserPayload) {
    return this.svc.findDeudasEliminadas(user.userId, user.role);
  }

  @Post('deudas/:id/restaurar')
  restaurarDeuda(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.restaurarDeuda(user.userId, user.role, id);
  }

  @Post('deudas')
  createDeudaManual(@CurrentUser() user: JwtUserPayload, @Body() dto: CrearDeudaManualDto, @Query('userId') userId?: string) {
    return this.svc.createDeudaManual(user.userId, user.role, dto, userId ? Number(userId) : undefined);
  }

  @Post('deudas/:id/pagos')
  addPagoDeudaManual(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: PagoDeudaManualDto) {
    return this.svc.addPagoDeudaManual(user.userId, user.role, id, dto);
  }

  @Delete('deudas/:id/pagos/:index')
  removePagoDeudaManual(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return this.svc.removePagoDeudaManual(user.userId, user.role, id, index);
  }

  @Delete('deudas/:id')
  removeDeudaManual(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.removeDeudaManual(user.userId, user.role, id);
  }

  @Post('prestamos-cliente')
  createPrestamoCliente(
    @CurrentUser() user: JwtUserPayload,
    @Body() dto: CreatePrestamoClienteDto,
    @Query('userId') userId?: string,
  ) {
    return this.svc.createPrestamoCliente(user.userId, user.role, dto, userId ? Number(userId) : undefined);
  }

  @Post('prestamos-cliente/:id/devoluciones')
  addDevolucionPrestamo(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateDevolucionPrestamoDto,
  ) {
    return this.svc.addDevolucionPrestamo(user.userId, user.role, id, dto);
  }

  @Patch('prestamos-cliente/:id/persona')
  updatePrestamoPersona(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePrestamoPersonaDto,
  ) {
    return this.svc.updatePrestamoPersona(user.userId, user.role, id, dto.persona);
  }

  @Patch('prestamos-cliente/:id/archivar')
  archivePrestamoCliente(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.archivePrestamoCliente(user.userId, user.role, id);
  }

  @Delete('prestamos-cliente/devoluciones/:id')
  removeDevolucionPrestamo(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.removeDevolucionPrestamo(user.userId, user.role, id);
  }

  @Delete('prestamos-cliente/:id')
  removePrestamoCliente(@CurrentUser() user: JwtUserPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.removePrestamoCliente(user.userId, user.role, id);
  }

  @Post('bolsa-registro')
  upsertBolsaInvestment(
    @CurrentUser() user: JwtUserPayload,
    @Body() dto: UpsertBolsaInvestmentDto,
    @Query('userId') userId?: string,
  ) {
    return this.svc.upsertBolsaInvestment(user.userId, user.role, dto, userId ? Number(userId) : undefined);
  }

  @Delete('bolsa-registro/:month')
  removeBolsaInvestment(
    @CurrentUser() user: JwtUserPayload,
    @Param('month') month: string,
    @Query('userId') userId?: string,
  ) {
    return this.svc.removeBolsaInvestment(user.userId, user.role, month, userId ? Number(userId) : undefined);
  }

  // Obtener un gasto por id (propio o admin)
  @Get(':id')
  async getOne(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return (await this.ventaService.describirDeudasCliente([await this.svc.findOneAuth(user.userId, user.role, id)]))[0];
  }

  @Post()
  create(
    @CurrentUser() user: JwtUserPayload,
    @Body() dto: CreateGastoDto,
    @Query('userId') userId?: string,
  ) {
    const requestedUserId = userId ? Number(userId) : undefined;
    const targetUserId =
      user.role === 'admin' && requestedUserId && Number.isInteger(requestedUserId)
        ? requestedUserId
        : user.userId;
    return this.svc.create(targetUserId, dto);
  }

  @Patch(':id/ajuste-pago')
  ajustarPago(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { ciclo: string; accion: string },
  ) {
    return this.svc.ajustarPago(user.userId, user.role, id, body?.ciclo, body?.accion);
  }

  // Asigna manualmente una compra con crédito a otra facturación (null = según su fecha)
  @Patch(':id/ciclo')
  setCiclo(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { cicloOverride?: string | null },
  ) {
    return this.svc.setCicloOverride(user.userId, user.role, id, body?.cicloOverride ?? null);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateGastoDto,
  ) {
    return this.svc.update(user.userId, user.role, id, dto); // <-- usar user.userId
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: JwtUserPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user.userId, user.role, id); // <-- usar user.userId
  }
}
