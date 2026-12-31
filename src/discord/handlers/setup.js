'use strict';
const { ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { UserError } = require('../../core/errors');
const { createForm } = require('./organiser');
const { help } = require('../views/member');
const { isOrganiser } = require('../permissions');

const command = new SlashCommandBuilder()
  .setName('movie-night')
  .setDescription('Movie Night')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('setup').setDescription('Set up or configure the event card (Manage Server).')
    .addChannelOption((o) => o.setName('channel').setDescription('Where the card lives (default: here)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('timezone').setDescription('e.g. Australia/Sydney').setAutocomplete(true))
    .addRoleOption((o) => o.setName('organiser_role')
      .setDescription('Optional extra role allowed to organise (@everyone clears it)')))
  .addSubcommand((s) => s.setName('create').setDescription('Create the next movie night (organisers).'))
  .addSubcommand((s) => s.setName('help').setDescription('How Movie Night works.'));

const NEEDED = {
  ViewChannel: 'View Channel',
  SendMessages: 'Send Messages',
  EmbedLinks: 'Embed Links',
  ReadMessageHistory: 'Read Message History',
};

async function run(interaction, { store, publisher, config }) {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'help') {
    await interaction.reply({ ...help(), flags: MessageFlags.Ephemeral });
    return;
  }
  if (subcommand === 'create') {
    const settings = store.guild(interaction.guildId);
    if (!settings) throw new UserError('Run `/movie-night setup` first.');
    if (!isOrganiser(interaction, settings)) throw new UserError('Only organisers can create a movie night.');
    const active = store.activeEvent(interaction.guildId);
    if (active && active.status !== 'announced') {
      throw new UserError(`“${active.name}” is still active. Announce or cancel it first.`);
    }
    await interaction.showModal(createForm({ store, guildId: interaction.guildId, userId: interaction.user.id }));
    return;
  }
  if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    throw new UserError('You need the Manage Server permission to set this up.');
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { guildId } = interaction;
  const existing = store.guild(guildId);
  const chosen = interaction.options.getChannel('channel');
  const channelId = chosen?.id ?? existing?.channel_id ?? interaction.channelId;
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
    throw new UserError('Choose a normal text channel for the event card.');
  }
  const permissions = channel.permissionsFor(interaction.guild.members.me ?? await interaction.guild.members.fetchMe());
  const missing = Object.entries(NEEDED).filter(([flag]) => !permissions?.has(PermissionFlagsBits[flag])).map(([, name]) => name);
  if (missing.length) throw new UserError(`I need these permissions in <#${channelId}>: ${missing.join(', ')}.`);

  const role = interaction.options.getRole('organiser_role');
  const settings = store.configureGuild(guildId, {
    channelId,
    timezone: interaction.options.getString('timezone') ?? existing?.timezone ?? config.defaultTimezone,
    organiserRoleId: role ? (role.id === guildId ? null : role.id) : existing?.organiser_role_id,
  });
  await publisher.flush(guildId);
  const row = store.db.prepare('SELECT * FROM messages WHERE key = ?').get(`dashboard:${guildId}`);
  if (row.last_error) throw new UserError(`Settings saved, but posting failed: ${row.last_error}. I’ll keep retrying.`);
  await interaction.editReply(`✅ Event card ${existing ? 'updated' : 'created'}: https://discord.com/channels/${guildId}/${row.channel_id}/${row.message_id}\n`
    + `Timezone: **${settings.timezone}**. Next: \`/movie-night create\`.`);
}

const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
async function autocomplete(interaction) {
  const typed = interaction.options.getFocused().toLowerCase().replace(/ /g, '_');
  await interaction.respond(zones.filter((z) => z.toLowerCase().includes(typed)).slice(0, 25)
    .map((z) => ({ name: z, value: z })));
}

module.exports = { command, run, autocomplete };
