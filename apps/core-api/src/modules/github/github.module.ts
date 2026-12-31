import { Module } from '@nestjs/common';

import { GithubCredentialController } from './github-credential.controller';
import { GithubCredentialService } from './github-credential.service';


@Module({
  controllers: [GithubCredentialController],
  providers: [GithubCredentialService],
  exports: [GithubCredentialService],
})
export class GithubModule {}
