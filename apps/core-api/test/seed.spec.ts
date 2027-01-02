import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@roadboard/database';


// Real-Postgres check of the database seed, run as the real command in its own database.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/seed.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const DB_NAME = `seed_spec_${randomBytes(6).toString('hex')}`;
const SEED_PASSWORD = randomBytes(16).toString('hex');
const DEFAULT_EMAIL = 'admin@roadboard.dev';
const OTHER_EMAIL = 'someone@example.test';
const WARNING = 'Administrator setup skipped: no account was changed.';
const COMMAND_MS = 120_000;


describe.skipIf(!DB_URL)('database seed (real Postgres)', { timeout: 2 * COMMAND_MS }, () => {

  let server: PrismaClient;
  let prisma: PrismaClient;
  let databaseUrl = '';


  function run(script: 'db:migrate' | 'db:seed') {

    const result = spawnSync('pnpm', ['--filter', '@roadboard/database', script], {
      env: { ...process.env, DATABASE_URL: databaseUrl, SEED_ADMIN_PASSWORD: SEED_PASSWORD },
      encoding: 'utf8',
      timeout: COMMAND_MS,
    });

    expect(result.status, result.stderr).toBe(0);

    return `${result.stdout}\n${result.stderr}`;
  }


  async function rows() {

    return {
      users: await prisma.user.findMany({ orderBy: { id: 'asc' } }),
      teams: await prisma.team.findMany({ orderBy: { id: 'asc' } }),
      memberships: await prisma.teamMembership.findMany({ orderBy: { id: 'asc' } }),
    };
  }


  async function seedTwice() {

    const outputs = [run('db:seed')];
    const after = await rows();

    outputs.push(run('db:seed'));
    expect(await rows()).toEqual(after);

    return { ...after, outputs };
  }


  async function expectSkipped() {

    const before = await rows();
    const { outputs, ...after } = await seedTwice();

    expect(after).toEqual(before);

    for (const output of outputs) {
      expect(output.split('\n').filter((line) => line === WARNING)).toHaveLength(1);
      expect(output).not.toContain(DEFAULT_EMAIL);
      expect(output).not.toContain(SEED_PASSWORD);
    }
  }


  async function expectSeeded(adminId?: string) {

    const { outputs, ...after } = await seedTwice();

    expect(outputs.join('\n')).not.toContain('Administrator setup skipped');
    expect(after.teams).toMatchObject([{ slug: 'core-team' }]);
    expect(after.memberships).toMatchObject([{ teamId: after.teams[0].id, userId: adminId ?? after.users[0].id }]);

    return after;
  }


  function newUser(username: string, email: string, role: string) {

    return prisma.user.create({
      data: { username, email, role, displayName: `Existing ${username}`, password: 'existing-hash' },
    });
  }


  beforeAll(async () => {

    const url = new URL(DB_URL!);
    url.pathname = `/${DB_NAME}`;
    databaseUrl = url.toString();

    server = new PrismaClient({ datasourceUrl: DB_URL });
    await server.$executeRawUnsafe(`CREATE DATABASE "${DB_NAME}"`);
    run('db:migrate');
    prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  }, 2 * COMMAND_MS);


  afterAll(async () => {

    await prisma?.$disconnect();
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    await server.$disconnect();
  }, COMMAND_MS);


  beforeEach(async () => {

    await prisma.teamMembership.deleteMany();
    await prisma.team.deleteMany();
    await prisma.user.deleteMany();
  });


  it('1. empty database: creates the administrator, the team and the membership', async () => {

    const { users, memberships } = await expectSeeded();

    expect(users).toMatchObject([{ username: 'admin', email: DEFAULT_EMAIL, role: 'admin', status: 'active' }]);
    expect(memberships).toMatchObject([{ role: 'admin', status: 'active' }]);
  });


  it('2a. existing administrator: adds only the team and the membership', async () => {

    const admin = await newUser('admin', OTHER_EMAIL, 'admin');
    const { users, memberships } = await expectSeeded(admin.id);

    expect(users).toEqual([admin]);
    expect(memberships).toMatchObject([{ role: 'admin', status: 'active' }]);
  });


  it('2b. existing administrator, team and customised membership: all rows stay identical', async () => {

    const admin = await newUser('admin', OTHER_EMAIL, 'admin');
    const team = await prisma.team.create({ data: { name: 'Renamed Team', slug: 'core-team' } });
    await prisma.teamMembership.create({
      data: { teamId: team.id, userId: admin.id, role: 'member', status: 'inactive' },
    });
    const before = await rows();

    expect(await expectSeeded(admin.id)).toEqual(before);
  });


  it.each([true, false])('3. administrator and an ordinary user with the default email (administrator first: %s)', async (adminFirst) => {

    if (adminFirst) {
      await newUser('admin', OTHER_EMAIL, 'admin');
    }

    await newUser('someone', DEFAULT_EMAIL, 'developer');

    if (!adminFirst) {
      await newUser('admin', OTHER_EMAIL, 'admin');
    }

    const { users } = await rows();
    const after = await expectSeeded(users.find((user) => user.username === 'admin')!.id);

    expect(after.users).toEqual(users);
  });


  it('4. ordinary user named admin: skips the setup', async () => {

    await newUser('admin', OTHER_EMAIL, 'developer');
    await expectSkipped();
  });


  it('5. ordinary user named admin and an administrator with the default email: skips the setup', async () => {

    await newUser('admin', OTHER_EMAIL, 'developer');
    await newUser('someone', DEFAULT_EMAIL, 'admin');
    await expectSkipped();
  });


  it('6. administrator with the default email and another username: adds only the team and the membership', async () => {

    const admin = await newUser('someone', DEFAULT_EMAIL, 'admin');
    const { users, memberships } = await expectSeeded(admin.id);

    expect(users).toEqual([admin]);
    expect(memberships).toMatchObject([{ role: 'admin', status: 'active' }]);
  });


  it('7. ordinary user with the default email: skips the setup', async () => {

    await newUser('someone', DEFAULT_EMAIL, 'developer');
    await expectSkipped();
  });
});
