import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { TokensService } from '../modules/tokens/tokens.service';
import { AuthGuard } from './auth.guard';


@Injectable()
export class SessionOrKeyGuard implements CanActivate {

  constructor(
    @Inject(AuthGuard) private readonly authGuard: AuthGuard,
    @Inject(TokensService) private readonly tokensService: TokensService,
  ) {}


  async canActivate(context: ExecutionContext): Promise<boolean> {

    try {
      return await this.authGuard.canActivate(context);
    } catch (error) {

      const request = context.switchToHttp().getRequest();
      const authHeader = request.headers['authorization'] as string | undefined;

      if (!(error instanceof UnauthorizedException) || !authHeader?.startsWith('Bearer ')) {
        throw error;
      }

      const { userId } = await this.tokensService.validate(authHeader.slice(7));
      request.user = { userId };

      return true;
    }
  }
}
