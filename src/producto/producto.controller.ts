import { UseGuards } from '@nestjs/common';
// src/producto/producto.controller.ts
import { Controller, Post, Get, Patch, Param, Body, Delete, HttpException, HttpStatus, Query } from "@nestjs/common";
import { ProductoService } from './producto.service';
import { CreateProductoDto } from './dto/create-producto.dto';
import { CreateProductoLoteDto } from './dto/create-producto-lote.dto';
import { CotizarEnvioProductoDto, UpdateProductoDto } from './dto/update-producto.dto';
import { EntregaCompraDto, ResumenEntregaDto } from './dto/entrega-compra.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('productos')
export class ProductoController {
  constructor(private readonly productoService: ProductoService) {}

  // Escrituras comerciales reservadas a administración.
  @Roles('admin')
  @Post()
  create(@Body() dto: CreateProductoDto) {
    return this.productoService.create(dto);
  }

  @Roles('admin')
  @Post('lote')
  createLote(@Body() dto: CreateProductoLoteDto) {
    return this.productoService.createLote(dto);
  }

  // Listado público para catálogo/front
  @Get()
    async findAll() {
    try {
      const res = await this.productoService.findAll();
      return res;
    } catch (e: any) {
      // Exponer detalle en logs y retornar mensaje útil al cliente
      // Posible causa: columnas con acentos en DB (e.g., "tamaño")
      console.error('[GET /productos] error:', e);
      throw new HttpException(
        { message: 'Error al listar productos', error: String(e?.message || e) },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // KPIs rápidos para gestión (disponibles, vendidos, total ventas, ganancia total)
  @Get('stats')
    async stats(@Query('refresh') refresh?: string) {
    if (refresh === 'true') return this.productoService.stats();
    return this.productoService.statsCached();
  }

  // Resumen completo para gestiÇün de productos
  @Get('resumen')
    async resumen(@Query('refresh') refresh?: string, @Query('anio') anio?: string) {
    return this.productoService.resumenCached(refresh === 'true', anio);
  }

  // Sincroniza al Catálogo todos los productos disponibles (recogidos y sin venta)
  @Roles('admin')
  @Post('catalog-sync')
  async catalogSync() {
    return this.productoService.syncDisponiblesConCatalogo();
  }

  @Roles('admin')
  @Post('catalog-sync/recalculate')
  async recalculateCatalogInventory() {
    return this.productoService.syncDisponiblesConCatalogo(true);
  }

  @Get('catalog-pending')
  catalogPending() {
    return this.productoService.findPendientesCatalogo(false, true);
  }

  @Roles('admin')
  @Post('recalcular-envios-nueva-tarifa')
  async recalcularEnviosNuevaTarifa(@Body() body?: { cutoffDate?: string }) {
    return this.productoService.recalcularEnviosNuevaTarifa(body?.cutoffDate);
  }

  @Get('delivery/resumen')
  resumenEntregas(@Query() dto: ResumenEntregaDto) {
    return this.productoService.resumenEntregas(dto);
  }

  @Roles('admin')
  @Patch('delivery')
  registrarEntrega(@Body() dto: EntregaCompraDto) {
    return this.productoService.registrarEntrega(dto);
  }

  @Get('personal-eshopex')
  personalEshopex() {
    return this.productoService.findPersonalEshopex();
  }

  @Roles('admin')
  @Post('personal-eshopex')
  guardarPersonalEshopex(@Body() body: any) {
    return this.productoService.upsertPersonalEshopex(body);
  }

  @Roles('admin')
  @Patch('personal-eshopex/:id')
  actualizarPersonalEshopex(@Param('id') id: string, @Body() body: any) {
    return this.productoService.updatePersonalEshopex(+id, body);
  }

  @Roles('admin')
  @Delete('personal-eshopex/:id')
  borrarPersonalEshopex(@Param('id') id: string) {
    return this.productoService.removePersonalEshopex(+id);
  }

  @Roles('admin')
  @Patch(':id/despacho-casillero')
  marcarDespachoCasillero(@Param('id') id: string) {
    return this.productoService.marcarDespachoCasillero(+id);
  }

  @Roles('admin')
  @Patch(':id/despacho-casillero/anular')
  anularDespachoCasillero(@Param('id') id: string) {
    return this.productoService.anularDespachoCasillero(+id);
  }

  @Roles('admin')
  @Get(':id/cotizar-envio')
  cotizarEnvio(@Param('id') id: string, @Query() dto: CotizarEnvioProductoDto) {
    return this.productoService.cotizarEnvio(+id, dto);
  }

  // Editar producto (sin auth para flujo Servicios)
  @Roles('admin')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateProductoDto) {
    return this.productoService.update(+id, dto);
  }

  // Solo admin borra
  @Roles('admin')
  @Post(':id/archivar')
  archivar(@Param('id') id: string, @Body() dto: { motivo: string }) {
    return this.productoService.archivar(+id, dto.motivo);
  }

  @Roles('admin')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.productoService.remove(+id);
  }
}
