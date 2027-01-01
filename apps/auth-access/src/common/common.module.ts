import { Global, Module } from '@nestjs/common';
import { TokensModule } from '../modules/tokens/tokens.module';
import { AuthGuard } from './auth.guard';
import { AdminGuard } from './admin.guard';
import { SelfOrAdminGuard } from './self-or-admin.guard';
import { SessionOrKeyGuard } from './session-or-key.guard';


@Global()
@Module({
  imports: [TokensModule],
  providers: [AuthGuard, AdminGuard, SelfOrAdminGuard, SessionOrKeyGuard],
  // A guard is built in the module of its controller, which must see TokensService.
  exports: [AuthGuard, AdminGuard, SelfOrAdminGuard, SessionOrKeyGuard, TokensModule],
})
export class CommonModule {}
