import { BadRequestException, Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';


const NUL = '\u0000';
const logger = new Logger('NulGuard');


interface HookRequest {
  method?: string;
  routeOptions?: { url?: string };
  params?: unknown;
  query?: unknown;
  body?: unknown;
}

interface HookHost {
  addHook(name: 'preValidation', hook: (request: HookRequest) => Promise<void>): void;
}


/**
 * First path (for example `body.tags[2]` or `query.q`) at which `value` holds a U+0000 in a
 * string or in an object key, or null. Postgres cannot store U+0000, so such input would
 * otherwise reach Prisma and come back as a 500. Walks arrays and every non-null object
 * (including null-prototype ones); keys are visited in sorted order; Buffers and ArrayBuffer
 * views are skipped. A NUL in a key is reported as `\u0000`, never as the raw character.
 */
export function findNulPath(value: unknown, path: string): string | null {

  if (typeof value === 'string') {
    return value.includes(NUL) ? path : null;
  }

  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) {
    return null;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findNulPath(value[i], `${path}[${i}]`);

      if (hit) {
        return hit;
      }
    }

    return null;
  }

  const record = value as Record<string, unknown>;

  for (const key of Object.keys(record).sort()) {
    const shown = key.split(NUL).join('\\u0000');

    if (key.includes(NUL)) {
      return `${path}.${shown}`;
    }

    const hit = findNulPath(record[key], `${path}.${shown}`);

    if (hit) {
      return hit;
    }
  }

  return null;
}


/** Rejects any request carrying U+0000 in params, query or body with a 400, before validation. */
export function registerNulGuard(app: NestFastifyApplication): void {

  const fastify = app.getHttpAdapter().getInstance() as unknown as HookHost;

  fastify.addHook('preValidation', async (request) => {

    const field =
      findNulPath(request.params, 'params') ??
      findNulPath(request.query, 'query') ??
      findNulPath(request.body, 'body');

    if (field === null) {
      return;
    }

    logger.warn(`${request.method ?? 'HTTP'} ${request.routeOptions?.url ?? ''}: U+0000 in ${field}`);
    throw new BadRequestException({
      error: 'Bad Request',
      message: `Request contains U+0000 in ${field}`,
      details: { field },
    });
  });
}
