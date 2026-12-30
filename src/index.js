require("dotenv").config();

const {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  PermissionFlagsBits,
  REST,
  Routes,
} = require("discord.js");
const { randomUUID } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { publishAnnouncement } = require("./announcement");
const { command } = require("./commands");
const { parseDateTime } = require("./dateTime");
const { createDatabase } = require("./db");
const {
  buildAnnouncement,
  buildMovieListPage,
  buildNightListPage,
  countdownContent,
  countdownNeedsSync,
} = require("./presentation");

const helpText = [
  "**Movie Night Bot — commands**",
  "`/movie-night create` — schedule a night and post its countdown (Manage Server).",
  "`/movie-night list [page]` — find event IDs (5 per page).",
  "`/movie-night show event_id [page]` — see movie options and their IDs (5 per page).",
  "`/movie-night add-movie event_id title` — add an option (Manage Server).",
  "`/movie-night remove-movie event_id movie_id` — remove an option (Manage Server).",
  "`/movie-night open-voting event_id` / `close-voting event_id` — manage voting (Manage Server).",
  "`/movie-night vote event_id movie_id` — vote or change your vote while voting is open.",
  "`/movie-night announce event_id` — post the result (Manage Server).",
  "`/movie-night help` — show this command guide.",
  "`/movie-night privacy` — learn what data is stored.",
  "Use `show` to find movie IDs. Event dates must include a timezone, for example `2027-02-14T19:00+11:00`.",
].join("\n");

const privacyText = [
  "**Movie Night Bot — privacy**",
  "The bot stores movie-night titles, event dates, server and channel IDs, the creator's Discord ID, countdown message IDs, and voting state in its local SQLite database.",
  "Votes are stored with the voter's Discord ID and selected movie so each member can vote once and change their vote. The bot does not store usernames, regular message contents, or DMs.",
  "This data is used to run events, update countdowns, and tally results. The bot operator and anyone with access to the host machine can access the database.",
  "Data stays in the database until the bot operator deletes it. There is no self-service data deletion command; contact the bot operator if you need stored data removed.",
].join("\n");

const requiredEnvironment = [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "DISCORD_GUILD_ID",
];

for (const name of requiredEnvironment) {
  if (!process.env[name]) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

const databasePath = path.resolve(process.env.DATABASE_PATH || "./data/movie-nights.sqlite");
mkdirSync(path.dirname(databasePath), { recursive: true });
const db = createDatabase(databasePath);
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  partials: [Partials.Message],
});
let countdownUpdateRunning = false;
let countdownUpdatePending = false;
let countdownForceVerifyPending = false;

async function synchronizeCountdowns(forceVerify) {
  db.closeExpiredVoting(Date.now());
  for (const night of db.listNights()) {
    try {
      const content = countdownContent(night);
      if (!countdownNeedsSync(night, content, forceVerify)) {
        continue;
      }

      const channel = await client.channels.fetch(night.channel_id);
      if (!channel || !channel.isTextBased() || !channel.messages) {
        throw new Error(`Countdown channel ${night.channel_id} is unavailable or is not a text channel.`);
      }

      let message = night.countdown_message_id
        ? await channel.messages.fetch(night.countdown_message_id).catch((error) => {
          if (error.code === 10008) return null;
          throw error;
        })
        : null;

      if (message) {
        if (message.content !== content) {
          await message.edit({ content, allowedMentions: { parse: [] } });
        }
        db.setCountdownContent(night.id, content);
      } else {
        message = await channel.send({ content, allowedMentions: { parse: [] } });
        try {
          db.setCountdownMessage(message.id, content, night.id);
        } catch (error) {
          await message.delete().catch((deleteError) =>
            console.error(`Could not remove untracked countdown message ${message.id}:`, deleteError),
          );
          throw error;
        }
      }
    } catch (error) {
      console.error(`Could not update countdown for movie night #${night.id}:`, error);
    }
  }
}

async function updateCountdowns(forceVerify = false) {
  if (countdownUpdateRunning) {
    countdownUpdatePending = true;
    if (forceVerify) {
      countdownForceVerifyPending = true;
    }
    return;
  }

  countdownUpdateRunning = true;
  try {
    let verify = forceVerify;
    do {
      countdownUpdatePending = false;
      verify = verify || countdownForceVerifyPending;
      countdownForceVerifyPending = false;
      await synchronizeCountdowns(verify);
      verify = false;
    } while (countdownUpdatePending);
  } finally {
    countdownUpdateRunning = false;
  }
}

function getNight(interaction) {
  const nightId = interaction.options.getInteger("event_id");
  const night = db.getNight(nightId);
  if (!night || night.guild_id !== interaction.guildId) {
    throw new Error(`Movie night #${nightId} was not found in this server.`);
  }
  return night;
}

