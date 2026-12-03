import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
// src/tracking/tracking.controller.ts
import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Param,
  Body,
  Query,
  ParseIntPipe,
  NotFoundException,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { TrackingService } from './tracking.service';
import { CreateTrackingDto } from './dto/create-tracking.dto';
import { UpdateTrackingDto } from './dto/update-tracking.dto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ESHOPEX_CACHE_TTL_MS = 5 * 60 * 1000;
const eshopexCache = new Map<string, { ts: number; data: { status: string | null; date: string | null; time: string | null; items: Array<{ date: string; time: string; status: string; detail: string }> } }>();
const ESHOPEX_CARGA_CACHE_TTL_MS = 5 * 60 * 1000;
let eshopexCargaCache: { ts: number; data: Array<{ guia: string; estado: string; tienda: string; descripcion: string; peso: string; valor: string; fechaRecepcion: string; factura: string; fotos: string[]; account: string }> } | null = null;
const ESHOPEX_CASILLERO_BY_ACCOUNT: Record<string, string> = {
  'gongarc2001@gmail.com': 'Walter',
  'renato1carbajal@gmail.com': 'Renato',
  'limonimofelip@gmail.com': 'Christian',
  'dracgonic12@gmail.com': 'Alex',
  'renato1carbajal@outlook.com': 'MamaRen',
  'goneba2526@gmail.com': 'Jorge',
  'gondrac10@gmail.com': 'Kenny',
  'macsominus@gmail.com': 'Sebastian',
};

type EshopexAccount = { email: string; password: string };
type EshopexCargaRow = {
  guia: string;
  estado: string;
  tienda: string;
  descripcion: string;
  peso: string;
  valor: string;
  fechaRecepcion: string;
  factura: string;
  fotos: string[];
  account: string;
};
type EshopexCargaProgressStatus = 'idle' | 'running' | 'done' | 'error';
type EshopexCargaProgress = {
  status: EshopexCargaProgressStatus;
  startedAt: number | null;
  updatedAt: number | null;
  finishedAt: number | null;
  total: number;
  completed: number;
  remaining: number;
  currentAccount: string;
  currentCasillero: string;
  message: string;
  error: string | null;
};

const initialEshopexCargaProgress = (): EshopexCargaProgress => ({
  status: 'idle',
  startedAt: null,
  updatedAt: Date.now(),
  finishedAt: null,
  total: 0,
  completed: 0,
  remaining: 0,
  currentAccount: '',
  currentCasillero: '',
  message: '',
  error: null,
});

let eshopexCargaProgress: EshopexCargaProgress = initialEshopexCargaProgress();
let eshopexCargaInFlight: Promise<EshopexCargaRow[]> | null = null;

const getCasilleroByAccount = (email: string): string => {
  const key = String(email || '').trim().toLowerCase();
  if (!key) return '';
  return ESHOPEX_CASILLERO_BY_ACCOUNT[key] || '';
};

const setEshopexCargaProgress = (patch: Partial<EshopexCargaProgress>) => {
  eshopexCargaProgress = {
    ...eshopexCargaProgress,
    ...patch,
    updatedAt: Date.now(),
  };
};

const parseHiddenInputs = (html: string) => {
  const hidden: Record<string, string> = {};
  const re = /<input[^>]+type="hidden"[^>]*>/gi;
  const nameRe = /name="([^"]+)"/i;
  const valueRe = /value="([^"]*)"/i;
  const matches = html.match(re) || [];
  for (const raw of matches) {
    const name = raw.match(nameRe)?.[1];
    if (!name) continue;
    const value = raw.match(valueRe)?.[1] || '';
    hidden[name] = value;
  }
  return hidden;
};

const decodeHtml = (input: string) => {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
};

const stripTags = (input: string) => input.replace(/<[^>]*>/g, ' ');
const normalizeCell = (input: string) => decodeHtml(stripTags(input)).replace(/\s+/g, ' ').trim();

