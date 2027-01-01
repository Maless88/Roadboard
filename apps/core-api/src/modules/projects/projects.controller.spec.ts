import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '../../common/auth.guard';
import { GrantCheckGuard } from '../../common/grant-check.guard';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';


describe('ProjectsController', () => {

  it('create forwards the authorization header to the service', async () => {

    const create = vi.fn(async (..._args: unknown[]) => ({}));
    const moduleRef = await Test.createTestingModule({
      controllers: [ProjectsController],
      providers: [{ provide: ProjectsService, useValue: { create } }],
    })
      .overrideGuard(AuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(GrantCheckGuard).useValue({ canActivate: () => true })
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });

    await app.init();

    const response = await app.inject({
      method: 'POST',
      url: '/projects',
      headers: { authorization: 'Bearer caller-credential' },
      payload: { name: 'n', slug: 's' },
    });

    await app.close();

    expect(response.statusCode).toBe(201);
    expect(create.mock.calls[0]![2]).toBe('Bearer caller-credential');
  });
});
