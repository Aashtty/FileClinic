import { createClient } from "redis";

const READY = "fileclinic:ready:v1";
const INFLIGHT = "fileclinic:inflight:v1";

export async function createQueue() {
  const url = process.env.REDIS_URL;
  if (!url) {
    if (process.env.CLINIC_RUNNER !== "local") throw new Error("Set REDIS_URL to start the Docker-backed coordinator.");
    const queue = [];
    return {
      push: async task => { queue.push(task); },
      take: async () => queue.shift(),
      done: async () => {},
      close: async () => {},
    };
  }
  const redis = createClient({ url });
  redis.on("error", () => console.warn("Redis queue temporarily unavailable."));
  await redis.connect();
  while (await redis.rPopLPush(INFLIGHT, READY)) {
    // Resume any work left by a stopped coordinator.
  }
  return {
    push: task => redis.lPush(READY, JSON.stringify(task)),
    take: async () => {
      const raw = await redis.rPopLPush(READY, INFLIGHT);
      return raw ? JSON.parse(raw) : undefined;
    },
    done: task => redis.lRem(INFLIGHT, 1, JSON.stringify(task)),
    close: () => redis.close(),
  };
}
