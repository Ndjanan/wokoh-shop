/**
 * Journalisation structurée (une ligne JSON par événement, lisible dans Cloudflare Logs).
 *
 * Principe de minimisation (section 12 du PDF) : on loggue ce qui sert à diagnostiquer,
 * jamais de secret, et jamais de données personnelles inutiles.
 *  - Numéros de téléphone  -> masqués (« +2376•••••11 »).
 *  - Clés sensibles (token, secret, key, password, authorization, signature, cookie, jwt)
 *    -> « [REDACTED] » quel que soit leur contenu.
 *  - Texte des clients (body, text, content, question, transcription, message)
 *    -> remplacé par sa longueur « [texte:42 car.] ».
 *  - JWT et « Bearer xxx » rencontrés dans une chaîne -> « [REDACTED] ».
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY_RE = /(secret|token|api[-_]?key|apikey|password|passwd|authorization|signature|cookie|jwt|service[-_]?role|credential)/i;
const PHONE_KEY_RE = /(phone|whatsapp|msisdn|^from$|^to$|momo|wa_id|recipient|customer_?phone)/i;
const FREE_TEXT_KEY_RE = /^(body|text|content|question|transcription|message_text|caption|prompt|answer|display_name|customer_name|address|delivery_address)$/i;

const MAX_DEPTH = 5;
const MAX_STRING = 500;

/** « +237670000011 » -> « +2376•••••11 ». Garde l'indicatif pays et les 2 derniers chiffres. */
export function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 8) return '•'.repeat(Math.max(value.length, 3));
  const plus = value.trim().startsWith('+') ? '+' : '';
  const head = digits.slice(0, 4);
  const tail = digits.slice(-2);
  return `${plus}${head}${'•'.repeat(Math.max(digits.length - 6, 3))}${tail}`;
}

/** Masque les numéros et retire JWT / Bearer à l'intérieur d'une chaîne libre. */
export function scrubString(value: string): string {
  let out = value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[REDACTED]')
    // Numéros : on évite de toucher aux UUID (segments reliés par « - ») et aux dates ISO.
    .replace(/(?<![\w-])\+?\d[\d\s().-]{7,}\d(?![\w-])/g, (m) =>
      m.replace(/\D/g, '').length >= 8 && !/^\d{4}-\d{2}-\d{2}$/.test(m) ? maskPhone(m) : m
    );
  if (out.length > MAX_STRING) out = `${out.slice(0, MAX_STRING)}…[tronqué]`;
  return out;
}

/** Copie « sûre » d'une valeur quelconque, prête à être sérialisée en JSON. */
export function sanitize(value: unknown, key = '', depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (SENSITIVE_KEY_RE.test(key)) return '[REDACTED]';

  if (typeof value === 'string') {
    if (FREE_TEXT_KEY_RE.test(key)) return `[texte:${value.length} car.]`;
    if (PHONE_KEY_RE.test(key)) return maskPhone(value);
    return scrubString(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && PHONE_KEY_RE.test(key)) return maskPhone(String(value));
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: scrubString(value.message), stack: value.stack ? scrubString(value.stack) : undefined };
  }
  if (depth >= MAX_DEPTH) return '[profondeur max]';

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitize(v, key, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitize(v, k, depth + 1);
    }
    return out;
  }
  return String(value);
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logger enfant : les champs fournis sont ajoutés à chaque ligne (ex. requestId, businessId). */
  child(base: LogFields): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  base?: LogFields;
  /** Destination (tests). Défaut : console.log / console.warn / console.error. */
  sink?: (level: LogLevel, line: string) => void;
}

function defaultSink(level: LogLevel, line: string): void {
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const min = LEVEL_ORDER[options.level ?? 'info'];
  const sink = options.sink ?? defaultSink;
  const base = options.base ?? {};

  const write = (level: LogLevel, msg: string, fields?: LogFields): void => {
    if (LEVEL_ORDER[level] < min) return;
    const entry = {
      level,
      ts: new Date().toISOString(),
      msg: scrubString(msg),
      ...(sanitize({ ...base, ...fields }) as Record<string, unknown>)
    };
    try {
      sink(level, JSON.stringify(entry));
    } catch {
      // Ne JAMAIS faire échouer une requête à cause d'un log.
    }
  };

  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
    child: (extra) => createLogger({ ...options, base: { ...base, ...extra } })
  };
}

/** Logger par défaut du Worker (niveau info). Utiliser `logger.child({ requestId })` par requête. */
export const logger: Logger = createLogger();
