'use strict';
const { MessageFlags } = require('discord.js');
const { isOrganiser } = require('./permissions');
const { UserError } = require('../core/errors');
const { parseId } = require('./ids');
const member = require('./handlers/member');
const { handlers: organiser } = require('./handlers/organiser');
const setup = require('./handlers/setup');

const actions = new Map([
  ...Object.entries(member).map(([name, h]) => [name, h]),
  ...Object.entries(organiser).map(([name, h]) => [name, { ...h, restricted: true }]),
]);

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

/** One handler for every interaction, so buttons keep working after a restart. */
function createRouter({ store, publisher, tmdb, automate, config, log = console }) {
  async function component(interaction) {
    const parsed = parseId(interaction.customId);
    if (!parsed) return; // not ours
    const action = actions.get(parsed.action);
    if (!action || !interaction.guildId || !store.guild(interaction.guildId)) {
      await interaction.reply(ephemeral('That control is out of date. Use the Movie Night dashboard.'));
      return;
    }
    const ctx = {
      store,
      tmdb,
      log,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      organiser: isOrganiser(interaction, store.guild(interaction.guildId)),
      args: parsed.args,
      values: interaction.values ?? [],
      fields: (...names) => Object.fromEntries(names.map((n) => [n, interaction.fields.getTextInputValue(n)])),
    };
    if (action.restricted && !ctx.organiser) {
      await interaction.reply(ephemeral('🔒 Only organisers can do that.'));
      return;
    }
    if (action.modal) {
      // A modal must be the first response, so nothing may be deferred here.
      await interaction.showModal(action.run(ctx));
      return;
    }

    // Acknowledge at once. Private panels update in place; public posts get a private reply.
    const inPlace = Boolean(interaction.message?.flags?.has(MessageFlags.Ephemeral));
    if (inPlace) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      store.tick();
      await interaction.editReply(await action.run(ctx));
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      if (inPlace) await interaction.followUp(ephemeral(`⚠️ ${error.message}`));
      else await interaction.editReply({ content: `⚠️ ${error.message}` });
    } finally {
      await automate(interaction.guildId);
    }
  }

  return async function handle(interaction) {
    try {
      if (interaction.isChatInputCommand()) {
        await setup.run(interaction, { store, publisher, automate, config });
      } else if (interaction.isAutocomplete()) {
        await setup.autocomplete(interaction);
      } else if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
        await component(interaction);
      }
    } catch (error) {
      const expected = error instanceof UserError;
      if (!expected) log.error('Interaction failed:', error);
      if (interaction.isAutocomplete()) return;
      const response = ephemeral(`⚠️ ${expected ? error.message : 'Something went wrong. Please try again.'}`);
      const send = interaction.deferred || interaction.replied ? 'followUp' : 'reply';
      await interaction[send](response).catch((e) => log.error('Could not report the failure:', e.message));
    }
  };
}

module.exports = { createRouter, actions };
