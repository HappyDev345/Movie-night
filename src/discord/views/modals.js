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

const whenFields = (values) => [
  { id: 'date', label: 'Date (day/month)', max: 20, required: true, value: values.date, placeholder: 'friday  or  14/02  or  2027-02-14' },
  { id: 'time', label: 'Start time', max: 10, required: true, value: values.time, placeholder: '7:30pm  or  19:30' },
];

const scheduleModal = (zone, values = {}) => modal(id('savecreate'), 'Schedule movie night',
  whenFields(values).map((f) => ({ ...f, hint: `Timezone: ${zone}` })));

const editModal = (eventId, values = {}) => modal(id('saveedit', eventId), 'Edit movie night', [
  ...whenFields(values),
  { id: 'name', label: 'Name', max: 60, value: values.name },
]);

const addMoviesModal = (eventId) => modal(id('saveadd', eventId), 'Add movies', [
  { id: 'list', label: 'One movie per line', max: 2000, long: true, required: true, placeholder: 'Arrival (2016)\nPaddington 2 (2017) https://…', hint: 'Year and link are optional.' },
]);

const movieModal = (customId, title, values = {}) => modal(customId, title, [
  { id: 'title', label: 'Movie title', max: 90, required: true, value: values.title },
  { id: 'year', label: 'Year (optional)', max: 4, value: values.year },
  { id: 'link', label: 'Link (optional)', max: 200, value: values.link, placeholder: 'https://…' },
]);

const deadlineModal = (action, args, title, zone, value) => modal(id(action, ...args), title, [
  { id: 'until', label: 'New deadline', max: 40, required: true, value, placeholder: 'friday 7pm  or  14/02 19:00', hint: `Day/month. Timezone: ${zone}` },
]);

const reviewModal = (eventId, value) => modal(id('savereview', eventId), 'Your review', [
  { id: 'review', label: 'A sentence or two (organisers can read it)', max: 300, long: true, value },
]);

module.exports = { deadlineModal, reviewModal, scheduleModal, editModal, addMoviesModal, movieModal };
