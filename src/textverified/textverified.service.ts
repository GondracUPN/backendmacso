import {
  BadGatewayException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const API = 'https://www.textverified.com/api/pub/v2';

interface TextVerifiedSms {
  id: string;
  to: string;
  from?: string | null;
  createdAt: string;
  smsContent?: string | null;
  parsedCode?: string | null;
}

export interface SmsInbox {
  number: string;
  messages: Array<Omit<TextVerifiedSms, 'to'>>;
}

function localUsNumber(number: string): string {
  return number.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
}

@Injectable()
export class TextVerifiedService {
  private bearer?: { token: string; expiresAt: number };
  private pending?: Promise<SmsInbox>;
  private retryAfter = 0;

  constructor(private readonly config: ConfigService) {}

  messages(): Promise<SmsInbox> {
    if (!this.pending) {
      this.pending = this.loadMessages().finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }

  private async loadMessages(): Promise<SmsInbox> {
    const username = this.config.get<string>('TEXTVERIFIED_API_USERNAME')?.trim();
    const key = this.config.get<string>('TEXTVERIFIED_API_KEY')?.trim();
    const number = localUsNumber(this.config.get<string>('TEXTVERIFIED_RENTAL_NUMBER') ?? '');
    if (!username || !key || !/^\d{10}$/.test(number)) {
      throw new ServiceUnavailableException({
        code: 'TEXTVERIFIED_NOT_CONFIGURED',
        message: 'Configura el correo, la clave API y el número alquilado de TextVerified en el servidor.',
      });
    }

    const path = `/sms?${new URLSearchParams({ to: number })}`;
    const read = async () => this.request(path, {
      headers: { Authorization: `Bearer ${await this.token(username, key)}` },
    });
    let response = await read();
    if (response.status === 401) {
      this.bearer = undefined;
      response = await read();
    }
    if (!response.ok) throw new BadGatewayException('TextVerified no pudo entregar los mensajes.');

    const page = await response.json().catch(() => null) as { data?: TextVerifiedSms[] } | null;
    if (!Array.isArray(page?.data)) {
      throw new BadGatewayException('TextVerified devolvió una respuesta inesperada.');
    }

    const messages = page.data
      .filter((sms) => typeof sms?.id === 'string' && typeof sms.to === 'string' &&
        localUsNumber(sms.to) === number && Number.isFinite(Date.parse(sms.createdAt)))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(({ id, from, createdAt, smsContent, parsedCode }) => ({ id, from, createdAt, smsContent, parsedCode }));
    return { number: `+1${number}`, messages };
  }

  private async token(username: string, key: string): Promise<string> {
    if (this.bearer && this.bearer.expiresAt > Date.now() + 30_000) {
      return this.bearer.token;
    }
    const response = await this.request('/auth', {
      method: 'POST',
      headers: { 'X-API-USERNAME': username, 'X-API-KEY': key },
    });
    if ([400, 401, 403].includes(response.status)) {
      throw new BadGatewayException({
        code: 'TEXTVERIFIED_INVALID_CREDENTIALS',
        message: 'TextVerified rechazó la conexión. Revisa el correo y la clave API.',
      });
    }
    if (!response.ok) throw new BadGatewayException('TextVerified no pudo iniciar sesión.');

    const auth = await response.json().catch(() => null) as { token?: string; expiresAt?: string } | null;
    const expiresAt = Date.parse(auth?.expiresAt ?? '');
    if (!auth?.token || !Number.isFinite(expiresAt)) {
      throw new BadGatewayException('TextVerified devolvió una sesión inesperada.');
    }
    this.bearer = { token: auth.token, expiresAt };
    return auth.token;
  }

  private async request(path: string, options: RequestInit): Promise<Response> {
    if (Date.now() < this.retryAfter) {
      throw new HttpException('TextVerified pidió esperar antes de consultar de nuevo.', 429);
    }
    const response = await fetch(`${API}${path}`, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    }).catch(() => {
      throw new BadGatewayException('No se pudo conectar con TextVerified.');
    });
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const seconds = Number(retryAfter);
      const delay = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(retryAfter ?? '') - Date.now();
      this.retryAfter = Date.now() + Math.max(30_000, delay || 0);
      throw new HttpException('TextVerified pidió esperar antes de consultar de nuevo.', 429);
    }
    return response;
  }
}
