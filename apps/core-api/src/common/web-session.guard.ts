import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AuthUser } from './auth-user';


/**
 * Restricts a route to interactive web sessions.
 *
 * Runs AFTER AuthGuard (which populates request.user). Rejects MCP-token and
 * system callers: used where only a human in the web app may act (e.g.
 * deciding an agent tool-permission request).
 */
@Injectable()
export class WebSessionGuard implements CanActivate {

  canActivate(context: ExecutionContext): boolean {

    const request = context.switchToHttp().getRequest<{ user?: AuthUser }>();

    if (request.user?.source !== 'web') {
      throw new ForbiddenException('This action requires a web session');
    }

    return true;
  }
}
