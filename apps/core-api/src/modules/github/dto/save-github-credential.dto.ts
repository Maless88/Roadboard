import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';


// Fine-grained personal access tokens only: they can be limited to read-only permissions on
// chosen repositories, which classic tokens cannot. The character set also keeps CR/LF, spaces
// and non-ASCII out of the Authorization header.
export const GITHUB_TOKEN_PATTERN = /^github_pat_[A-Za-z0-9_]{22,250}$/;


export class SaveGithubCredentialDto {

  // The raw JSON value: implicit conversion must not turn a number into a string.
  @Transform(({ obj }) => (obj as { token?: unknown }).token)
  @IsString({ message: 'token must be a string' })
  @Matches(GITHUB_TOKEN_PATTERN, { message: 'token must be a fine-grained GitHub token (github_pat_...)' })
  token!: string;
}
