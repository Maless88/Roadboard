import { PrismaClient } from '@prisma/client';
import { backfillPersonalTeam } from './personal-team';

const prisma = new PrismaClient();


async function main() {

  console.log('Backfilling personal teams for existing users...');

  const users = await prisma.user.findMany({
    select: { id: true, username: true, displayName: true },
    orderBy: { createdAt: 'asc' },
  });

  let createdTeams = 0;
  let presentUsers = 0;
  const unhandledUsers: typeof users = [];

  for (const user of users) {

    const result = await prisma.$transaction((tx) => backfillPersonalTeam(tx, user));

    if (result.status === 'created') {
      createdTeams++;
      console.log(`  + team created: ${result.team.slug}`);
    } else if (result.status === 'present') {
      presentUsers++;
    } else {
      unhandledUsers.push(user);
    }
  }

  console.log(`Backfill complete: ${createdTeams} teams created, ${presentUsers} users already have one, ${unhandledUsers.length} users NOT handled. Total users scanned: ${users.length}.`);

  if (unhandledUsers.length > 0) {
    console.log('These users were not handled and need a manual check:');

    for (const { username, id } of unhandledUsers) {
      console.log(`  ? ${username} (${id})`);
    }
  }
}


main()
  .catch((e) => {
    console.error('Backfill failed:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
