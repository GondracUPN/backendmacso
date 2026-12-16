import { AnalyticsService } from './analytics.service';
import { Controller, ForbiddenException, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser, JwtUserPayload } from '../auth/decorators/current-user.decorator';

/** Un usuario normal solo ve su propio vendedor; el administrador, el que pida. */
const sellerScope = (user?: JwtUserPayload, vendedor?: string) => {
  if (user?.role === 'admin') return vendedor;
  const username = String(user?.username || '').toLowerCase();
  if (username.includes('renato')) return 'Renato';
  if (username.includes('gonzalo')) return 'Gonzalo';
  throw new ForbiddenException('No se pudo determinar el vendedor autorizado.');
};

// Todo /analytics expone ventas, costos y márgenes: exige sesión en cada ruta.
@Controller('analytics')
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly svc: AnalyticsService) {}

  @Get('summary')
  async summary(
    @Query('fromCompra') fromCompra?: string,
    @Query('toCompra') toCompra?: string,
    @Query('fromVenta') fromVenta?: string,
    @Query('toVenta') toVenta?: string,
    @Query('tipo') tipo?: string,
    @Query('gama') gama?: string,
    @Query('procesador') procesador?: string,
    @Query('pantalla') pantalla?: string,
    @Query('estadoTracking') estadoTracking?: string,
    @Query('vendedor') vendedor?: string,
    @Query('transportista') transportista?: string,
    @Query('casillero') casillero?: string,
    @Query('lateDays') lateDays?: string,
    @Query('aging15') aging15?: string,
    @Query('aging30') aging30?: string,
    @Query('aging60') aging60?: string,
    @Query('marginThreshold') marginThreshold?: string,
    @Query('refresh') refresh?: string,
  ) {
    // If refresh=true, bypass cache and recompute now
    if (refresh === 'true') {
      return this.svc.summary({
        fromCompra,
        toCompra,
        fromVenta,
        toVenta,
        tipo,
        gama,
        procesador,
        pantalla,
        estadoTracking,
        vendedor,
        transportista,
        casillero,
        lateDays: lateDays ? Number(lateDays) : undefined,
        aging15: aging15 ? Number(aging15) : undefined,
        aging30: aging30 ? Number(aging30) : undefined,
        aging60: aging60 ? Number(aging60) : undefined,
        marginThreshold: marginThreshold ? Number(marginThreshold) : undefined,
      });
    }

    // Serve fast using SWR cache; background revalidate updates stats
    return this.svc.summaryCached({
      fromCompra,
      toCompra,
      fromVenta,
      toVenta,
      tipo,
      gama,
      procesador,
      pantalla,
      estadoTracking,
      vendedor,
      transportista,
      casillero,
      lateDays: lateDays ? Number(lateDays) : undefined,
      aging15: aging15 ? Number(aging15) : undefined,
      aging30: aging30 ? Number(aging30) : undefined,
      aging60: aging60 ? Number(aging60) : undefined,
      marginThreshold: marginThreshold ? Number(marginThreshold) : undefined,
    });
  }

  @Get('profit')
  async profit(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('groupBy') groupBy?: 'day' | 'month' | 'year',
    @Query('type') type?: string,
    @Query('tipo') tipo?: string,
    @Query('gama') gama?: string,
    @Query('procesador') procesador?: string,
    @Query('pantalla') pantalla?: string,
    @Query('vendedor') vendedor?: string,
  ) {
    return this.svc.profit({
      from,
      to,
      groupBy: (groupBy || 'month') as any,
      type,
      tipo,
      gama,
      procesador,
      pantalla,
      vendedor,
    });
  }

  @Get('finance')
  async finance(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('groupBy') groupBy?: 'day' | 'month' | 'year',
    @Query('tipo') tipo?: string,
    @Query('gama') gama?: string,
    @Query('procesador') procesador?: string,
    @Query('pantalla') pantalla?: string,
    @Query('estado') estado?: string,
    @Query('ram') ram?: string,
    @Query('ssd') ssd?: string,
    @Query('estadoTracking') estadoTracking?: string,
    @Query('vendedor') vendedor?: string,
    @Query('budget') budget?: string,
    @Query('strategy') strategy?: 'profit' | 'speed' | 'balanced',
    @CurrentUser() user?: JwtUserPayload,
  ) {
    const scopedSeller = sellerScope(user, vendedor);
    return this.svc.financialDashboard({ from, to, groupBy, tipo, gama, procesador, pantalla, estado, ram, ssd, estadoTracking, vendedor: scopedSeller, budget: budget ? Number(budget) : undefined, strategy });
  }

  @Get('profit/compare')
  async profitCompare(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('type') type?: string,
    @Query('tipo') tipo?: string,
    @Query('gama') gama?: string,
    @Query('procesador') procesador?: string,
    @Query('pantalla') pantalla?: string,
    @Query('vendedor') vendedor?: string,
  ) {
    return this.svc.profitCompare({
      from,
      to,
      type,
      tipo,
      gama,
      procesador,
      pantalla,
      vendedor,
    });
  }

  @Get('sunat/regimenes')
  async regimenes(@Query('from') from?: string, @Query('to') to?: string, @Query('vendedor') vendedor?: string, @CurrentUser() user?: JwtUserPayload) {
    return this.svc.regimenes({ from, to, vendedor: sellerScope(user, vendedor) });
  }

  @Get('sunat/exchange-rate')
  async sunatExchangeRate(@Query('date') date?: string) {
    return this.svc.sunatExchangeRate(date);
  }
}


