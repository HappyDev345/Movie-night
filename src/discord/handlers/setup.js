'use strict';
const { ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { UserError } = require('../../core/errors');
const { createForm } = require('./organiser');
const extras = require('../views/extras');
const { summary } = require('../views/sticky');
const { isOrganiser } = require('../permissions');

// Discord can't have a bare command and subcommands under one name, hence two commands.
const scheduleCommand = new SlashCommandBuilder()
  .setName('movie-night')
  .setDescription('Schedule a movie night. Everything else is automatic.')
  .setContexts(InteractionContextType.Guild);

const setupCommand = new SlashCommandBuilder()
  .setName('movie-night-setup')
  .setDescription('Configure Movie Night (Manage Server).')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addChannelOption((o) => o.setName('channel').setDescription('Announcement channel (default: here)')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
  .addChannelOption((o) => o.setName('voice_channel').setDescription('Voice channel for the Discord event')
    .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))
  .addStringOption((o) => o.setName('timezone').setDescription('e.g. Australia/Sydney').setAutocomplete(true))
  .addIntegerOption((o) => o.setName('duration').setDescription('Event length in minutes (default 150)').setMinValue(30).setMaxValue(720))
  .addStringOption((o) => o.setName('reminders').setDescription('Before the start, e.g. 24h, 1h, 10m (or none)').setMaxLength(60))
  .addIntegerOption((o) => o.setName('suggestion_limit').setDescription('Suggestions per member (default 3)').setMinValue(1).setMaxValue(10))
  .addIntegerOption((o) => o.setName('total_limit').setDescription('Movies per night, including TMDB picks (default 15)').setMinValue(2).setMaxValue(100))
  .addIntegerOption((o) => o.setName('bot_suggestions').setDescription('Movies the bot suggests from TMDB (default 5, 0 for none)').setMinValue(0).setMaxValue(20))
  .addBooleanOption((o) => o.setName('statuses').setDescription('Rotate the bot’s status messages (default on)'))
  .addRoleOption((o) => o.setName('organiser_role').setDescription('Extra role allowed to organise (@everyone clears it)'))
  .addBooleanOption((o) => o.setName('sticky').setDescription('Keep the movie night card at the bottom of a busy channel'))
  .addChannelOption((o) => o.setName('sticky_channel').setDescription('Where the sticky card lives (default: announcement channel)')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
  .addIntegerOption((o) => o.setName('sticky_messages').setDescription('Move the card down after this many messages (default 5)').setMinValue(2).setMaxValue(100))
  .addIntegerOption((o) => o.setName('sticky_cooldown').setDescription('Minutes between moves (default 5)').setMinValue(1).setMaxValue(1440))
  .addIntegerOption((o) => o.setName('rating_days').setDescription('Days members can rate a movie (default 7, 0 for none)').setMinValue(0).setMaxValue(30));

const quick = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description)
  .setContexts(InteractionContextType.Guild);

const commands = [
  scheduleCommand,
  setupCommand,
  quick('next-movie', 'When is the next movie night?'),
  quick('my-suggestions', 'See, replace or remove your movie suggestions.'),
  quick('movie-history', 'Past movie nights and their winners.'),
  quick('movie-stats', 'Movie night statistics for this server.'),
];

const NEEDED = {
  ViewChannel: 'View Channel',
  SendMessages: 'Send Messages',
  EmbedLinks: 'Embed Links',
  ReadMessageHistory: 'Read Message History',
};
const VOICE_NEEDED = { ViewChannel: 'View Channel', Connect: 'Connect', CreateEvents: 'Create Events', ManageEvents: 'Manage Events' };

function requirePermissions(channel, me, needed) {
  const have = channel.permissionsFor(me);
  const missing = Object.entries(needed).filter(([flag]) => !have?.has(PermissionFlagsBits[flag])).map(([, name]) => name);
  if (missing.length) throw new UserError(`I need these permissions in <#${channel.id}>: ${missing.join(', ')}.`);
}

/** `/movie-night`: straight to the date and time form. */
async function schedule(interaction, { store }) {
  const { guildId } = interaction;
  const settings = store.guild(guildId);
  if (!settings) throw new UserError('Run `/movie-night-setup` first.');
  if (!isOrganiser(interaction, settings)) throw new UserError('Only organisers can schedule a movie night.');
  const active = store.activeEvent(guildId);
  if (active) throw new UserError('A movie night is already active. Use **Admin Controls** on the card to change or cancel it.');
  await interaction.showModal(createForm({ store, guildId, userId: interaction.user.id }));
}

async function setup(interaction, { store, publisher, automate, config }) {
  if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    throw new UserError('You need the Manage Server permission to set this up.');
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { guildId, options } = interaction;
  const existing = store.guild(guildId);
  const channelId = options.getChannel('channel')?.id ?? existing?.channel_id ?? interaction.channelId;
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
    throw new UserError('Choose a normal text channel for announcements.');
  }
  const voiceId = options.getChannel('voice_channel')?.id ?? existing?.voice_channel_id;
  if (!voiceId) throw new UserError('Choose a `voice_channel` for the Discord event.');
  const voice = await interaction.client.channels.fetch(voiceId).catch(() => null);
  if (!voice || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(voice.type)) {
    throw new UserError('Choose a voice or stage channel for `voice_channel`.');
  }
  const me = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
  requirePermissions(channel, me, NEEDED);
  requirePermissions(voice, me, VOICE_NEEDED);

  const stickyEnabled = options.getBoolean('sticky');
  const chosenSticky = options.getChannel('sticky_channel')?.id;
  const stickyId = chosenSticky ?? existing?.sticky_channel_id ?? channelId;
  if (stickyEnabled ?? existing?.sticky_enabled) {
    const target = await interaction.client.channels.fetch(stickyId).catch(() => null);
    if (!target || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(target.type)) {
      throw new UserError('Choose a normal text channel for the sticky card.');
    }
    requirePermissions(target, me, NEEDED);
  }

  const role = options.getRole('organiser_role');
  const settings = store.configureGuild(guildId, {
    channelId,
    voiceChannelId: voiceId,
    timezone: options.getString('timezone') ?? existing?.timezone ?? config.defaultTimezone,
    durationMin: options.getInteger('duration'),
    reminders: options.getString('reminders'),
    suggestionLimit: options.getInteger('suggestion_limit'),
    totalLimit: options.getInteger('total_limit'),
    botPicks: options.getInteger('bot_suggestions'),
    statuses: options.getBoolean('statuses'),
    stickyEnabled: stickyEnabled === null || stickyEnabled === undefined ? undefined : Number(stickyEnabled),
    stickyChannelId: chosenSticky,
    stickyEvery: options.getInteger('sticky_messages'),
    stickyCooldown: options.getInteger('sticky_cooldown'),
    ratingDays: options.getInteger('rating_days'),
    organiserRoleId: role ? (role.id === guildId ? null : role.id) : undefined,
  });
  await automate(guildId);
  await publisher.flush(guildId);
  const row = store.db.prepare('SELECT * FROM messages WHERE key = ?').get(`dashboard:${guildId}`);
  if (row.last_error) throw new UserError(`Settings saved, but posting failed: ${row.last_error}. I’ll keep retrying.`);
  const reminders = JSON.parse(`[${settings.reminders}]`)
    .map((m) => (m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`)).join(', ') || 'none';
  await interaction.editReply([
    `✅ **Saved.** Card: https://discord.com/channels/${guildId}/${row.channel_id}/${row.message_id}`,
    `Voice: <#${settings.voice_channel_id}> · Timezone: ${settings.timezone} · Length: ${settings.duration_min} min`,
    `Reminders: ${reminders} · Suggestions: ${settings.total_limit} per night, ${settings.suggestion_limit} each, ${settings.bot_picks} from me · Statuses: ${settings.statuses ? 'on' : 'off'}`,
    settings.sticky_enabled
      ? `Sticky card: on in <#${store.cardChannel(settings)}>, moves after ${settings.sticky_every} messages, at least ${settings.sticky_cooldown_min} min apart`
      : 'Sticky card: off (`sticky:True` to turn it on)',
    `Ratings: ${settings.rating_days ? `open for ${settings.rating_days} days` : 'off'}`,
    'Now just run `/movie-night`.',
  ].join('\n'));
}