function requireAdmin(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    throw new Error("You need the Manage Server permission to use this action.");
  }
}

async function handleCreate(interaction) {
  requireAdmin(interaction);
  const title = interaction.options.getString("title", true).trim();
  const startsAt = parseDateTime(interaction.options.getString("starts_at", true), "Event start");
  const voteDeadline = parseDateTime(interaction.options.getString("vote_deadline", true), "Voting deadline");
  const channel = interaction.options.getChannel("channel", true);

  if (voteDeadline <= Date.now()) {
    throw new Error("The voting deadline must be in the future.");
  }
  if (startsAt <= voteDeadline) {
    throw new Error("The movie-night start time must be after the voting deadline.");
  }
  if (!title) {
    throw new Error("Movie-night title cannot be empty.");
  }

  await interaction.deferReply({ ephemeral: true });
  const night = db.createNight({
    title,
    guildId: interaction.guildId,
    channelId: channel.id,
    startsAt,
    voteDeadline,
    createdBy: interaction.user.id,
    createdAt: Date.now(),
  });

  let message;
  try {
    message = await channel.send({
      content: countdownContent(night),
      allowedMentions: { parse: [] },
    });
    db.setCountdownMessage(message.id, countdownContent(night), night.id);
  } catch (error) {
    if (message) {
      await message.delete().catch((deleteError) =>
        console.error(`Could not remove failed countdown message ${message.id}:`, deleteError),
      );
    }
    db.deleteNight(night.id);
    throw new Error(`Could not create the countdown message; movie night #${night.id} was rolled back. ${error.message}`);
  }
  await interaction.editReply({
    content: `Created movie night **#${night.id}: ${title}**. Add options with \`/movie-night add-movie\`, then open voting.`,
  });
}

async function handleInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "movie-night") return;
  const subcommand = interaction.options.getSubcommand();

  try {
    if (subcommand === "create") {
      await handleCreate(interaction);
      return;
    }

    if (subcommand === "list") {
      const nights = db.listNights().filter((night) => night.guild_id === interaction.guildId);
      const page = interaction.options.getInteger("page") || 1;
      const content = buildNightListPage(nights, page);
      await interaction.reply({ content, ephemeral: true });
      return;
    }

    if (subcommand === "help") {
      await interaction.reply({ content: helpText, ephemeral: true });
      return;
    }

    if (subcommand === "privacy") {
      await interaction.reply({ content: privacyText, ephemeral: true });
      return;
    }

    if (subcommand === "show") {
      const night = getNight(interaction);
      db.closeExpiredVoting(Date.now());
      const movies = db.listMovies(night.id);
      const page = interaction.options.getInteger("page") || 1;
      await interaction.reply({
        content: buildMovieListPage(db.getNight(night.id), movies, page),
        ephemeral: true,
      });
      return;
    }

    const night = getNight(interaction);
    if (["add-movie", "remove-movie", "open-voting", "close-voting", "announce"].includes(subcommand)) {
      requireAdmin(interaction);
    }

    if (subcommand === "add-movie") {
      if (night.announced_at) throw new Error("This movie night has already been announced.");
      if (db.isAnnouncementInProgress(night)) throw new Error("An announcement is in progress; try again shortly.");
      const title = interaction.options.getString("title", true).trim();
      if (!title) throw new Error("Movie title cannot be empty.");
      const movie = db.addMovie(night.id, title);
      await interaction.reply({ content: `Added **${movie.title}** as movie #${movie.id}.`, ephemeral: true });
    } else if (subcommand === "remove-movie") {
      if (night.announced_at) throw new Error("This movie night has already been announced.");
      if (db.isAnnouncementInProgress(night)) throw new Error("An announcement is in progress; try again shortly.");
      db.closeExpiredVoting(Date.now());
      const currentNight = db.getNight(night.id);
      const movieId = interaction.options.getInteger("movie_id", true);
      const movie = db.getMovie(night.id, movieId);
      if (!movie) throw new Error(`Movie #${movieId} was not found for this movie night.`);
      if (db.isVotingOpen(currentNight) && db.listMovies(night.id).length === 1) {
        throw new Error("Add another movie option or close voting before removing the last option.");
      }
      db.removeMovie(night.id, movieId);
      await interaction.reply({ content: `Removed **${movie.title}** and its votes.`, ephemeral: true });
    } else if (subcommand === "open-voting") {
      db.closeExpiredVoting(Date.now());
      const currentNight = db.getNight(night.id);
      if (night.announced_at) throw new Error("This movie night has already been announced.");
      if (db.isAnnouncementInProgress(currentNight)) throw new Error("An announcement is in progress; try again shortly.");
      if (currentNight.vote_deadline <= Date.now()) throw new Error("The voting deadline has passed.");
      if (db.listMovies(night.id).length === 0) throw new Error("Add at least one movie before opening voting.");
      db.setVotingOpen(night.id, true);
      await interaction.reply({ content: `Voting is open for **${night.title}**.`, ephemeral: true });
      await updateCountdowns();
    } else if (subcommand === "close-voting") {
      db.setVotingOpen(night.id, false);
      await interaction.reply({ content: `Voting is closed for **${night.title}**.`, ephemeral: true });
      await updateCountdowns();
    } else if (subcommand === "vote") {
      db.closeExpiredVoting(Date.now());
      const currentNight = db.getNight(night.id);
      if (db.isAnnouncementInProgress(currentNight)) throw new Error("An announcement is in progress; voting is temporarily paused.");
      if (!db.isVotingOpen(currentNight)) throw new Error("Voting is not open for this movie night.");
      const movieId = interaction.options.getInteger("movie_id", true);
      const movie = db.getMovie(night.id, movieId);
      if (!movie) throw new Error(`Movie #${movieId} was not found for this movie night.`);
      const previousVote = db.getVote(night.id, interaction.user.id);
      db.castVote(night.id, interaction.user.id, movieId);
      await interaction.reply({
        content: previousVote
          ? `Your vote is now **${movie.title}**.`
          : `You voted for **${movie.title}**.`,
        ephemeral: true,
      });
    } else if (subcommand === "announce") {
      if (night.announced_at) throw new Error("The result for this movie night has already been announced.");
      await interaction.deferReply({ ephemeral: true });
      const claimToken = randomUUID();
      const announced = await publishAnnouncement(db, night.id, claimToken, async () => {
        const results = db.getResults(night.id);
        const topVotes = results[0]?.votes || 0;
        const winners = topVotes ? results.filter((result) => result.votes === topVotes) : [];
        const announcement = buildAnnouncement(night, winners);
        const channel = await client.channels.fetch(night.channel_id);
        if (!channel || !channel.isTextBased()) throw new Error("The movie-night channel is unavailable.");
        const payload = {
          content: announcement.content,
          allowedMentions: { parse: [] },
          nonce: String(night.id),
          enforceNonce: true,
        };
        if (announcement.attachment) {
          payload.files = [announcement.attachment];
        }
        await channel.send(payload);
      });
      if (!announced) {
        const currentNight = db.getNight(night.id);
        if (currentNight.announced_at) throw new Error("The result for this movie night has already been announced.");
        throw new Error("Another administrator is announcing this movie night. Try again shortly.");
      }
      await interaction.editReply({ content: `Posted the result for **${night.title}**.` });
      await updateCountdowns();
    }
  } catch (error) {
    console.error(`Command /movie-night ${subcommand} failed:`, error);
    const response = { content: error.message || "The command failed unexpectedly.", ephemeral: true };
    if (interaction.deferred) {
      await interaction.editReply(response);
    } else if (interaction.replied) {
      await interaction.followUp(response);
    } else {
      await interaction.reply(response);
    }
  }
}

