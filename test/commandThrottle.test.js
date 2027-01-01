import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMMAND_MAX_INTERVAL_MS,
  COMMAND_MIN_INTERVAL_MS,
  createAdaptiveCommandIntervals,
  createCommandThrottle,
} from "../src/utils/commandThrottle.js";

function makeClock(start = 1_000_000) {
  let now = start;
  const sleeps = [];
  return {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
  };
}

test("shared command throttle spaces sends and honors a global penalty", async () => {
  const clock = makeClock();
  const throttle = createCommandThrottle({
    minIntervalMs: 500,
    now: clock.now,
  });
  await throttle.wait(clock.sleep);
  await throttle.wait(clock.sleep);
  assert.deepEqual(clock.sleeps, [500]);

  clock.sleeps.length = 0;
  throttle.penalize(1500);
  await throttle.wait(clock.sleep);
  assert.deepEqual(clock.sleeps, [1500]);

  clock.sleeps.length = 0;
  await throttle.wait(clock.sleep);
  assert.deepEqual(clock.sleeps, [500]);
});

test("shared command throttle serializes concurrent waits", async () => {
  const clock = makeClock();
  const throttle = createCommandThrottle({
    minIntervalMs: 500,
    now: clock.now,
  });
  await Promise.all([
    throttle.wait(clock.sleep),
    throttle.wait(clock.sleep),
    throttle.wait(clock.sleep),
  ]);
  assert.equal(clock.sleeps.length, 2);
  assert.ok(clock.sleeps.every((ms) => ms === 500));
});

test("account intervals slow down on rate limits and recover after consecutive successes", async () => {
  const clock = makeClock();
  const intervals = createAdaptiveCommandIntervals({ now: clock.now });
  assert.equal(intervals.getInterval("a"), COMMAND_MIN_INTERVAL_MS);
  await intervals.wait("a", clock.sleep);
  assert.deepEqual(clock.sleeps, []);

  assert.equal(intervals.onRateLimit("a"), 1000);
  clock.sleeps.length = 0;
  await intervals.wait("a", clock.sleep);
  assert.deepEqual(clock.sleeps, [1000]);
  assert.equal(intervals.getInterval("b"), COMMAND_MIN_INTERVAL_MS);

  assert.equal(intervals.onRateLimit("a"), 1500);
  assert.equal(intervals.getInterval("a"), 1500);
  assert.equal(intervals.onSuccess("a"), 1500);
  assert.equal(intervals.onSuccess("a"), 1500);
  assert.equal(intervals.onSuccess("a"), 1300);
  assert.equal(intervals.onSuccess("a"), 1100);
  assert.equal(intervals.onSuccess("a"), 900);
  assert.equal(intervals.onSuccess("a"), 700);
  assert.equal(intervals.onSuccess("a"), 500);
  assert.equal(intervals.onSuccess("a"), 500);
});

test("account intervals cap at five seconds and reset cleanly", () => {
  const intervals = createAdaptiveCommandIntervals();
  for (let i = 0; i < 20; i++) intervals.onRateLimit("a");
  assert.equal(intervals.getInterval("a"), COMMAND_MAX_INTERVAL_MS);
  assert.equal(intervals.getInterval("b"), COMMAND_MIN_INTERVAL_MS);
  intervals.reset("a");
  assert.equal(intervals.getInterval("a"), COMMAND_MIN_INTERVAL_MS);
});
