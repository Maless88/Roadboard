import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Inject,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../common/auth.guard';
import { CurrentUser, type RequestUser } from '../../common/user.decorator';
import { TeamsService } from './teams.service';
import { CreateTeamDto } from './create-team.dto';
import { UpdateTeamDto } from './update-team.dto';


@UseGuards(AuthGuard)
@Controller('teams')
export class TeamsController {

  constructor(@Inject(TeamsService) private readonly teamsService: TeamsService) {}


  @Post()
  create(@Body() dto: CreateTeamDto, @CurrentUser() user: RequestUser) {

    return this.teamsService.create(dto, user.userId);
  }


  @Get()
  findAll(@CurrentUser() user: RequestUser) {

    return this.teamsService.findAll(user.userId);
  }


  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.teamsService.findOne(id, user.userId);
  }


  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateTeamDto, @CurrentUser() user: RequestUser) {

    return this.teamsService.update(id, dto, user.userId);
  }


  @Delete(':id')
  delete(@Param('id') id: string, @CurrentUser() user: RequestUser) {

    return this.teamsService.delete(id, user.userId);
  }
}
