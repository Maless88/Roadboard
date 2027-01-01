import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

import { GITHUB_LINK_KINDS, type GithubLinkKind } from '../github-repo';


export class CreateTaskLinkDto {

  @IsString()
  @IsNotEmpty()
  repositoryId!: string;

  @IsIn(GITHUB_LINK_KINDS)
  kind!: GithubLinkKind;

  // Raw value: the pipe's implicit conversion must not turn "12" or true into a number.
  @Transform(({ obj }) => (obj as { number?: unknown }).number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  number!: number;
}
