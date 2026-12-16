import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { GastosService } from './gastos.service';

const INTERVALO_MS = 10 * 60_000;

/** Borra definitivamente las deudas manuales y préstamos cuyo plazo de recuperación ya venció. */
@Injectable()
export class DeudasPurgaService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private readonly logger = new Logger(DeudasPurgaService.name);
  constructor(private readonly gastos: GastosService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => {
      void this.gastos.purgarDeudasEliminadas()
        .catch(() => this.logger.warn('No se pudieron purgar las deudas eliminadas; se reintentará.'));
    };
    this.timer = setInterval(run, INTERVALO_MS);
    this.timer.unref();
    run();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}
