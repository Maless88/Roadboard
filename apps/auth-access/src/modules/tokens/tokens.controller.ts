import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Inject,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard';
import { FindByUserQueryDto } from '../../common/query.dto';
import { CurrentUser, type RequestUser } from '../../common/user.decorator';
import { TokensService } from './tokens.service';
import { CreateTokenDto } from './create-token.dto';
import { ValidateTokenDto } from './validate-token.dto';


@Controller('tokens')
export class TokensController {

  constructor(@Inject(TokensService) private readonly tokensService: TokensService) {}


  @UseGuards(AuthGuard)
  @Post()
  create(@Body() dto: CreateTokenDto, @CurrentUser() user: RequestUser) {

    return this.tokensService.create(dto, user.userId);
  }


  @UseGuards(AuthGuard)
  @Get()
  findByUser(@Query() query: FindByUserQueryDto, @CurrentUser() user: RequestUser) {

    return this.tokensService.findByUser(query.userId, user.userId);
  }


  @Post('validate')
  validate(@Body() dto: ValidateTokenDto) {

    return this.tokensService.validate(dto.token);
  }


  @UseGuards(AuthGuard)
  @Delete(':id')
  revoke(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.tokensService.revoke(id, user.userId);
  }
}
