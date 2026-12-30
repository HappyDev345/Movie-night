const { ANNOUNCEMENT_LEASE_MS } = require("./db");

async function publishAnnouncement(db, nightId, claimToken, publish, now = Date.now()) {
  if (!db.claimAnnouncement(nightId, claimToken, now)) {
    return false;
  }

  let completed = false;
  let claimLost = false;
  const heartbeat = setInterval(() => {
    try {
      if (!db.renewAnnouncementClaim(nightId, claimToken)) {
        claimLost = true;
        clearInterval(heartbeat);
      }
    } catch (error) {
      console.error(`Could not renew announcement claim for movie night #${nightId}:`, error);
    }
  }, Math.floor(ANNOUNCEMENT_LEASE_MS / 3));
  heartbeat.unref();

  try {
    await publish();
    if (claimLost) {
      throw new Error("The announcement claim expired while sending; another administrator may be handling it.");
    }
    completed = db.completeAnnouncement(nightId, claimToken);
    if (!completed) {
      throw new Error("The result was sent, but the bot could not save its announcement status.");
    }
    return true;
  } finally {
    clearInterval(heartbeat);
    if (!completed) {
      db.releaseAnnouncementClaim(nightId, claimToken);
    }
  }
}

module.exports = { publishAnnouncement };