const fetchEshopexPublicStatus = async (code: string, useCache = true) => {
  const cleanCode = String(code || '').trim();
  const cached = eshopexCache.get(cleanCode);
  if (useCache && cached && Date.now() - cached.ts < ESHOPEX_CACHE_TTL_MS) {
    return cached.data;
  }
  const url = `https://usamybox.com/internacional/tracking_box.php?nrotrack=${encodeURIComponent(cleanCode)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`No se pudo consultar el tracking ${cleanCode}`);
  const html = await res.text();
  const items: Array<{ date: string; time: string; status: string; detail: string }> = [];
  const re = /<div class="tracking-item">[\s\S]*?<div class="tracking-date">([^<]+)<span>([^<]+)<\/span><\/div>[\s\S]*?<div class="tracking-content">([^<]+)<span>([^<]*)<\/span>/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    items.push({
      date: (match[1] || '').trim(),
      time: (match[2] || '').trim(),
      status: (match[3] || '').trim(),
      detail: (match[4] || '').trim(),
    });
  }
  const latest = items[0] || null;
  const data = {
    status: latest?.status || null,
    date: latest?.date || null,
    time: latest?.time || null,
    items,
  };
  eshopexCache.set(cleanCode, { ts: Date.now(), data });
  return data;
};

const parseEshopexCargaTable = (html: string, account: string): EshopexCargaRow[] => {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  const targets = tables.filter((table) => /No\.\s*de\s*Gu/i.test(table) || /Fecha\s*Recepci/i.test(table));
  const items: EshopexCargaRow[] = [];
  for (const target of targets) {
    const rows = target.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const cells: string[] = [];
      const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let match;
      while ((match = cellRe.exec(row)) !== null) {
        cells.push(match[1] || '');
      }
      if (!cells.length) continue;
      const clean = cells.map((c) => normalizeCell(c));
      if (clean.some((c) => /No\.\s*de\s*Gu/i.test(c))) continue;
      const guia = clean[0] || '';
      const guiaDigits = guia.replace(/\D+/g, '');
      if (guiaDigits.length < 6) continue;
      // Las cargas "En Miami Sin/Procesando Factura" incluyen columnas visuales
      // adicionales alrededor del estado y la factura. La fecha de recepcion es
      // el ancla estable: tienda, descripcion, peso y valor siempre la preceden.
      const dateIndex = clean.findIndex((cell) => (
        /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[\s/.-]+\d{1,2}[\s,/.-]+\d{4}$/i.test(cell)
        || /^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(cell)
      ));
      const commonStart = dateIndex >= 6 ? dateIndex - 4 : 2;
      items.push({
        guia,
        estado: clean[1] || '',
        tienda: clean[commonStart] || '',
        descripcion: clean[commonStart + 1] || '',
        peso: clean[commonStart + 2] || '',
        valor: clean[commonStart + 3] || '',
        fechaRecepcion: dateIndex >= 0 ? (clean[dateIndex] || '') : (clean[commonStart + 4] || ''),
        factura: dateIndex >= 0 ? (clean[dateIndex + 1] || '') : (clean[commonStart + 5] || ''),
        fotos: [],
        account,
      });
    }
  }
  // La tabla gvMerc esta paginada (10 guias por pagina) y solo recibimos la
  // primera pagina. La misma respuesta trae, en los modales "Detalle" de la
  // vista movil, TODAS las guias como pares etiqueta/valor; las agregamos para
  // no perder paquetes que caen en paginas 2..N.
  const seen = new Set(items.map((item) => item.guia));
  for (const row of parseEshopexCargaDetailModals(html, account)) {
    if (seen.has(row.guia)) continue;
    seen.add(row.guia);
    items.push(row);
  }
  return items;
};

const ESHOPEX_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "7/1/2026 12:00:00 AM" -> "Jul/01/2026" (mismo formato que la tabla paginada).
const normalizeEshopexDetailDate = (value: string) => {
  const match = String(value || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!match) return value;
  const month = ESHOPEX_MONTHS[Number(match[1]) - 1];
  if (!month) return value;
  return `${month}/${match[2].padStart(2, '0')}/${match[3]}`;
};

const normalizeEshopexDetailValor = (value: string) => {
  const raw = String(value || '').trim();
  const num = Number(raw.replace(/[$,\s]/g, ''));
  return raw && Number.isFinite(num) ? `$${num.toFixed(2)}` : raw;
};

const parseEshopexCargaDetailModals = (html: string, account: string): EshopexCargaRow[] => {
  const items: EshopexCargaRow[] = [];
  let current: Record<string, string> | null = null;
  const flush = () => {
    if (!current) return;
    const guia = current.guia || '';
    if (guia.replace(/\D+/g, '').length >= 6) {
      items.push({
        guia,
        estado: current.estado || '',
        tienda: current.tienda || '',
        descripcion: current.descripcion || '',
        peso: current.peso || '',
        valor: normalizeEshopexDetailValor(current.valor || ''),
        fechaRecepcion: normalizeEshopexDetailDate(current.fechaRecepcion || ''),
        factura: current.factura || '',
        fotos: [],
        account,
      });
    }
    current = null;
  };
  const pairRe = /<td[^>]*>([^<]*)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi;
  let match;
  while ((match = pairRe.exec(html)) !== null) {
    const label = normalizeCell(match[1] || '');
    const value = normalizeCell(match[2] || '');
    if (/^No\.\s*de\s*Gu/i.test(label)) {
      flush();
      current = { guia: value };
      continue;
    }
    if (!current) continue;
    if (/^Estado$/i.test(label)) current.estado = value;
    else if (/^Tienda$/i.test(label)) current.tienda = value;
    else if (/^Descripci/i.test(label)) current.descripcion = value;
    else if (/^Peso/i.test(label)) current.peso = value;
    else if (/^Valor/i.test(label)) current.valor = value;
    else if (/^Fecha\s*Recepci/i.test(label)) current.fechaRecepcion = value;
    else if (/^Factura$/i.test(label)) {
      current.factura = value;
      flush();
    }
  }
  flush();
  return items;
};

const hasEshopexCargaTable = (html: string): boolean => {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  return tables.some((table) => /No\.\s*de\s*Gu/i.test(table) || /Fecha\s*Recepci/i.test(table));
};

const readEnvVarFromFile = (key: string): { value: string | null; source: string | null } => {
  const candidates = [
    join(process.cwd(), 'backend', '.env'),
    join(process.cwd(), '.env'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (!trimmed.startsWith(key + '=')) continue;
        let value = trimmed.slice(key.length + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        return { value, source: filePath };
      }
    } catch {
      // ignore file read errors
    }
  }
  return { value: null, source: null };
};

let lastEshopexEnvSource: { source: string; length: number } = { source: 'none', length: 0 };

const parseAccountsRaw = (raw: string): EshopexAccount[] => {
  const value = String(raw || '').trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => ({
          email: String(item?.email || '').trim(),
          password: String(item?.password || '').trim(),
        }))
        .filter((item) => item.email && item.password);
    }
  } catch {
    // fall back to line parsing
  }

  const parts = value.split(/\s*[;\n]\s*/).map((p) => p.trim()).filter(Boolean);
  const accounts: EshopexAccount[] = [];
  for (const part of parts) {
    const split = part.includes(',') ? part.split(',') : part.split(':');
    const email = (split[0] || '').trim();
    const password = (split[1] || '').trim();
    if (email && password) accounts.push({ email, password });
  }
  return accounts;
};

const parseAccountsEnv = (): EshopexAccount[] => {
  const fromProcess = process.env.ESHOPEX_ACCOUNTS || '';
  const fromFile = readEnvVarFromFile('ESHOPEX_ACCOUNTS');
  const processAccounts = parseAccountsRaw(fromProcess);
  const fileAccounts = parseAccountsRaw(fromFile.value || '');
  const merged = new Map<string, EshopexAccount>();

  for (const account of fileAccounts) {
    const key = account.email.toLowerCase();
    if (!key) continue;
    merged.set(key, account);
  }
  for (const account of processAccounts) {
    const key = account.email.toLowerCase();
    if (!key) continue;
    merged.set(key, account);
  }

  lastEshopexEnvSource = {
    source: fromProcess && fromFile.value
      ? `process.env+${fromFile.source || 'file'}`
      : fromProcess
        ? 'process.env'
        : (fromFile.source || 'not_found'),
    length: (fromProcess ? fromProcess.length : 0) + ((fromFile.value || '').length || 0),
  };
  console.log('[Eshopex] ESHOPEX_ACCOUNTS source:', lastEshopexEnvSource.source, 'len:', lastEshopexEnvSource.length);
  const accounts = Array.from(merged.values());
  console.log('[Eshopex] Parsed accounts count:', accounts.length);
  return accounts;
};

const getSetCookies = (res: any): string[] => {
  const headers: any = res.headers;
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const raw = res.headers.get('set-cookie');
  if (!raw) return [];
  return raw.split(/,(?=[^;]+?=)/).map((c) => c.trim()).filter(Boolean);
};

const mergeCookies = (jar: Map<string, string>, setCookies: string[]) => {
  for (const entry of setCookies) {
    const pair = entry.split(';')[0];
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!name) continue;
    if (value === '' && jar.has(name)) continue;
    jar.set(name, value);
  }
};

const cookieHeader = (jar: Map<string, string>) => {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
};

const fetchEshopexCarga = async (account: EshopexAccount): Promise<EshopexCargaRow[]> => {
  const baseHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-PE,es;q=0.9',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-User': '?1',
    'Sec-Fetch-Dest': 'document',
    'Cache-Control': 'max-age=0',
    'Pragma': 'no-cache',
  };

  const runFlow = async (
    baseUrl: string,
    loginUrl: string,
    dashboardUrl: string,
    rastreoUrls: string[],
  ): Promise<{ rows: EshopexCargaRow[]; loaded: boolean; rastreoLoc?: string | null; rastreoStatus: number }> => {
    const jar = new Map<string, string>();
    jar.set('userInfo', 'language=SP&country=PE');
    jar.set('Pais%5Fselected', 'PE');

    const fetchWithRedirect = async (url: string, init: any = {}, max = 5) => {
      let current = url;
      let last: Response | null = null;
      for (let i = 0; i < max; i += 1) {
        const headers = { ...(init.headers || {}) };
        if (!headers.Cookie && jar.size) {
          headers.Cookie = cookieHeader(jar);
        }
        const res = await fetch(current, { ...init, headers, redirect: 'manual' });
        mergeCookies(jar, getSetCookies(res));
        last = res;
        if (!(res.status >= 300 && res.status < 400)) return res;
        const loc = res.headers.get('location');
        if (!loc) return res;
        current = loc.startsWith('http') ? loc : new URL(loc, current).toString();
        const nextHeaders = { ...(init.headers || {}), Cookie: cookieHeader(jar) };
        init = { ...init, headers: nextHeaders };
      }
      return last as Response;
    };

    // Preload base country page to set country cookies
    await fetchWithRedirect(baseUrl, { headers: baseHeaders });
    console.log('[Eshopex] Cookie keys after base', account.email, Array.from(jar.keys()));

    const loginRes = await fetchWithRedirect(loginUrl, {
      headers: baseHeaders,
    });
    console.log('[Eshopex] Login page status for', account.email, loginRes.status, 'base:', baseUrl);
    const loginHtml = await loginRes.text();
    const hidden = parseHiddenInputs(loginHtml);
    console.log('[Eshopex] Hidden inputs found:', Object.keys(hidden).length);

    const form = new URLSearchParams();
    Object.entries(hidden).forEach(([k, v]) => form.set(k, v || ''));
    form.set('ctl00$ContentPlaceHolder1$txtEcode', account.email);
    form.set('ctl00$ContentPlaceHolder1$txtClave', account.password);
    form.set('ctl00$ContentPlaceHolder1$Button1', 'Entrar');

    const postRes = await fetchWithRedirect(loginUrl, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': 'https://www.eshopex.com',
        'Referer': loginUrl,
        'Cookie': cookieHeader(jar),
      },
      body: form.toString(),
    });
    console.log('[Eshopex] Login submit status for', account.email, postRes.status);
    console.log('[Eshopex] Cookie keys after login', account.email, Array.from(jar.keys()));
    const postHtml = await postRes.text();
    const loginFailed = /ContentPlaceHolder1_txtClave/i.test(postHtml);
    if (loginFailed) {
      console.log('[Eshopex] Login failed for', account.email);
      return { rows: [], loaded: false, rastreoStatus: 0 };
    }

    if (dashboardUrl) {
      await fetchWithRedirect(dashboardUrl, {
        headers: { ...baseHeaders, 'Referer': loginUrl },
      });
    }

    for (const rastreoUrl of rastreoUrls) {
      console.log('[Eshopex] Cookie header for rastreo', account.email, cookieHeader(jar));
      const rastreoRes = await fetchWithRedirect(rastreoUrl, {
        headers: { ...baseHeaders, 'Referer': dashboardUrl || loginUrl, 'Origin': 'https://www.eshopex.com' },
      });
      const rastreoLoc = rastreoRes.headers.get('location');
      console.log('[Eshopex] Rastreo status for', account.email, rastreoRes.status, 'loc:', rastreoLoc || '-', 'url:', rastreoUrl);
      const rastreoHtml = await rastreoRes.text();
      console.log('[Eshopex] Rastreo html snippet:', rastreoHtml.slice(0, 200).replace(/\s+/g, ' '));
      if (/ContentPlaceHolder1_txtClave/i.test(rastreoHtml)) {
        console.log('[Eshopex] Rastreo redirected to login for', account.email);
        continue;
      }
      const rows = parseEshopexCargaTable(rastreoHtml, account.email);
      console.log('[Eshopex] Rows parsed for', account.email, rows.length);
      if (rows.length || hasEshopexCargaTable(rastreoHtml)) {
        return { rows, loaded: true, rastreoLoc, rastreoStatus: rastreoRes.status };
      }
    }
    return { rows: [], loaded: false, rastreoLoc: null, rastreoStatus: 0 };
  };

  const peFlow = {
    baseUrl: 'https://www.eshopex.com/pe/',
    loginUrl: 'https://www.eshopex.com/pe/mi_cuenta.aspx',
    dashboardUrl: 'https://www.eshopex.com/pe/mi_cuenta2.aspx',
    rastreoUrls: [
      'https://www.eshopex.com/pe/Rasteo_Carga.aspx',
    ],
  };

  const usFlow = {
    baseUrl: 'https://www.eshopex.com/us/',
    loginUrl: 'https://www.eshopex.com/us/mi_cuenta.aspx',
    dashboardUrl: 'https://www.eshopex.com/us/mi_cuenta2.aspx',
    rastreoUrls: [
      'https://www.eshopex.com/us/Rasteo_Carga.aspx',
      'https://www.eshopex.com/us/Rastreo_Carga.aspx',
    ],
  };

  const first = await runFlow(peFlow.baseUrl, peFlow.loginUrl, peFlow.dashboardUrl, peFlow.rastreoUrls);
  if (first.rows.length) return first.rows;

  if (first.rastreoStatus >= 300 && first.rastreoStatus < 400 && first.rastreoLoc?.includes('/us')) {
    console.log('[Eshopex] PE rastreo redirected to /us, intentando flujo US');
  }

  const second = await runFlow(usFlow.baseUrl, usFlow.loginUrl, usFlow.dashboardUrl, usFlow.rastreoUrls);
  if (second.loaded) return second.rows;
  if (first.loaded) return first.rows;
  throw new Error(`Eshopex no devolvio una pagina de carga valida para ${account.email}`);
};

const toAbsoluteUrl = (loc: string, base: string) => {
  if (!loc) return '';
  if (/^https?:\/\//i.test(loc)) return loc;
  const clean = loc.replace(/^\.\/?/, '');
  if (/ConfirmCli\.aspx/i.test(clean) && !/confirmationpe\//i.test(clean) && !clean.startsWith('/')) {
    return `https://www.eshopex.com/confirmationpe/${clean}`;
  }
  try {
    return new URL(clean, base).toString();
  } catch {
    return clean;
  }
};

