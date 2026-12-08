import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  ForbiddenException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CatalogService } from './catalog.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CurrentUser,
  JwtUserPayload,
} from '../auth/decorators/current-user.decorator';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('catalog')
export class CatalogController {
  constructor(private readonly svc: CatalogService) {}

  @Get('product-options')
  productOptions() {
    return this.svc.listProductOptions();
  }

  @Get('expense-concepts')
  expenseConcepts(@CurrentUser() user: JwtUserPayload, @Query('userId') rawUserId?: string) {
    if (rawUserId === undefined) return this.svc.listExpenseConcepts(user.userId);
    const userId = Number(rawUserId);
    if (!/^\d+$/.test(rawUserId) || !Number.isSafeInteger(userId) || userId < 1 || userId > 2147483647) {
      throw new BadRequestException('Cuenta inválida.');
    }
    if (userId !== user.userId && user.role !== 'admin') throw new ForbiddenException('No autorizado.');
    return this.svc.listExpenseConcepts(userId);
  }

  @Get()
  all(@CurrentUser() user: JwtUserPayload) {
    return this.svc.listAll(user?.userId);
  }

  @Roles('admin')
  @Post('product-options')
  createProductOption(@Body() dto: any) {
    return this.svc.createProductOption(dto);
  }

  @Post('expense-concepts')
  createExpenseConcept(@Body() dto: any, @CurrentUser() user: JwtUserPayload) {
    return this.svc.createExpenseConcept(dto, user.userId);
  }

  @Delete('expense-concepts/:id')
  disableExpenseConcept(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtUserPayload) {
    return this.svc.disableExpenseConcept(id, user.userId);
  }

  @Roles('admin')
  @Delete('items/:id')
  disable(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtUserPayload,
  ) {
    return this.svc.disable(id, user?.userId);
  }
}
