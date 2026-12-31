'use strict';
const { PermissionFlagsBits } = require('discord.js');

/** Manage Server, or the extra role if the server has opted into one. */
function isOrganiser(interaction, settings) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const role = settings?.organiser_role_id;
  const roles = interaction.member?.roles;
  return Boolean(role && (roles?.cache ? roles.cache.has(role) : roles?.includes?.(role)));
}

module.exports = { isOrganiser };
