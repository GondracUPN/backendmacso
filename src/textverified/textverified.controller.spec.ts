import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { TextVerifiedModule } from './textverified.module';

describe('TextVerified SMS inbox', () => {
  let app: INestApplication;
  const path = '/textverified/messages';
  const secret = 'textverified-test-secret';
  const jwt = new JwtService({ secret });
  const token = (role: 'admin' | 'user') => jwt.sign({ sub: 1, username: 'test', role });

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [TextVerifiedModule],
      providers: [JwtStrategy],
    })
      .useMocker((provider) => provider === ConfigService ? new ConfigService({
        JWT_SECRET: secret,
        TEXTVERIFIED_API_USERNAME: 'test@example.com',
        TEXTVERIFIED_API_KEY: 'test-key',
        TEXTVERIFIED_RENTAL_NUMBER: '+1 (415) 555-0123',
      }) : undefined)
      .compile();
    app = testingModule.createNestApplication();
    await app.init();
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => app?.close());

  it('only returns SMS for the configured line to administrators', async () => {
    const newest = { id: 'latest', from: '12345', createdAt: '2026-11-28T15:00:00Z', parsedCode: '001200' };
    const older = { id: 'older', createdAt: '2026-11-28T14:00:00Z', smsContent: 'Mensaje anterior' };
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ token: 'provider-token', expiresAt: '2099-01-01T00:00:00Z' }))
      .mockResolvedValueOnce(Response.json({ data: [
        { ...older, to: '4155550123' },
        { ...newest, id: 'other-line', to: '4155550124' },
        { ...newest, to: '+14155550123' },
      ] }));

    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer()).get(path).auth(token('user'), { type: 'bearer' }).expect(403);
    expect(fetchMock).not.toHaveBeenCalled();

    await request(app.getHttpServer()).get(path).auth(token('admin'), { type: 'bearer' })
      .expect('Cache-Control', 'no-store')
      .expect(200, { number: '+14155550123', messages: [newest, older] });
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://www.textverified.com/api/pub/v2/auth', expect.objectContaining({
      method: 'POST',
      headers: { 'X-API-USERNAME': 'test@example.com', 'X-API-KEY': 'test-key' },
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://www.textverified.com/api/pub/v2/sms?to=4155550123', expect.objectContaining({
      headers: { Authorization: 'Bearer provider-token' },
    }));
  });
});
