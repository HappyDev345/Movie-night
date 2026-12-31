'use strict';
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, escapeMarkdown,
} = require('discord.js');
const { id } = require('../ids');

const STATUS = {
  scheduled: { icon: '⏳', label: 'Getting ready', color: 0x99aab5 },
  collecting_suggestions: { icon: '💡', label: 'Suggestions open', color: 0x3498db },
  voting: { icon: '🗳️', label: 'Voting open', color: 0x57f287 },
  runoff: { icon: '⚔️', label: 'Tie-breaker', color: 0xe67e22 },
  winner_announced: { icon: '🏆', label: 'Winner announced', color: 0xf1c40f },
  completed: { icon: '✅', label: 'Completed', color: 0x747f8d },
  cancelled: { icon: '🚫', label: 'Cancelled', color: 0x747f8d },
};
const BRAND = 0x7b4dff;

const time = (ms, style = 'F') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const safe = (text) => escapeMarkdown(String(text), { maskedLink: true });
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Title, year and a link labelled with its real host. */
function movieText(movie, { links = true } = {}) {
  let text = `**${safe(movie.title)}**${movie.year ? ` (${movie.year})` : ''}`;
  if (links && movie.link) {
    const host = new URL(movie.link).hostname.replace(/^www\./, '');
    text += ` · [${safe(host)}](${movie.link.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
  }
  return text;
}

/** Joins whole lines up to a character budget, counting what didn't fit. */
function fitLines(lines, max = 3500) {
  const kept = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > max) break;
    kept.push(line);
    length += line.length + 1;
  }
  if (kept.length < lines.length) kept.push(`*…and ${lines.length - kept.length} more*`);
  return kept.join('\n');
}

const embed = (title, description, color = BRAND) => {
  const built = new EmbedBuilder().setColor(color).setTitle(cut(title, 256));
  if (description) built.setDescription(cut(description, 4096));
  return built;
};

function button(action, args, label, { style = ButtonStyle.Secondary, emoji, disabled = false } = {}) {
  const b = new ButtonBuilder().setCustomId(id(action, ...args)).setLabel(label).setStyle(style).setDisabled(disabled);
  if (emoji) b.setEmoji(emoji);
  return b;
}

/** Buttons in rows of at most five; empty entries are skipped. */
function rows(...groups) {
  return groups.flatMap((group) => {
    const items = group.filter(Boolean);
    const out = [];
    for (let i = 0; i < items.length; i += 5) out.push(new ActionRowBuilder().addComponents(items.slice(i, i + 5)));
    return out;
  });
}

function page(items, index, size) {
  const count = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(0, index || 0), count - 1);
  return { items: items.slice(current * size, (current + 1) * size), current, count };
}

function pager(action, args, { current, count }) {
  if (count < 2) return [];
  return [
    button(action, [...args, current - 1], 'Previous', { emoji: '◀️', disabled: current === 0 }),
    button(action, [...args, current + 1], `Next (${current + 1}/${count})`, { emoji: '▶️', disabled: current === count - 1 }),
  ];
}

function select(action, args, placeholder, options) {
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(id(action, ...args))
    .setPlaceholder(placeholder)
    .addOptions(options.map((o) => ({
      label: cut(o.label, 100),
      value: String(o.value),
      ...(o.description ? { description: cut(o.description, 100) } : {}),
      ...(o.default ? { default: true } : {}),
    }))));
}

/** A complete message, so edits never leave old content behind. */
const view = (embeds, components = []) => ({
  content: '', embeds: [embeds].flat(), components, allowedMentions: { parse: [] },
});

module.exports = {
  STATUS, BRAND, ButtonStyle, time, safe, cut, plural, movieText, fitLines, embed, button, rows, page, pager, select, view,
};