const extractConfirmUrl = (html: string, base: string) => {
  if (!html) return '';
  const direct = html.match(/https?:\/\/[^\s"'<>]*ConfirmCli\.aspx\?id=[^&"'<>]+&re=\d+/i);
  if (direct) return direct[0];
  const rel = html.match(/(?:\.\/)?ConfirmCli\.aspx\?id=([A-Za-z0-9]+)&re=(\d+)/i);
  if (rel) {
    return `https://www.eshopex.com/confirmationpe/ConfirmCli.aspx?id=${rel[1]}&re=${rel[2]}`;
  }
  const path = html.match(/\/confirmationpe\/ConfirmCli\.aspx\?id=([A-Za-z0-9]+)&re=(\d+)/i);
  if (path) {
    return `https://www.eshopex.com/confirmationpe/ConfirmCli.aspx?id=${path[1]}&re=${path[2]}`;
  }
  const action = html.match(/action="([^"]*ConfirmCli\.aspx\?id=[^"]+)"/i);
  if (action) return toAbsoluteUrl(action[1], base);
  return '';
};

const fetchEshopexPrePago = async (account: EshopexAccount): Promise<string> => {
  const baseHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-PE,es;q=0.9',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-User': '?1',
    'Sec-Fetch-Dest': 'document',
    'Cache-Control': 'max-age=0',
    'Pragma': 'no-cache',
  };

  const runFlow = async (
    baseUrl: string,
    loginUrl: string,
    dashboardUrl: string,
    saldoUrl: string,
  ): Promise<string> => {
    const jar = new Map<string, string>();
    jar.set('userInfo', 'language=SP&country=PE');
    jar.set('Pais%5Fselected', 'PE');

    const fetchWithRedirect = async (url: string, init: any = {}, max = 5) => {
      let current = url;
      let last: Response | null = null;
      for (let i = 0; i < max; i += 1) {
        const headers = { ...(init.headers || {}) };
        if (!headers.Cookie && jar.size) {
          headers.Cookie = cookieHeader(jar);
        }
        const res = await fetch(current, { ...init, headers, redirect: 'manual' });
        mergeCookies(jar, getSetCookies(res));
        last = res;
        if (!(res.status >= 300 && res.status < 400)) return res;
        const loc = res.headers.get('location');
        if (!loc) return res;
        current = loc.startsWith('http') ? loc : new URL(loc, current).toString();
        const nextHeaders = { ...(init.headers || {}), Cookie: cookieHeader(jar) };
        init = { ...init, headers: nextHeaders };
      }
      return last as Response;
    };

    await fetchWithRedirect(baseUrl, { headers: baseHeaders });

    const loginRes = await fetchWithRedirect(loginUrl, { headers: baseHeaders });
    const loginHtml = await loginRes.text();
    const hidden = parseHiddenInputs(loginHtml);
    if (!Object.keys(hidden).length) return '';

    const form = new URLSearchParams();
    Object.entries(hidden).forEach(([k, v]) => form.set(k, v || ''));
    form.set('ctl00$ContentPlaceHolder1$txtEcode', account.email);
    form.set('ctl00$ContentPlaceHolder1$txtClave', account.password);
    form.set('ctl00$ContentPlaceHolder1$Button1', 'Entrar');

    const postRes = await fetchWithRedirect(loginUrl, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': 'https://www.eshopex.com',
        'Referer': loginUrl,
        'Cookie': cookieHeader(jar),
      },
      body: form.toString(),
    });
    const postHtml = await postRes.text();
    if (/ContentPlaceHolder1_txtClave/i.test(postHtml)) {
      return '';
    }

    if (dashboardUrl) {
      await fetchWithRedirect(dashboardUrl, {
        headers: { ...baseHeaders, 'Referer': loginUrl },
      });
    }

    const saldoRes = await fetchWithRedirect(saldoUrl, {
      headers: { ...baseHeaders, 'Referer': dashboardUrl || loginUrl },
    });
    const saldoHtml = await saldoRes.text();
    const saldoHidden = parseHiddenInputs(saldoHtml);
    if (!Object.keys(saldoHidden).length) return '';

    const saldoForm = new URLSearchParams();
    Object.entries(saldoHidden).forEach(([k, v]) => saldoForm.set(k, v || ''));
    saldoForm.set('ctl00$ContentPlaceHolder1$btnPrePago', 'PrePago Carga');

    const prepagoRes = await fetch(saldoUrl, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': 'https://www.eshopex.com',
        'Referer': saldoUrl,
        'Cookie': cookieHeader(jar),
      },
      redirect: 'manual',
      body: saldoForm.toString(),
    });
    mergeCookies(jar, getSetCookies(prepagoRes));
    const loc = prepagoRes.headers.get('location');
    if (loc) return toAbsoluteUrl(loc, saldoUrl);
    const prepagoHtml = await prepagoRes.text();
    return extractConfirmUrl(prepagoHtml, saldoUrl);
  };

  const peFlow = {
    baseUrl: 'https://www.eshopex.com/pe/',
    loginUrl: 'https://www.eshopex.com/pe/mi_cuenta.aspx',
    dashboardUrl: 'https://www.eshopex.com/pe/mi_cuenta2.aspx',
    saldoUrl: 'https://www.eshopex.com/pe/Saldo_Cuenta.aspx',
  };

  const usFlow = {
    baseUrl: 'https://www.eshopex.com/us/',
    loginUrl: 'https://www.eshopex.com/us/mi_cuenta.aspx',
    dashboardUrl: 'https://www.eshopex.com/us/mi_cuenta2.aspx',
    saldoUrl: 'https://www.eshopex.com/us/Saldo_Cuenta.aspx',
  };

  const first = await runFlow(peFlow.baseUrl, peFlow.loginUrl, peFlow.dashboardUrl, peFlow.saldoUrl);
  if (first) return first;
  return runFlow(usFlow.baseUrl, usFlow.loginUrl, usFlow.dashboardUrl, usFlow.saldoUrl);
};

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('tracking')
export class TrackingController {
  constructor(private readonly svc: TrackingService) {}

