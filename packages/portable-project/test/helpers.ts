import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { PortableError, type PortableErrorKind } from '../src';


export const FIXTURES = join(__dirname, 'fixtures', 'v1');


export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}


export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}


export function fixtureNames(): string[] {
  return readdirSync(FIXTURES);
}


export function bytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}


export interface Tuple {
  entity: string;
  ref: string | null;
  field: string | null;
  kind: PortableErrorKind;
}


// Runs `fn` and returns the thrown PortableError (fails if nothing or something else is thrown).
export function catchPortable(fn: () => unknown): PortableError {
  try {
    fn();
  } catch (e) {
    if (e instanceof PortableError) {
      return e;
    }

    throw e;
  }

  throw new Error('expected a PortableError, nothing was thrown');
}


export function tuple(e: PortableError): Tuple {
  return { entity: e.entity, ref: e.ref, field: e.field, kind: e.kind };
}
