import { BadRequestException } from '@nestjs/common';
import { IsIn, IsNumber, IsOptional } from 'class-validator';

export type EntregaMedio = 'taxi' | 'metropolitano';

/** Pasaje fijo de un viaje en Metropolitano, en soles. Igual que en frontend/utils/entrega.js. */
export const COSTO_METROPOLITANO = 7;

/** Lo que costó realmente un viaje. Sin medio = quitar lo registrado. */
export class EntregaRealDto {
  @IsOptional() @IsIn(['taxi', 'metropolitano'])
  medio?: EntregaMedio | null;

  @IsOptional() @IsNumber()
  costo?: number | null;
}

/** El Metropolitano siempre cuesta lo mismo; en taxi el importe es obligatorio. */
export function entregaReal(value?: EntregaRealDto | null): { entregaMedio: EntregaMedio | null; entregaCosto: number | null } {
  const medio = value?.medio || null;
  if (!medio) return { entregaMedio: null, entregaCosto: null };
  if (medio === 'metropolitano') return { entregaMedio: medio, entregaCosto: COSTO_METROPOLITANO };
  if (medio !== 'taxi') throw new BadRequestException('Elige taxi o Metropolitano para el delivery.');
  const costo = Math.round(Number(value?.costo) * 100) / 100;
  if (!Number.isFinite(costo) || costo <= 0 || costo > 100000) throw new BadRequestException('Ingresa cuánto costó el taxi.');
  return { entregaMedio: medio, entregaCosto: costo };
}

/** Reparte el costo de un solo viaje entre varios productos sin perder céntimos. */
export function repartirEntrega(costo: number, partes: number): number[] {
  const centimos = Math.round(costo * 100);
  const base = Math.floor(centimos / partes);
  return Array.from({ length: partes }, (_, i) => (base + (i < centimos - base * partes ? 1 : 0)) / 100);
}
