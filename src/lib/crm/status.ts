import { settings, neverTrack } from "./store/settings";
import { usageToday } from "./store/usage";
import { withCrmRead } from "./store/transaction";
import { currentTestDrive } from "./test-drive";
import { syncHealth, syncHealthInput, syncStepLines } from "./sync-health";
export async function crmStatus() {
  const [config, excluded, usage, testDrive, sync] = await Promise.all([
    settings(),
    neverTrack(),
    usageToday(),
    currentTestDrive(),
    withCrmRead(async (c, u) => ({
      state:
        (await c.query("SELECT * FROM crm_sync_state WHERE user_id=$1", [u]))
          .rows[0] ?? null,
      queue: (
        await c.query(
          "SELECT status,count(*)::int AS count FROM crm_sync_work WHERE user_id=$1 GROUP BY status",
          [u],
        )
      ).rows,
      // Texts aren't synced (D26); older text conversations aren't a sync count.
      channels: (
        await c.query(
          "SELECT channel,count(*)::int AS count FROM crm_conversations WHERE user_id=$1 AND channel<>'text' GROUP BY channel",
          [u],
        )
      ).rows,
    })),
  ]);
  // What each sync step last did, and the note Today shows, in plain words.
  const input = syncHealthInput(config, sync.state);
  return {
    config,
    excluded,
    usage,
    testDrive,
    sync: {
      ...sync,
      health: syncHealth(input),
      steps: syncStepLines(input),
    },
  };
}
