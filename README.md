# 🍿 Movie Night

Run `/movie-night`, enter a date and time, and the bot runs the rest: movie picks, suggestions, voting, tie-breakers, the announcement, a Discord Scheduled Event, reminders and its own status.

## Features

- Varied picks from TMDB (you choose how many), plus member suggestions with TMDB search
- One persistent card that changes with each stage, with posters and countdowns
- Public vote totals; who voted for what stays private
- Automatic deadlines, one-hour tie-breaker and, if still tied, a recorded random pick
- Automatic winner announcement and reminders
- A Discord Scheduled Event that is renamed for the winner and completed afterwards
- One active night per server, with past nights kept
- Going / Maybe / Can't make it attendance
- Members can view, replace and remove their own suggestions
- Optionally keeps the card at the bottom of a busy channel
- Post-movie star ratings, history and community statistics
- Recovers from restarts, deleted cards and events, and failed requests

## Requirements

- Node.js 22 or newer
- A Discord application and bot token
- A free TMDB account for automatic picks (optional; non-commercial use only)

## Install

From the repository folder (the one containing `package.json`):

```sh
npm install
copy .env.example .env     # macOS/Linux: cp .env.example .env
```

Put your bot token in `.env`, then run `npm start`.

## Upgrading an existing installation

1. Stop the bot. Pull the new code and run `npm install`.
2. Add `TMDB_API_TOKEN` to your `.env`.
3. In Discord, give the bot **Create Events**, **Manage Events** and **Connect** (re-invite it, or edit its role).
4. Run `npm start`. The database is copied to `<database>.backup-v2` before it is upgraded.
5. Run `/movie-night-setup voice_channel:…`.

How existing nights are converted: open suggestions and voting carry on; voting that had closed but was not announced is now decided and announced automatically; announced nights keep their top-voted movie; finished nights stay in **Past nights**.

To go back, stop the bot, restore the backup file over the database (delete the `-wal` and `-shm` files beside it) and check out the previous commit.

A database from the very first slash-command bot is left untouched, and a `-v2` file is created beside it.

## TMDB setup

