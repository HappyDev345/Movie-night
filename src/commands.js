const {
  ChannelType,
  SlashCommandBuilder,
} = require("discord.js");

const command = new SlashCommandBuilder()
  .setName("movie-night")
  .setDescription("Organize a movie night and vote on what to watch.")
  .addSubcommand((subcommand) =>
    subcommand
      .setName("create")
      .setDescription("Schedule a movie night and start its countdown.")
      .addStringOption((option) =>
        option.setName("title").setDescription("Movie-night event name").setRequired(true).setMaxLength(80),
      )
      .addStringOption((option) =>
        option
          .setName("starts_at")
          .setDescription("Event start as ISO 8601 with timezone, e.g. 2027-02-14T19:00+11:00")
          .setRequired(true)
          .setMaxLength(40),
      )
      .addStringOption((option) =>
        option
          .setName("vote_deadline")
          .setDescription("Voting deadline as ISO 8601 with timezone")
          .setRequired(true)
          .setMaxLength(40),
      )
      .addChannelOption((option) =>
        option
          .setName("channel")
          .setDescription("Channel for the live countdown and result")
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("list")
      .setDescription("List scheduled movie nights and their event IDs.")
      .addIntegerOption((option) =>
        option.setName("page").setDescription("Page number to view").setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("show")
      .setDescription("Show the movies and voting status for a movie night.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      )
      .addIntegerOption((option) =>
        option.setName("page").setDescription("Page number to view").setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("add-movie")
      .setDescription("Add a movie option.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      )
      .addStringOption((option) =>
        option.setName("title").setDescription("Movie title").setRequired(true).setMaxLength(120),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("remove-movie")
      .setDescription("Remove a movie option by its ID.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      )
      .addIntegerOption((option) =>
        option.setName("movie_id").setDescription("Movie ID shown by /movie-night show").setRequired(true).setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("open-voting")
      .setDescription("Open voting for a movie night.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("close-voting")
      .setDescription("Close voting for a movie night.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("vote")
      .setDescription("Vote for a movie, or change your existing vote.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      )
      .addIntegerOption((option) =>
        option.setName("movie_id").setDescription("Movie ID shown by /movie-night show").setRequired(true).setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("announce")
      .setDescription("Post the voting result in the movie-night channel.")
      .addIntegerOption((option) =>
        option.setName("event_id").setDescription("Movie-night event ID").setRequired(true).setMinValue(1),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("help")
      .setDescription("Show the bot's commands and how to use them."),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("privacy")
      .setDescription("See what data the bot stores and why."),
  );

module.exports = { command };
