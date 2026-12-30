# Movie Night Discord Bot

A Discord bot for scheduling movie nights, collecting votes, and keeping a live countdown in a server channel.

## Requirements

- Node.js 20 or newer
- A Discord application and bot token
- A Discord server where you can install the bot

## Setup

1. Install dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env` and set:
   - `DISCORD_TOKEN`: bot token from the Discord Developer Portal
   - `DISCORD_CLIENT_ID`: application ID
   - `DISCORD_GUILD_ID`: server ID where commands should be registered
   - `DATABASE_PATH` (optional): SQLite file path; defaults to `./data/movie-nights.sqlite`

3. Invite the bot to your server with the `bot` and `applications.commands` OAuth scopes. It needs permission to view and send messages in the chosen countdown channel and to read message history so it can update the existing countdown after restarts. Grant `Attach Files` there if you want large tie announcements to include their full winner list.

4. Start the bot:

   ```sh
   npm start
   ```

Commands are registered for the configured server when the bot starts. Keep `.env` private; it is excluded from Git.

## Commands

All commands use `/movie-night`.

| Command | Who can use it | Purpose |
| --- | --- | --- |
| `create` | Manage Server | Schedule a night, set the vote deadline, and choose the countdown/results channel |
| `list [page]` | Everyone | List scheduled movie nights and event IDs, 5 per page |
| `show event_id [page]` | Everyone | Show event details and movie IDs, 5 per page |
| `add-movie` | Manage Server | Add a movie option |
| `remove-movie` | Manage Server | Remove an option and its votes |
| `open-voting` | Manage Server | Start voting |
| `close-voting` | Manage Server | Close voting early |
| `vote` | Everyone | Vote or change your vote while voting is open |
| `announce event_id` | Manage Server | Post the result; ties are announced as co-winners, with a full-list attachment for large ties |
| `help` | Everyone | Show command usage |
| `privacy` | Everyone | Explain stored data and how it is used |

Use `/movie-night show` to find the movie IDs needed for `vote` and `remove-movie`. `list` and `show` display 5 entries per page; use their optional `page` value to view more. Event times must be complete ISO 8601 date-times with an explicit timezone, for example `2027-02-14T19:00+11:00` or `2027-02-14T08:00Z`.

Countdowns automatically close voting at the deadline, use Discord's live relative-time display, and are edited only when their content changes. The bot verifies saved countdowns at startup, recreates missing messages, and reacts to deletions while online. Event data and votes are stored in SQLite and survive restarts; existing database files are migrated automatically when new columns are needed.

An announcement temporarily prevents voting and movie-option changes while it is being sent. It is recorded as announced only after Discord accepts the message; if sending fails, the claim is released so an admin can retry.

## Privacy

The bot stores event titles and dates, server/channel IDs, the event creator's Discord ID, countdown message IDs, voting state, and each voter's Discord ID with their selected movie. It does not store usernames, ordinary message contents, or DMs. Data is kept in the host's SQLite database until the bot operator deletes it; members can use `/movie-night privacy` to see this notice. There is currently no self-service data deletion command, so contact the bot operator for removal requests.

## Artwork

Generated bot artwork is in `assets/movie-night-avatar.png` (profile picture) and `assets/movie-night-banner.png` (banner). Upload the files in the Discord Developer Portal's application settings.

## Tests

Run the database workflow tests with:

```sh
npm test
```