  // Obtener tracking por Producto
  @Get('producto/:pid')
  getByProducto(@Param('pid', ParseIntPipe) pid: number) {
    return this.svc.findByProducto(pid);
  }

  @Get('eshopex-status/:code')
  async getEshopexStatus(@Param('code') code: string) {
    const cleanCode = String(code || '').trim();
    if (!cleanCode) throw new NotFoundException('Tracking Eshopex invalido');
    let data;
    try {
      data = await fetchEshopexPublicStatus(cleanCode, true);
    } catch {
      throw new NotFoundException('No se pudo consultar el tracking');
    }
    if (data.status) await this.svc.updateEstatusEshoBulk({ [cleanCode]: data.status });
    return data;
  }

  @Get('eshopex-carga-progress')
  getEshopexCargaProgress() {
    return eshopexCargaProgress;
  }

  @Get('eshopex-carga')
  async getEshopexCarga(@Query('refresh') refresh?: string) {
    const forceRefresh = ['1', 'true', 'yes'].includes(String(refresh || '').trim().toLowerCase());
    if (!forceRefresh && eshopexCargaCache && Date.now() - eshopexCargaCache.ts < ESHOPEX_CARGA_CACHE_TTL_MS) {
      setEshopexCargaProgress({
        status: 'done',
        finishedAt: Date.now(),
        total: eshopexCargaProgress.total || 0,
        completed: eshopexCargaProgress.total || 0,
        remaining: 0,
        currentAccount: '',
        currentCasillero: '',
        message: 'Datos de cache reciente.',
        error: null,
      });
      return eshopexCargaCache.data;
    }
    if (eshopexCargaInFlight) {
      return eshopexCargaInFlight;
    }

    const accounts = parseAccountsEnv();
    console.log('[Eshopex] Accounts loaded:', accounts.map((a) => a.email));
    if (!accounts.length) {
      setEshopexCargaProgress({
        status: 'error',
        finishedAt: Date.now(),
        total: 0,
        completed: 0,
        remaining: 0,
        currentAccount: '',
        currentCasillero: '',
        message: 'No hay cuentas configuradas.',
        error: 'Configura ESHOPEX_ACCOUNTS con cuentas validas.',
      });
      throw new BadRequestException({
        message: 'Configura ESHOPEX_ACCOUNTS con cuentas validas',
        source: lastEshopexEnvSource.source,
        length: lastEshopexEnvSource.length,
      });
    }

    const job = (async () => {
      const startedAt = Date.now();
      setEshopexCargaProgress({
        status: 'running',
        startedAt,
        finishedAt: null,
        total: accounts.length,
        completed: 0,
        remaining: accounts.length,
        currentAccount: '',
        currentCasillero: '',
        message: 'Iniciando busqueda...',
        error: null,
      });

      const rows: EshopexCargaRow[] = [];
      const failedAccounts = new Set<string>();
      try {
        for (let i = 0; i < accounts.length; i += 1) {
          const account = accounts[i];
          const casillero = getCasilleroByAccount(account.email);
          setEshopexCargaProgress({
            status: 'running',
            total: accounts.length,
            completed: i,
            remaining: Math.max(accounts.length - i, 0),
            currentAccount: account.email,
            currentCasillero: casillero,
            message: `Consultando ${casillero || account.email} (${i + 1}/${accounts.length})`,
            error: null,
          });

          try {
            const data = await fetchEshopexCarga(account);
            rows.push(...data);
            const completed = i + 1;
            setEshopexCargaProgress({
              status: 'running',
              total: accounts.length,
              completed,
              remaining: Math.max(accounts.length - completed, 0),
              currentAccount: account.email,
              currentCasillero: casillero,
              message: `Listo ${casillero || account.email}. Faltan ${Math.max(accounts.length - completed, 0)} casilleros.`,
              error: null,
            });
          } catch (err) {
            console.warn('[Eshopex] Error en cuenta', account.email, err);
            failedAccounts.add(account.email.trim().toLowerCase());
            const completed = i + 1;
            setEshopexCargaProgress({
              status: 'running',
              total: accounts.length,
              completed,
              remaining: Math.max(accounts.length - completed, 0),
              currentAccount: account.email,
              currentCasillero: casillero,
              message: `Error en ${casillero || account.email}. Continuando con el siguiente.`,
              error: null,
            });
          }
        }

        // Un fallo temporal de una cuenta no debe borrar sus pendientes conocidos.
        // Conservamos solo los datos anteriores de las cuentas que no respondieron;
        // las cuentas consultadas correctamente (incluso si ahora vienen vacias) si se actualizan.
        if (failedAccounts.size && eshopexCargaCache?.data?.length) {
          for (const cachedRow of eshopexCargaCache.data) {
            const cachedAccount = String(cachedRow?.account || '').trim().toLowerCase();
            if (failedAccounts.has(cachedAccount)) rows.push(cachedRow);
          }
        }

        if (failedAccounts.size === accounts.length && !eshopexCargaCache) {
          throw new Error('No se pudo consultar ninguna cuenta de Eshopex.');
        }

        const unique = new Map<string, EshopexCargaRow>();
        for (const row of rows) {
          const key = `${row.guia}`.trim();
          if (!key) continue;
          if (!unique.has(key)) unique.set(key, row);
        }
        const data = Array.from(unique.values());
        const statusByCode: Record<string, string> = {};
        for (const row of data) {
          const code = String(row?.guia || '').trim();
          const status = String(row?.estado || '').trim();
          if (code && status) statusByCode[code] = status;
        }
        await this.svc.updateEstatusEshoBulk(statusByCode);

        // La tabla de carga deja de mostrar algunas guias al avanzar de estado.
        // Por eso una actualizacion completa tambien revisa, sin cache, todas las
        // guias que aun no fueron marcadas como recogidas en nuestro sistema.
        const pendingCodes = await this.svc.getPendingEshopexCodes();
        let nextPendingIndex = 0;
        const refreshedStatuses: Record<string, string> = {};
        const statusWorker = async () => {
          while (nextPendingIndex < pendingCodes.length) {
            const code = pendingCodes[nextPendingIndex++];
            try {
              const publicStatus = await fetchEshopexPublicStatus(code, false);
              if (publicStatus.status) refreshedStatuses[code] = publicStatus.status;
            } catch (err) {
              console.warn('[Eshopex] No se pudo actualizar la guia pendiente', code, err);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, pendingCodes.length) }, statusWorker));
        await this.svc.updateEstatusEshoBulk(refreshedStatuses);
        eshopexCargaCache = { ts: Date.now(), data };
        setEshopexCargaProgress({
          status: 'done',
          total: accounts.length,
          completed: accounts.length,
          remaining: 0,
          currentAccount: '',
          currentCasillero: '',
          finishedAt: Date.now(),
          message: failedAccounts.size
            ? `Busqueda parcial. ${data.length} guias; ${failedAccounts.size} casillero(s) conservaron sus ultimos datos.`
            : `Busqueda finalizada. ${data.length} guias encontradas.`,
          error: null,
        });
        return data;
      } catch (err: any) {
        setEshopexCargaProgress({
          status: 'error',
          total: accounts.length,
          completed: eshopexCargaProgress.completed || 0,
          remaining: Math.max(accounts.length - (eshopexCargaProgress.completed || 0), 0),
          currentAccount: eshopexCargaProgress.currentAccount || '',
          currentCasillero: eshopexCargaProgress.currentCasillero || '',
          finishedAt: Date.now(),
          message: 'La busqueda de Eshopex termino con error.',
          error: err?.message || 'Error inesperado durante la busqueda.',
        });
        throw err;
      }
    })();

