# 🍿 Movie Night

A Discord bot that runs movie nights from one persistent event card. Members click buttons and pick from menus. Organisers use **Admin Controls** on the same card.

## Features

- One event card per server, showing the active movie night
- One active night at a time
- Everyone can suggest movies (up to 3 each), which go straight onto the list
- Live public totals, percentages and progress bars, without showing who voted for what
- Voting closes automatically or by hand; results are announced only when an organiser says so
- Ties shown as ties
- Several servers, each with its own channel, timezone and data
- Survives restarts, missed deadlines, deleted messages and failed posts

## Requirements

- Node.js 22 or newer
- A Discord application and bot token

## Install

From the repository folder (the one containing `package.json`):

```sh
npm install
copy .env.example .env     # macOS/Linux: cp .env.example .env
```

Put your bot token in `.env`, then run `npm start`.

## Upgrading from the first version

- Replace your old `.env` with a copy of `.env.example` and add your token. `DISCORD_CLIENT_ID` and `DISCORD_GUILD_ID` are no longer used.
- Old events and votes are not imported. If `DATABASE_PATH` still points at the old database, it is left untouched and a `-v2` file is created beside it.
- Old server-only commands are removed at startup (unless `DEV_GUILD_ID` is set).
- Run `/movie-night setup` once to post the event card.

## Discord setup

1. In the [Developer Portal](https://discord.com/developers/applications), create an application, open **Bot** and copy the token.
2. Under **OAuth2 → URL Generator**, tick the `bot` and `applications.commands` scopes.
3. Tick these permissions: **View Channels, Send Messages, Embed Links, Read Message History**.
4. Open the generated link and add the bot to your server.

No privileged intents are needed. The bot uses `Guilds` and `GuildMessages` (to notice deleted messages). The artwork in `assets/` can be used as the bot's avatar and banner.

## Environment variables

| Name | Required | Meaning |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Bot token. Keep it private. |
| `DEV_GUILD_ID` | No | Registers the command in one server only, where it appears immediately. |
| `DEFAULT_TIMEZONE` | No | Used at first setup. Default `Australia/Sydney`. |
| `DATABASE_PATH` | No | Relative to the repository folder. Default `data/movie-night.sqlite`. |

Global registration (the default) also clears leftover server-only commands. If you switch to `DEV_GUILD_ID` after registering globally, the command appears twice; `node clear-commands.js` removes all commands, and the next start registers them again.

## Run and test

```sh
npm start
npm test      # no Discord account or token needed
```

Run only one copy of the bot per database. The card is re-checked at every start and recreated if it is missing.

## Commands

| Command | Who | Purpose |
| --- | --- | --- |
| `/movie-night setup` | Manage Server | Choose the card's `channel`, the `timezone` and an optional `organiser_role` |
| `/movie-night create` | Organisers | Open the form for the next movie night |
| `/movie-night help` | Everyone | How it works |

## For organisers

1. Run `/movie-night setup` in the channel you want. Running it again updates the same card.
2. Run `/movie-night create`. Leave "Voting closes" blank to close 2 hours before the movie. The card updates with suggestions open.
3. Use **Admin Controls** to add or remove movies, close suggestions and **Open voting** (at least 2 movies).
4. When voting has closed, press **Announce results**.

Organisers are people with **Manage Server**. Setting `organiser_role` also lets that role in; it is off unless you set it, and `@everyone` clears it. `/movie-night` is visible to everyone, and each organiser action checks permission.

| State | What can happen |
| --- | --- |
| Suggestions open | Members suggest; close suggestions; open voting; edit; cancel |
| Suggestions closed | Reopen suggestions; open voting; edit; cancel |
| Voting open | Vote; manage movies; close voting; cancel |
| Voting closed | Announce; reopen with a new deadline; cancel |
| Results announced | Restore a deleted announcement; mark completed; create the next night |
| Completed | Listed under **Past nights** |
| Cancelled | Card shows it until the next night is created |

An announced night completes itself 12 hours after the movie starts, or when you create the next one. A deleted card is recreated. A deleted announcement stays deleted until you press **Restore announcement**.

## For members

Press 💡 **Suggest a movie** while suggestions are open, and 🗳️ **Vote** while voting is open. You can change your vote until it closes.

## Structure

```
src/
  index.js            startup: config, database, Discord client
  bot.js              events, command registration, 15-second scheduler
  app.js              wires the parts together
  config.js
  core/               rules with no Discord code: store.js, time.js, errors.js
  db/                 connection and numbered migrations
  discord/
    router.js         the one interaction handler
    permissions.js    who counts as an organiser
    handlers/         setup, member and organiser actions
    views/            embeds, buttons, menus and forms
    publisher.js      keeps posted messages in step with the database
    render.js, ids.js
test/
```

## How posting stays reliable

Changes are saved first, with a note that certain messages are out of date. The publisher then sends or edits them, retrying with growing delays (up to an hour). Messages are only edited when their content changes, and votes redraw the card at most every 5 seconds. If it cannot tell whether a send worked, it searches the channel's last 100 messages before sending again. This makes duplicates very unlikely, but SQLite and Discord cannot guarantee exactly-once delivery.

## Data

Stored: server, channel and role IDs; movie nights and movies; creator, voter and suggester Discord IDs. No usernames or message content. There is no self-service deletion.

## Limitations

- Data from the old bot is not imported.
- A night whose deadline passes during suggestions waits for an organiser to edit or cancel it.
- No reminders or pings.
- English only.
