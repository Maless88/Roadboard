import fastifyHelmet from "@fastify/helmet";
import fastifyMultipart from "@fastify/multipart";
import { ValidationPipe } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { ApiExceptionFilter } from "./common/api-exception.filter";
import { registerNulGuard } from "./common/nul-guard";
import { createValidationPipeOptions } from "./common/validation";


const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

// Raw portable-project files (import routes). Over this, Fastify answers 413 itself; between
// 5 MiB and this, `parseDocument` reports `{document, null, file, LimitExceeded}`.
export const PORTABLE_BODY_LIMIT = 6 * 1024 * 1024;


interface ContentTypeParserHost {
  addContentTypeParser(
    contentType: string,
    opts: { parseAs: "buffer"; bodyLimit: number },
    parser: (req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) => void,
  ): void;
}


/**
 * Configuration shared by `main.ts` and the HTTP test bootstrap: security headers, multipart,
 * the raw `application/octet-stream` body parser, the global validation pipe and the global
 * exception filter.
 */
export async function configureApp(app: NestFastifyApplication): Promise<void> {

  // Security headers. CSP is disabled: this service is a JSON API (plus
  // Swagger UI at /docs, which a strict CSP would break).
  await app.register(fastifyHelmet as never, { contentSecurityPolicy: false });

  // Multipart for thumbnail upload.
  await app.register(fastifyMultipart as never, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  });

  const fastify = app.getHttpAdapter().getInstance() as unknown as ContentTypeParserHost;
  fastify.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: PORTABLE_BODY_LIMIT },
    (_req, body, done) => done(null, body),
  );

  registerNulGuard(app);

  app.useGlobalPipes(new ValidationPipe(createValidationPipeOptions()));
  app.useGlobalFilters(new ApiExceptionFilter());
}
