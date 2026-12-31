const { REST, Routes } = require('discord.js');
process.loadEnvFile('.env');

const rest = new REST().setToken(process.env.DISCORD_TOKEN);

(async () => {
  const app = await rest.get(Routes.currentApplication());
  await rest.put(Routes.applicationCommands(app.id), { body: [] });

  for (const guild of await rest.get(Routes.userGuilds())) {
    await rest.put(Routes.applicationGuildCommands(app.id, guild.id), { body: [] });
    console.log(`Cleared ${guild.name}`);
  }
  console.log(`All commands removed for ${app.name}`);
})().catch(console.error);