async function initializeBot(readyClient) {
  console.log(`Logged in as ${readyClient.user.tag}`);
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(
    Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, process.env.DISCORD_GUILD_ID),
    { body: [command.toJSON()] },
  );
  await updateCountdowns(true);
  setInterval(() => {
    updateCountdowns().catch((error) => console.error("Countdown update failed:", error));
  }, 60_000);
}

client.once(Events.ClientReady, (readyClient) => {
  initializeBot(readyClient).catch((error) => {
    console.error("Bot startup failed:", error);
    db.close();
    client.destroy();
    process.exitCode = 1;
  });
});

client.on(Events.InteractionCreate, (interaction) => {
  handleInteraction(interaction).catch((error) => {
    console.error("Discord interaction failed:", error);
  });
});

client.on(Events.MessageDelete, (message) => {
  if (db.clearCountdownMessage(message.id)) {
    updateCountdowns().catch((error) =>
      console.error("Could not recreate a deleted countdown message:", error),
    );
  }
});

client.on(Events.MessageBulkDelete, (messages) => {
  let removedCountdown = false;
  for (const message of messages.values()) {
    removedCountdown = db.clearCountdownMessage(message.id) > 0 || removedCountdown;
  }
  if (removedCountdown) {
    updateCountdowns().catch((error) =>
      console.error("Could not recreate a deleted countdown message:", error),
    );
  }
});

client.on(Events.Error, (error) => console.error("Discord client error:", error));

process.on("SIGINT", () => {
  db.close();
  client.destroy();
  process.exit(0);
});

process.on("SIGTERM", () => {
  db.close();
  client.destroy();
  process.exit(0);
});

client.login(process.env.DISCORD_TOKEN).catch((error) => {
  console.error("Could not log in to Discord:", error);
  process.exitCode = 1;
});
