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

3. Invite the bot to your server with the `bot` and `applications.commands` OAuth scopes. It needs permission to view and send messages in the chosen countdown channel and to read message history so it can update the existing countdown after restarts.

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
| `list` | Everyone | List scheduled movie nights and event IDs |
| `show` | Everyone | Show event details and movie IDs |
| `add-movie` | Manage Server | Add a movie option |
| `remove-movie` | Manage Server | Remove an option and its votes |
| `open-voting` | Manage Server | Start voting |
| `close-voting` | Manage Server | Close voting early |
| `vote` | Everyone | Vote or change your vote while voting is open |
| `announce` | Manage Server | Post the result; ties are announced as co-winners |
| `help` | Everyone | Show command usage |
| `privacy` | Everyone | Explain stored data and how it is used |

Use `/movie-night show` to find the movie IDs needed for `vote` and `remove-movie`. Event times must be ISO 8601 date-times with an explicit timezone, for example `2027-02-14T19:00+11:00`. The bot updates each countdown message every minute and automatically closes voting when its deadline passes. Event data and votes are stored in SQLite and survive restarts.

## Privacy

The bot stores event titles and dates, server/channel IDs, the event creator's Discord ID, countdown message IDs, voting state, and each voter's Discord ID with their selected movie. It does not store usernames, ordinary message contents, or DMs. Data is kept in the host's SQLite database until the bot operator deletes it; members can use `/movie-night privacy` to see this notice. There is currently no self-service data deletion command, so contact the bot operator for removal requests.

## Artwork

Generated bot artwork is in `assets/movie-night-avatar.png` (profile picture) and `assets/movie-night-banner.png` (banner). Upload the files in the Discord Developer Portal's application settings.

## Tests

Run the database workflow tests with:

```sh
npm test
```
