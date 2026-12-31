import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@roadboard/database';

import { decryptSecret, encryptSecret } from '../../common/crypto.util';
import { githubGet, isRateLimited } from './github-http';


// GitHub logins: 1 to 39 alphanumerics or hyphens, starting with an alphanumeric.
// Anything else is treated as an unexpected answer, so upstream text can never be stored or echoed.
export const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;


export type GithubCredentialStatus =
  | { configured: false }
  | { configured: true; githubLogin: string; validatedAt: Date };


@Injectable()
export class GithubCredentialService {

  private readonly logger = new Logger(GithubCredentialService.name);

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  /** Never decrypts: works without the encryption key and never exposes the token. */
  async getStatus(userId: string): Promise<GithubCredentialStatus> {

    const row = await this.prisma.githubCredential.findUnique({
      where: { userId },
      select: { githubLogin: true, validatedAt: true },
    });

    if (!row) {
      return { configured: false };
    }

    return { configured: true, githubLogin: row.githubLogin, validatedAt: row.validatedAt };
  }


  /**
   * Checks the token with one `GET /user`, then stores it encrypted. On any failure nothing is
   * written, so an existing credential stays as it was. Error messages are fixed strings: never
   * the token, the upstream body or an error object.
   */
  async save(userId: string, token: string): Promise<GithubCredentialStatus> {

    const res = await githubGet('/user', token);

    if (res.type === 'network') {
      throw new BadGatewayException('GitHub could not be reached.');
    }

    if (res.status === 200) {
      const login = res.body !== null && typeof res.body === 'object'
        ? (res.body as { login?: unknown }).login
        : undefined;

      if (typeof login !== 'string' || !GITHUB_LOGIN_PATTERN.test(login)) {
        throw new BadGatewayException('GitHub returned an unexpected answer.');
      }

      return this.store(userId, token, login);
    }

    if (res.status === 401) {
      throw new BadRequestException('GitHub rejected the token.');
    }

    if (isRateLimited(res)) {
      throw new ServiceUnavailableException('GitHub is limiting requests; try again later.');
    }

    if (res.status >= 400 && res.status < 500) {
      throw new BadRequestException(`GitHub refused the token (HTTP ${res.status}).`);
    }

    if (res.status >= 200 && res.status < 300) {
      throw new BadGatewayException('GitHub returned an unexpected answer.');
    }

    throw new BadGatewayException('GitHub could not be reached.');
  }


  async remove(userId: string): Promise<void> {

    await this.prisma.githubCredential.deleteMany({ where: { userId } });
  }


  /** For server-side GitHub reads only; never exposed over HTTP. */
  async getTokenFor(userId: string): Promise<string | null> {

    const row = await this.prisma.githubCredential.findUnique({
      where: { userId },
      select: { tokenEncrypted: true },
    });

    if (!row) {
      return null;
    }

    try {

      return decryptSecret(row.tokenEncrypted);
    } catch {

      this.logger.warn(`GitHub credential of user ${userId} could not be decrypted; treating it as absent`);
      return null;
    }
  }


  private async store(userId: string, token: string, githubLogin: string): Promise<GithubCredentialStatus> {

    let tokenEncrypted: string;

    try {

      tokenEncrypted = encryptSecret(token);
    } catch {

      throw new ServiceUnavailableException('Encrypted credentials are not enabled on this server.');
    }

    const data = { tokenEncrypted, githubLogin, validatedAt: new Date(), version: randomUUID() };
    const row = await this.prisma.githubCredential.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
      select: { githubLogin: true, validatedAt: true },
    });

    return { configured: true, githubLogin: row.githubLogin, validatedAt: row.validatedAt };
  }
}
