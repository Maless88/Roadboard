import 'reflect-metadata';

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { IsString } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { createValidationPipeOptions } from '../../../common/validation';
import { SaveGithubCredentialDto } from './save-github-credential.dto';


// Vitest compiles with esbuild, which emits no `design:type` metadata; `tsc` (the Nest build) does.
// Declare it as `tsc` would, so implicit conversion is really in play in these tests.
Reflect.defineMetadata('design:type', String, SaveGithubCredentialDto.prototype, 'token');


class PlainStringDto {

  @IsString()
  token!: string;
}

Reflect.defineMetadata('design:type', String, PlainStringDto.prototype, 'token');


const pipe = new ValidationPipe(createValidationPipeOptions());
const meta = { type: 'body' as const, metatype: SaveGithubCredentialDto, data: '' };
const PREFIX = 'github_pat_';
const REJECTED_CANARY = 'CANARYREJ9';


async function validate(token: unknown): Promise<{ ok: true; token: string } | { ok: false; body: string }> {

  try {

    const dto = (await pipe.transform({ token }, meta)) as SaveGithubCredentialDto;
    return { ok: true, token: dto.token };
  } catch (err) {

    if (!(err instanceof BadRequestException)) {
      throw err;
    }

    return { ok: false, body: JSON.stringify(err.getResponse()) };
  }
}


describe('SaveGithubCredentialDto', () => {

  it.each([
    ['suffix of 22 chars', `${PREFIX}${'a'.repeat(22)}`],
    ['suffix of 250 chars', `${PREFIX}${'B_9'.repeat(83)}x`],
    ['fine-grained shape', `${PREFIX}11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123`],
  ])('accepts %s', async (_name, token) => {

    expect(await validate(token)).toEqual({ ok: true, token });
  });


  it.each([
    ['suffix of 21 chars', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(11)}`],
    ['suffix of 251 chars', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(241)}`],
    ['trailing CR', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(20)}\r`],
    ['embedded LF', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(10)}\n${'a'.repeat(10)}`],
    ['CRLF', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(20)}\r\nX-Injected: 1`],
    ['space', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(10)} ${'a'.repeat(10)}`],
    ['non-ASCII', `${PREFIX}${REJECTED_CANARY}${'a'.repeat(10)}é${'a'.repeat(10)}`],
    ['classic ghp_ token', `ghp_${REJECTED_CANARY}${'a'.repeat(26)}`],
    ['empty string', ''],
  ])('rejects %s with a 400 that does not echo the value', async (_name, token) => {

    expect(token.length === 0 || token.includes(REJECTED_CANARY)).toBe(true);
    const res = await validate(token);

    expect(res.ok).toBe(false);

    if (!res.ok) {
      expect(res.body).toContain('token');
      expect(res.body.includes(REJECTED_CANARY)).toBe(false);
    }
  });


  it('checks the exact suffix bounds (21/251 rejected, 22/250 accepted)', async () => {

    for (const [length, ok] of [[21, false], [22, true], [250, true], [251, false]] as const) {
      expect((await validate(`${PREFIX}${'z'.repeat(length)}`)).ok, `suffix ${length}`).toBe(ok);
    }
  });


  it.each([
    ['a number', 1234567890123456789012345],
    ['an array', [`${PREFIX}${'a'.repeat(22)}`]],
    ['an object', { token: `${PREFIX}${'a'.repeat(22)}` }],
    ['null', null],
    ['missing', undefined],
  ])('rejects %s (no implicit conversion)', async (_name, token) => {

    expect((await validate(token)).ok).toBe(false);
  });


  it('control: without the raw-value transform, implicit conversion turns a number into a string', async () => {

    const dto = (await pipe.transform({ token: 42 }, { type: 'body', metatype: PlainStringDto, data: '' })) as PlainStringDto;

    expect(dto.token).toBe('42');
  });


  it('rejects unknown properties', async () => {

    await expect(pipe.transform({ token: `${PREFIX}${'a'.repeat(22)}`, extra: 1 }, meta)).rejects.toBeInstanceOf(BadRequestException);
  });
});
