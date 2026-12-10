import { HttpException, HttpStatus } from '@nestjs/common';
import type { PortableError } from '@roadboard/portable-project';


export interface PortableErrorBody {
  error: {
    entity: string;
    ref: string | null;
    field: string | null;
    kind: string;
    line?: number;
    column?: number;
  };
}


/**
 * Carries a portable-file error (contract v1 §Errors). `ApiExceptionFilter` sends its body
 * verbatim: `{ error: { entity, ref, field, kind [, line, column] } }`, nothing else.
 */
export class PortableHttpException extends HttpException {

  constructor(error: PortableError, status: HttpStatus.BAD_REQUEST | HttpStatus.UNPROCESSABLE_ENTITY) {

    const body: PortableErrorBody = {
      error: { entity: error.entity, ref: error.ref, field: error.field, kind: error.kind },
    };

    if (error.line !== undefined && error.column !== undefined) {
      body.error.line = error.line;
      body.error.column = error.column;
    }

    super(body, status);
  }
}