/** The quick commands: private answers to common questions. */
async function answer(interaction, { store }) {
  const { guildId, commandName } = interaction;
  if (!store.guild(guildId)) throw new UserError('Movie Night isn’t set up here yet.');
  store.tick();
  let reply;
  if (commandName === 'movie-history') reply = extras.historyList(store, guildId, 0);
  else if (commandName === 'movie-stats') reply = extras.statistics(store, guildId);
  else if (commandName === 'my-suggestions') {
    if (!store.activeEvent(guildId)) throw new UserError('No movie night is active right now.');
    reply = extras.mine(store, store.activeEvent(guildId), interaction.user.id);
  } else {
    const next = store.activeEvent(guildId);
    reply = next ? summary(store, next) : { content: 'No movie night is scheduled yet.' };
  }
  await interaction.reply({ ...reply, flags: MessageFlags.Ephemeral });
}

async function run(interaction, context) {
  if (['next-movie', 'my-suggestions', 'movie-history', 'movie-stats'].includes(interaction.commandName)) {
    await answer(interaction, context);
  } else if (interaction.commandName === 'movie-night') await schedule(interaction, context);
  else if (interaction.commandName === 'movie-night-setup') await setup(interaction, context);
}

const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
async function autocomplete(interaction) {
  const typed = interaction.options.getFocused().toLowerCase().replace(/ /g, '_');
  await interaction.respond(zones.filter((z) => z.toLowerCase().includes(typed)).slice(0, 25)
    .map((z) => ({ name: z, value: z })));
}

module.exports = { commands, run, autocomplete };
