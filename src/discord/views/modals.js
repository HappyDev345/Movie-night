'use strict';
const { LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { id } = require('../ids');
const { cut } = require('./common');

function modal(customId, title, fields) {
  return new ModalBuilder().setCustomId(customId).setTitle(cut(title, 45)).addLabelComponents(fields.map((f) => {
    const input = new TextInputBuilder()
      .setCustomId(f.id)
      .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(f.required ?? false)
      .setMaxLength(f.max);
    if (f.value) input.setValue(String(f.value).slice(0, f.max));
    if (f.placeholder) input.setPlaceholder(f.placeholder);
    const label = new LabelBuilder().setLabel(f.label).setTextInputComponent(input);
    if (f.hint) label.setDescription(cut(f.hint, 100));
    return label;
  }));
}

const eventModal = (action, args, title, zone, values = {}) => modal(id(action, ...args), title, [
  { id: 'name', label: 'Name', max: 80, required: true, value: values.name, placeholder: 'Friday Fright Night' },
  { id: 'starts', label: 'Movie date and time', max: 40, required: true, value: values.starts, placeholder: 'friday 7:30pm  or  14/02 19:30', hint: `Day/month order. Timezone: ${zone}` },
  { id: 'closes', label: 'Voting closes', max: 40, value: values.closes, placeholder: 'friday 5pm', hint: 'Leave blank for 2 hours before the movie.' },
  { id: 'description', label: 'Description (optional)', max: 500, long: true, value: values.description, placeholder: 'Where to meet, what to bring…' },
]);

const addMoviesModal = (eventId) => modal(id('saveadd', eventId), 'Add movies', [
  { id: 'list', label: 'One movie per line', max: 2000, long: true, required: true, placeholder: 'Arrival (2016)\nPaddington 2 (2017) https://…', hint: 'Year and link are optional.' },
]);

const movieModal = (customId, title, values = {}) => modal(customId, title, [
  { id: 'title', label: 'Movie title', max: 90, required: true, value: values.title },
  { id: 'year', label: 'Year (optional)', max: 4, value: values.year },
  { id: 'link', label: 'Link (optional)', max: 200, value: values.link, placeholder: 'https://…' },
]);

const reopenModal = (eventId, zone) => modal(id('savereopen', eventId), 'Reopen voting', [
  { id: 'closes', label: 'New voting deadline', max: 40, required: true, placeholder: 'friday 5pm', hint: `Timezone: ${zone}` },
]);

module.exports = { eventModal, addMoviesModal, movieModal, reopenModal };
