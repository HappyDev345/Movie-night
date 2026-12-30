const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { publishAnnouncement } = require("../src/announcement");
const { ANNOUNCEMENT_LEASE_MS, createDatabase } = require("../src/db");

function createNight(db) {
  return db.createNight({
    title: "Friday movie night",
    guildId: "guild-1",
    channelId: "channel-1",
    startsAt: Date.now() + 86_400_000,
    voteDeadline: Date.now() + 3_600_000,
    createdBy: "admin-1",
    createdAt: Date.now(),
  });
}

test("a failed Discord send releases the claim and allows a successful retry", async () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    db.setVotingOpen(night.id, true);

    await assert.rejects(
      publishAnnouncement(db, night.id, "failed-attempt", async () => {
        throw new Error("Discord send failed");
      }),
      /Discord send failed/,
    );

    const afterFailure = db.getNight(night.id);
    assert.equal(afterFailure.announced_at, null);
    assert.equal(afterFailure.announcement_claimed_at, null);
    assert.equal(afterFailure.voting_open, 1);

    assert.equal(
      await publishAnnouncement(db, night.id, "retry", async () => {}),
      true,
    );
    const afterRetry = db.getNight(night.id);
    assert.notEqual(afterRetry.announced_at, null);
    assert.equal(afterRetry.announcement_claimed_at, null);
    assert.equal(afterRetry.voting_open, 0);
  } finally {
    db.close();
  }
});

test("a failed announcement-state save leaves the event retryable", async () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    const completeAnnouncement = db.completeAnnouncement;
    db.completeAnnouncement = () => false;

    await assert.rejects(
      publishAnnouncement(db, night.id, "save-failure", async () => {}),
      /result was sent, but the bot could not save its announcement status/,
    );
    assert.equal(db.getNight(night.id).announced_at, null);
    assert.equal(db.getNight(night.id).announcement_claimed_at, null);

    db.completeAnnouncement = completeAnnouncement;
    assert.equal(await publishAnnouncement(db, night.id, "retry", async () => {}), true);
  } finally {
    db.close();
  }
});

test("a failed database completion releases the claim for a retry", async () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    const originalComplete = db.completeAnnouncement;
    let sendCompleted = false;
    db.completeAnnouncement = () => false;

    await assert.rejects(
      publishAnnouncement(db, night.id, "completion-failure", async () => {
        sendCompleted = true;
      }),
      /result was sent, but the bot could not save its announcement status/,
    );
    assert.equal(sendCompleted, true);
    assert.equal(db.getNight(night.id).announced_at, null);
    assert.equal(db.getNight(night.id).announcement_claimed_at, null);

    db.completeAnnouncement = originalComplete;
    assert.equal(await publishAnnouncement(db, night.id, "retry", async () => {}), true);
  } finally {
    db.close();
  }
});

test("only one simultaneous request can publish an event", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "movie-night-announcement-"));
  const databasePath = path.join(directory, "shared.sqlite");
  const db = createDatabase(databasePath);
  const secondConnection = createDatabase(databasePath);
  try {
    const night = createNight(db);
    let finishFirstSend;
    let sendCount = 0;
    const firstRequest = publishAnnouncement(db, night.id, "first", () => {
      sendCount += 1;
      return new Promise((resolve) => {
        finishFirstSend = resolve;
      });
    });

    const secondRequest = await publishAnnouncement(secondConnection, night.id, "second", async () => {
      sendCount += 1;
    });

    assert.equal(secondRequest, false);
    assert.equal(sendCount, 1);
    finishFirstSend();
    assert.equal(await firstRequest, true);
    assert.notEqual(db.getNight(night.id).announced_at, null);
    assert.equal(
      await publishAnnouncement(db, night.id, "third", async () => {
        sendCount += 1;
      }),
      false,
    );
    assert.equal(sendCount, 1);
  } finally {
    db.close();
    secondConnection.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a renewed in-flight claim cannot be taken over", () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    const claimTime = Date.now() - ANNOUNCEMENT_LEASE_MS + 1;

    assert.equal(db.claimAnnouncement(night.id, "owner", claimTime), true);
    assert.equal(db.renewAnnouncementClaim(night.id, "owner", Date.now()), true);
    assert.equal(
      db.claimAnnouncement(night.id, "contender", Date.now() + ANNOUNCEMENT_LEASE_MS / 2),
      false,
    );
  } finally {
    db.close();
  }
});

test("an abandoned announcement claim can be retried after its lease expires", () => {
  const db = createDatabase(":memory:");
  try {
    const night = createNight(db);
    const claimTime = 100_000;

    assert.equal(db.claimAnnouncement(night.id, "abandoned", claimTime), true);
    assert.equal(
      db.claimAnnouncement(night.id, "retry", claimTime + ANNOUNCEMENT_LEASE_MS + 1),
      true,
    );
    assert.equal(db.isAnnouncementInProgress(db.getNight(night.id), claimTime + ANNOUNCEMENT_LEASE_MS + 1), true);
  } finally {
    db.close();
  }
});
