import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Put,
  UseGuards,
} from '@nestjs/common';

import { AuthGuard } from '../../common/auth.guard';
import { CurrentUser } from '../../common/user.decorator';
import { WebSessionGuard } from '../../common/web-session.guard';
import { SaveGithubCredentialDto } from './dto/save-github-credential.dto';
import { GithubCredentialService, type GithubCredentialStatus } from './github-credential.service';


@UseGuards(AuthGuard, WebSessionGuard)
@Controller('github/credential')
export class GithubCredentialController {

  constructor(@Inject(GithubCredentialService) private readonly credentials: GithubCredentialService) {}


  @Get()
  get(@CurrentUser() user: { userId: string }): Promise<GithubCredentialStatus> {

    return this.credentials.getStatus(user.userId);
  }


  @Put()
  save(
    @CurrentUser() user: { userId: string },
    @Body() dto: SaveGithubCredentialDto,
  ): Promise<GithubCredentialStatus> {

    return this.credentials.save(user.userId, dto.token);
  }


  @Delete()
  @HttpCode(204)
  async remove(@CurrentUser() user: { userId: string }): Promise<void> {

    await this.credentials.remove(user.userId);
  }
}
