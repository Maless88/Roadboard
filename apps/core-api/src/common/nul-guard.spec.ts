import 'reflect-metadata';
import { Body, Controller, Post, Query, Param, ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiExceptionFilter } from './api-exception.filter';
import { findNulPath, registerNulGuard } from './nul-guard';
import { createValidationPipeOptions } from './validation';


const CANARY = 'CANARY-NUL-RB';


class EchoDto {

  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsOptional()
  @IsString()
  note?: string;
}


// Vitest/esbuild emits no parameter-type metadata, so the DTO is bound with `expectedType`.
@Controller('echo')
class EchoController {

  @Post(':id')
  echo(
    @Param('id') id: string,
    @Query() query: Record<string, string>,
    @Body(new ValidationPipe({ ...createValidationPipeOptions(), expectedType: EchoDto })) body: EchoDto,
  ) {

    return { id, query, body };
  }
}


describe('findNulPath', () => {

  it('reports the first path, sorted keys, arrays by index, null-prototype objects, key NUL escaped', () => {

    expect(findNulPath({ b: 'x\u0000', a: ['ok', { c: 'y\u0000' }] }, 'body')).toBe('body.a[1].c');
    expect(findNulPath('a\u0000', 'q')).toBe('q');
    expect(findNulPath({ ['k\u0000e']: 1 }, 'body.meta')).toBe('body.meta.k\\u0000e');
    expect(findNulPath(Object.assign(Object.create(null), { q: 'a\u0000b' }), 'query')).toBe('query.q');
    expect(findNulPath(Buffer.from([0, 1]), 'body')).toBeNull();
    expect(findNulPath(new Uint8Array([0]), 'body')).toBeNull();
    expect(findNulPath({ a: 1, b: null, c: true, d: undefined }, 'body')).toBeNull();
  });
});


describe('registerNulGuard', () => {

  let app: NestFastifyApplication;


  beforeAll(async () => {

    const moduleRef = await Test.createTestingModule({ controllers: [EchoController] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    registerNulGuard(app);
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });


  afterAll(async () => {

    await app?.close();
  });


  function post(url: string, payload: unknown) {

    return app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload: typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload),
    });
  }


  it('1. NUL in a body string value -> 400 with details.field', async () => {

    const res = await post('/echo/1', '{"title":"a\\u0000b"}');

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Request contains U+0000 in body.title',
      details: { field: 'body.title' },
    });
  });


  it('2. NUL in a nested array element -> path with the index', async () => {

    const res = await post('/echo/1', '{"title":"ok","note":"n","tags":["a","b","c\\u0000"]}');

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).details.field).toBe('body.tags[2]');
  });


  it('3. NUL in an object key -> 400, key escaped in the path', async () => {

    const res = await post('/echo/1', '{"title":"ok","meta":{"k\\u0000e":1}}');

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).details.field).toBe('body.meta.k\\u0000e');
    expect(res.rawPayload.includes(0)).toBe(false);
  });


  it('4. NUL in the query string -> query.q', async () => {

    const res = await post('/echo/1?q=a%00b', { title: 'ok' });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).details.field).toBe('query.q');
  });


  it('5. NUL in a path parameter -> params.id', async () => {

    const res = await post('/echo/a%00b', { title: 'ok' });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).details.field).toBe('params.id');
  });


  it('6. a raw 0x00 byte inside a JSON string -> 400, never 500', async () => {

    const payload = Buffer.concat([Buffer.from('{"title":"a'), Buffer.from([0]), Buffer.from('b"}')]);
    const res = await post('/echo/1', payload);

    expect(res.statusCode).toBe(400);
    // Recorded for the report: which layer answered (Fastify's JSON parser or the guard).
    console.log('case 6 body:', res.body);
  });


  it('7. positive control: TAB, U+0001, U+001F, U+007F, U+2028 and a non-BMP character pass unchanged', async () => {

    const title = 'a\tb\u0001c\u001fd\u007fe f\u{1F600}g';
    const res = await post('/echo/1', { title });

    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).body.title).toBe(title);
  });


  it('8. the canary next to the NUL (JSON body) is absent from the response', async () => {

    const res = await post('/echo/1', { title: `${CANARY}\u0000` });

    expect(res.statusCode).toBe(400);
    expect(res.body.includes(CANARY)).toBe(false);
  });


  it('9. the guard runs before validation', async () => {

    const control = await post('/echo/1', { other: 'plain' });

    expect(control.statusCode).toBe(400);
    expect(JSON.parse(control.body).message).toBe('Validation failed');

    const res = await post('/echo/1', { other: 'a\u0000b' });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({
      message: 'Request contains U+0000 in body.other',
      details: { field: 'body.other' },
    });
  });
});