1. Create an account at [themoviedb.org](https://www.themoviedb.org/) and request an API key under **Settings → API** (see [getting started](https://developer.themoviedb.org/docs/getting-started)).
2. Put the **API Read Access Token** (or the shorter API Key) in `.env` as `TMDB_API_TOKEN`.
3. TMDB's terms require its logo beside the credit. Download an approved logo from their site and save it as `assets/tmdb-logo.png`; it then appears under **How it works** next to the credit.

Without a token everything still works; members supply the movies. TMDB's free API is for non-commercial use.

## Discord setup

1. In the [Developer Portal](https://discord.com/developers/applications), create an application, open **Bot** and copy the token.
2. Under **OAuth2 → URL Generator**, tick the `bot` and `applications.commands` scopes.
3. Tick: **View Channels, Send Messages, Embed Links, Attach Files, Read Message History, Connect, Create Events, Manage Events**.
4. Open the generated link and add the bot to your server.

No privileged intents are needed (the sticky card counts messages without reading them). The bot uses `Guilds`, `GuildMessages` and `GuildScheduledEvents`. The artwork in `assets/` can be used as its avatar and banner. For a stage channel, the bot must also be a stage moderator.

## Docker deployment (Linux server)

### Requirements

- A 64-bit Linux server, AMD64 (`x86_64`) or ARM64 (`aarch64`); check with `uname -m`
- [Docker Engine with the Compose plugin](https://docs.docker.com/engine/install/) and Git
- Your bot token, and optionally a TMDB token
- Outgoing internet access. No ports need to be opened.

The commands below assume your user can run `docker`. If not, put `sudo` in front.

### Install and start

```sh
git clone https://github.com/HappyDev345/Movie-night.git
cd Movie-night
cp .env.example .env
nano .env                      # set DISCORD_TOKEN and TMDB_API_TOKEN
chmod 600 .env
docker compose up -d --build
docker compose logs -f         # wait for "Ready as …", then press Ctrl+C
```

Then run `/movie-night-setup` in Discord (new installations only).

**Only run one copy of the bot per token.** Stop it on any other computer first, or both will respond.

Write values in `.env` without quotes. The database is kept in the Docker volume `movie-night-data`, and Compose sets `DATABASE_PATH` itself. To use a different file name in the volume, add `DATABASE_FILE=name.sqlite` to `.env`.

### Everyday commands

Run these from the `Movie-night` folder.

| Task | Command |
| --- | --- |
| Logs | `docker compose logs -f --tail 100` |
| Status | `docker compose ps` |
| Restart | `docker compose restart` |
| Apply a change to `.env` | `docker compose up -d` |
| Stop | `docker compose stop` |
| Start again | `docker compose start` |
| Remove the container (data is kept) | `docker compose down` |

**Never run `docker compose down -v`**: `-v` deletes the database.

The bot restarts after crashes and reboots, unless you stopped it. Deadlines missed while it was off are processed when it starts.

### Update

```sh
mkdir -p backups
docker compose stop
docker compose cp bot:/app/data "./backups/$(date +%F-%H%M%S)"
git pull
docker compose up -d --build
docker compose logs --tail 50
```

### Back up

```sh
mkdir -p backups
docker compose stop
docker compose cp bot:/app/data "./backups/$(date +%F-%H%M%S)"
docker compose start
```

Stopping first gives a consistent copy. Copy the whole folder, including any `-wal` file. Keep copies somewhere other than this server too.

### Restore, or move your data from another computer

Put `movie-night.sqlite` (and any `-wal` file beside it) in a folder such as `backups/restore`. If it comes from another computer, stop the bot there first. Then:

```sh
docker compose up --no-start --build   # creates the volume if it is new
docker compose stop
docker run --rm --user root -v movie-night-data:/app/data -v "$PWD/backups/restore:/restore:ro" movie-night-bot sh -c '
  test -f /restore/movie-night.sqlite || exit 1
  cd /app/data && rm -f movie-night.sqlite movie-night.sqlite-wal movie-night.sqlite-shm
  cp /restore/movie-night.sqlite* . && chown -R node:node .'
docker compose up -d
```

This replaces the current database, so back it up first.

To go back to an older version of the bot, run `git checkout <commit>` before the steps above and restore the backup taken before that update. The commit must be one that includes the Docker files. `git switch main` returns to the latest version.

### Building for AMD64 and ARM64

Building on the server itself, as above, always matches its processor. To build on another machine (`docker buildx` is included with Docker):

```sh
docker run --privileged --rm tonistiigi/binfmt --install all   # once, for emulation
docker buildx build --platform linux/arm64 -t movie-night-bot --load .   # or linux/amd64
docker save movie-night-bot | gzip > movie-night-bot.tar.gz
```

On the server, in the `Movie-night` folder with `.env`:

```sh
gunzip -c movie-night-bot.tar.gz | docker load
docker compose up -d --no-build
```

### Troubleshooting

| Problem | What to do |
| --- | --- |
| `permission denied … docker.sock` | Use `sudo`, or `sudo usermod -aG docker $USER` and log in again |
| `docker: 'compose' is not a command` | Install the Compose plugin |
| `env file .env not found` | `cp .env.example .env` and fill it in |
| Restarting repeatedly | `docker compose logs --tail 50`; usually a missing or wrong `DISCORD_TOKEN` |
| `SQLITE_READONLY` or `SQLITE_CANTOPEN` | `docker compose run --rm --no-deps --user root --cap-add CHOWN --cap-add DAC_OVERRIDE bot chown -R node:node /app/data` |
| Build fails downloading packages | Check internet and DNS, then `docker compose build --no-cache` |
| `exec format error` | The image was built for the other processor; rebuild for this one |
| The bot is online but the card is missing | Run `/movie-night-setup` |

## Environment variables

| Name | Required | Meaning |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Bot token. Keep it private. |
| `TMDB_API_TOKEN` | No | Enables TMDB picks and search. |
| `DEV_GUILD_ID` | No | Registers the command in one server only, where it appears immediately. |
| `DEFAULT_TIMEZONE` | No | Used at first setup. Default `Australia/Sydney`. |
| `DATABASE_PATH` | No | Relative to the repository folder. Default `data/movie-night.sqlite`. |

Global registration (the default) also clears leftover server-only commands. If you switch to `DEV_GUILD_ID` after registering globally, the command appears twice; `node clear-commands.js` removes all commands, and the next start registers them again.

Slash commands are registered automatically at startup.

## Run and test

```sh
npm start
npm test      # no Discord account or token needed
```

Run only one copy of the bot per database. The card is re-checked at every start and recreated if it is missing.

## Commands

| Command | Who | Purpose |
| --- | --- | --- |
| `/movie-night` | Organisers | Enter a date and time |
| `/movie-night-setup` | Manage Server | Settings |
| `/next-movie` | Everyone | Next night, status and deadlines |
| `/my-suggestions` | Everyone | View, replace or remove your suggestions |
| `/movie-history` | Everyone | Past nights, winners, votes and ratings |
| `/movie-stats` | Everyone | Totals, highest rated, most suggested, genres |

Discord doesn't allow a command to run on its own and also have subcommands, which is why setup is separate. Help is the **How it works** button on the card.

## Setup

Run `/movie-night-setup` with a `voice_channel`. Every other option is optional, and running it again changes only what you pass.

| Option | Default |
| --- | --- |
| `channel` | Where you run it |
| `timezone` | `DEFAULT_TIMEZONE` |
| `duration` | 150 minutes |
| `reminders` | `24h, 1h, 10m` (`none` to disable) |
| `suggestion_limit` | 3 per member (1 to 10) |
| `total_limit` | 15 movies per night (2 to 100) |
| `bot_suggestions` | 5 TMDB picks (0 to 20; 0 turns them off) |
| `statuses` | On |
| `organiser_role` | None. `@everyone` clears it |
| `sticky` | Off |
| `sticky_channel` | The announcement channel |
| `sticky_messages` | 5 (2 to 100) |
| `sticky_cooldown` | 5 minutes (1 to 1440) |
| `rating_days` | 7 days from the movie's start (0 turns ratings off) |

## Scheduling

Run `/movie-night` and enter a date (`friday`, `14/02`, `2027-02-14`; day before month) and start time (`7:30pm`, `19:30`). At least 1 hour's notice is needed.

## How a night runs

| When | What happens |
| --- | --- |
| At once | Discord event "Movie TBC", TMDB picks, fresh card, suggestions open |
| 48 h before | Suggestions close, voting opens with a notice |
| 12 h before | Voting closes; winner announced, or a 1 hour tie-breaker |
| Reminder times | A reminder is posted |
| Start | Discord event becomes active |
| Start + duration | Night is completed |

**Suggestion limits:** `total_limit` counts every movie on the list, including TMDB picks and organiser additions. `suggestion_limit` applies to each member. Lowering a limit never removes movies already listed. Suggestions close only at the deadline.

**Short notice** (48 hours or less): there is no 48 hour deadline left to use. Voting closes 12 hours before, or with under 24 hours' notice after 80% of the remaining time. Suggestions get half the time until then. A tie-breaker is shortened if the movie is near.

**Ties:** only the tied movies go to a tie-breaker and everyone votes again. A second tie is settled at random. Both are recorded (**Admin Controls → Statistics**). If nobody votes, all movies count as tied.

**Too few movies at the suggestion deadline:** with one, it wins. With none, the night is cancelled and the channel is told.

## Sticky card

Turn it on with `/movie-night-setup sticky:True`. The full movie night card, with all its buttons, moves back to the bottom of its channel after `sticky_messages` messages from people, no sooner than `sticky_cooldown` after the last move. The new copy is posted before the old one is deleted, so there is only ever one card.

Set `sticky_channel` to keep the card in a chat channel while announcements and reminders stay in the announcement channel. Bots and webhooks don't count. Messages are counted, not read.

## Suggestions and attendance

While suggestions are open, **My suggestions** on the card (or `/my-suggestions`) lets a member replace or remove their own. Organisers can remove any with **Admin Controls → Manage movies**. Two TMDB films are duplicates when their IDs match; hand-typed entries are compared by title and year.

The card shows totals for **Going**, **Maybe** and **Can't make it**. Pressing your current answer removes it. Names are only visible to organisers under **Admin Controls → Attendance**.

## Organiser controls

| Control | When | Effect |
| --- | --- | --- |
| Get recommendations | Suggestions open | More TMDB films, optionally by genre, decade and length |
| Extend suggestions / voting | While open | Moves the saved deadline (must be before the movie) |
| Reopen voting | Winner announced, before the start | Keeps votes, withdraws the winner, announces again at the new deadline |
| Edit date/time | Any active stage | Moves deadlines, reminders and the Discord event, and posts one notice |
| Cancel night | Any active stage | Asks first, then tells the channel and rewrites earlier posts |
| Attendance | Any active stage | Who answered what |

## Ratings

When a night completes, the bot posts once asking members to rate the winner from 1 to 5. Each member has one rating, which they can change until the rating period ends, and can add a short review. The post shows only the average and count. Reviews appear without names to organisers, under **Past nights**. Nights that finished before this feature have no ratings.

## More detail

**Cancelling** a night posts a new cancellation message, and changes its earlier reminders, voting notices and winner announcement to say it is cancelled.

**Admin Controls** (on the card) can add, edit or remove movies, open or close voting early, change the date and time, cancel, or restore a deleted announcement. A deleted Discord event is recreated; cancel from Admin Controls instead.

**Statuses** are shared across a bot's servers, so live details only appear when it serves one server.

## Structure

```
src/
  index.js            startup: config, database, Discord client
  bot.js              events, command registration, 15-second scheduler
  app.js              wires the parts together
  config.js
  tmdb.js             picks, search, caching
  core/               rules with no Discord code: store.js, schedule.js, time.js, errors.js
  db/                 connection and numbered migrations
  discord/
    router.js         the one interaction handler
    permissions.js    who counts as an organiser
    handlers/         setup, member and organiser actions
    views/            embeds, buttons, menus and forms
    publisher.js      keeps posted messages in step with the database
    scheduledEvents.js, presence.js
    render.js, ids.js
test/
```

## How posting stays reliable

Changes are saved first, with a note that certain messages are out of date. The publisher then sends or edits them, retrying with growing delays (up to an hour). Messages are only edited when their content changes, and votes redraw the card at most every 5 seconds. If it cannot tell whether a send worked, it searches the channel's last 100 messages before sending again. This makes duplicates very unlikely, but SQLite and Discord cannot guarantee exactly-once delivery.

## Data

Stored: server, channel and role IDs; movie nights and movies; creator, voter, suggester, attendee and rater Discord IDs, and any reviews written. No usernames or message content. Suggested titles are sent to TMDB for searching. There is no self-service deletion.

## Limitations

- Suggestion search happens after you submit the form; Discord forms have no live autocomplete.
- Data from the first slash-command bot is not imported.
- Messages and errors are in English.
- One running copy per database.
- Duplicate posts are very unlikely but cannot be ruled out.
