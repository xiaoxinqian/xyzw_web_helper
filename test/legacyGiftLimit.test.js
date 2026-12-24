import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GIFT_MAX_ONCE,
  GIFT_UNLIMITED,
  legacyGiftClaimedTasks,
  legacyGiftDailyLimit,
  legacyGiftSendCount,
  legacyGiftUsed,
  legacyPrivilegeCollectTimeAdd,
  legacyPrivilegeTier,
  PRIVILEGE_SEASON_WINDOW,
} from "../src/utils/batch/legacyGiftLimit.js";

test("daily gift limit follows VIP tier and task bonuses", () => {
  assert.equal(legacyGiftDailyLimit(4), 0);
  assert.equal(legacyGiftDailyLimit(5), 500);
  assert.equal(legacyGiftDailyLimit(10), 1000);
  assert.equal(legacyGiftDailyLimit(99), 1000);
  // VIP 5 + task 1 (index 5 = 500) + task 2 (index 5 = 1000)
  assert.equal(legacyGiftDailyLimit(5, [1, 2]), 2000);
  // unknown task ids are ignored
  assert.equal(legacyGiftDailyLimit(5, [99]), 500);
});

test("claimed gift task ids accept arrays and keyed objects", () => {
  assert.deepEqual(
    legacyGiftClaimedTasks({ giftTaskClaim: [1, "2", "x"] }),
    [1, 2],
  );
  assert.deepEqual(
    legacyGiftClaimedTasks({ giftTaskClaim: { 1: 1, 3: 1 } }),
    [1, 3],
  );
  assert.deepEqual(legacyGiftClaimedTasks(null), []);
  assert.deepEqual(legacyGiftClaimedTasks({}), []);
});

test("daily used count prefers sendItemCnt and falls back to sendGiftCnt", () => {
  assert.equal(legacyGiftUsed({ sendItemCnt: 12, sendGiftCnt: 3 }), 12);
  assert.equal(legacyGiftUsed({ sendGiftCnt: 3 }), 3);
  assert.equal(legacyGiftUsed({ sendItemCnt: 0, sendGiftCnt: 4 }), 4);
  assert.equal(legacyGiftUsed(null), 0);
});

test("active seasonal privilege removes the daily gift limit", () => {
  const now = Math.floor(Date.now() / 1000);
  const role = {
    statistics: { "legacy:charge": 3000 },
    statisticsTime: { "legacy:charge": now - 60 },
  };
  assert.equal(legacyPrivilegeTier(role, now).id, 2);
  assert.equal(legacyGiftDailyLimit(5, [], role), GIFT_UNLIMITED);
  assert.equal(legacyPrivilegeCollectTimeAdd(role), 43200);

  const expired = {
    statistics: { "legacy:charge": 3000 },
    statisticsTime: { "legacy:charge": now - PRIVILEGE_SEASON_WINDOW - 1 },
  };
  assert.equal(legacyPrivilegeTier(expired, now).id, 1);
  assert.equal(legacyGiftDailyLimit(5, [], expired), 500);
});

test("legacyGiftSendCount clamps to remaining daily limit and holding", async () => {
  const calls = [];
  const tokenStore = {
    async sendMessageWithPromise(tokenId, cmd, payload, timeout) {
      calls.push([tokenId, cmd, payload, timeout]);
      return { roleLegacy: { sendItemCnt: 450 } };
    },
  };
  const sent = await legacyGiftSendCount(
    tokenStore,
    "token-1",
    { vip: 5 },
    1000,
  );
  assert.equal(sent, 50);
  assert.deepEqual(calls, [["token-1", "legacy_getinfo", {}, 5000]]);

  const holdingLimited = await legacyGiftSendCount(
    tokenStore,
    "token-1",
    { vip: 10 },
    20,
  );
  assert.equal(holdingLimited, 20);

  const exhaustedStore = {
    async sendMessageWithPromise() {
      return { roleLegacy: { sendItemCnt: 1000 } };
    },
  };
  assert.equal(
    await legacyGiftSendCount(exhaustedStore, "token-1", { vip: 10 }, 500),
    0,
  );
});

test("legacyGiftSendCount defaults to the single-send cap", async () => {
  const now = Math.floor(Date.now() / 1000);
  const tokenStore = {
    async sendMessageWithPromise() {
      return { roleLegacy: {} };
    },
  };
  const role = {
    vip: 10,
    statistics: { "legacy:charge": 3000 },
    statisticsTime: { "legacy:charge": now },
  };
  const sent = await legacyGiftSendCount(tokenStore, "token-1", role);
  assert.equal(sent, GIFT_MAX_ONCE);
});
