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

// The answer carries titles read from GitHub with the caller's own token.
const TASK_LINK_REFRESH_ROUTE = "/projects/:projectId/tasks/:taskId/links/refresh";


interface NoStoreHookHost {
  addHook(
    name: "onSend",
    hook: (
      request: { url: string; routeOptions?: { url?: string } },
      reply: { header(name: string, value: string): unknown },
      payload: unknown,
    ) => Promise<unknown>,
  ): void;
}


/** True for `/github` and everything under `/github/` (query string ignored). */
export function isGithubPath(url: string): boolean {

  const path = url.split("?")[0];

  return path === "/github" || path.startsWith("/github/");
}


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

  // GitHub credential and task link refresh responses must never be cached, including the ones
  // produced before Nest's interceptors run (guard 401, NUL-guard 400): `onSend` sees every response. The matched route
  // pattern catches percent-encoded paths (`/%67ithub/...`); the raw URL still covers 404s.
  (fastify as unknown as NoStoreHookHost).addHook("onSend", async (request, reply, payload) => {

    if (isGithubPath(request.routeOptions?.url ?? "") || isGithubPath(request.url)) {
      reply.header("Cache-Control", "private, no-store");
    }

    if (request.routeOptions?.url === TASK_LINK_REFRESH_ROUTE) {
      reply.header("Cache-Control", "private, no-store");
    }

    return payload;
  });

  registerNulGuard(app);

  app.useGlobalPipes(new ValidationPipe(createValidationPipeOptions()));
  app.useGlobalFilters(new ApiExceptionFilter());
}