    eshopexCargaInFlight = job;
    try {
      return await job;
    } finally {
      eshopexCargaInFlight = null;
    }
  }

  @Roles('admin')
  @Post('eshopex-prepago')
  async startEshopexPrepago(@Body() body: { account?: string }) {
    const accounts = parseAccountsEnv();
    if (!accounts.length) {
      throw new BadRequestException({
        message: 'Configura ESHOPEX_ACCOUNTS con cuentas validas',
        source: lastEshopexEnvSource.source,
        length: lastEshopexEnvSource.length,
      });
    }
    const requested = String(body?.account || '').trim().toLowerCase();
    const account = requested
      ? accounts.find((a) => a.email.toLowerCase() === requested)
      : accounts[0];
    if (!account) {
      throw new BadRequestException('Cuenta de Eshopex no encontrada para prepago.');
    }
    const url = await fetchEshopexPrePago(account);
    if (!url) {
      throw new BadRequestException('No se pudo iniciar el prepago en Eshopex.');
    }
    return { url };
  }

  // Obtener tracking por ID
  @Get(':id')
  async getOne(@Param('id', ParseIntPipe) id: number) {
    const t = await this.svc['repo'].findOne({ where: { id } });
    if (!t) throw new NotFoundException(`Tracking ${id} no encontrado`);
    return t;
  }

  // Crear tracking (requiere productoId en el body)
  @Roles('admin')
  @Post()
  create(
    @Body(new ValidationPipe({ whitelist: true })) dto: CreateTrackingDto,
  ) {
    return this.svc.create(dto);
  }

  // Upsert por producto: si existe lo actualiza, si no crea uno nuevo
  @Roles('admin')
  @Put('producto/:pid')
  async upsertByProducto(
    @Param('pid', ParseIntPipe) pid: number,
    @Body(new ValidationPipe({ whitelist: true }))
    body: Omit<CreateTrackingDto, 'productoId'>,
  ) {
    const existing = await this.svc.findByProducto(pid);
    if (existing) {
      return this.svc.update(existing.id, body as UpdateTrackingDto);
    }
    return this.svc.create({ ...(body as CreateTrackingDto), productoId: pid });
  }

  // Actualizar por ID
  @Roles('admin')
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ValidationPipe({ whitelist: true })) dto: UpdateTrackingDto,
  ) {
    return this.svc.update(id, dto);
  }
}
