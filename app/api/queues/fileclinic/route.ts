import { handleCallback } from "@vercel/queue";
import { executeTask } from "../../../../server/vercel/tasks.mjs";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = handleCallback<{ session: string; id: string }>(
  (payload, metadata) => executeTask(payload, { deliveryCount: metadata.deliveryCount }),
  { visibilityTimeoutSeconds: 330 },
);
