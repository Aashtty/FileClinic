import { cloudApi } from "../../../server/vercel/api.mjs";

export const runtime = "nodejs";
export const maxDuration = 300;

type Context = { params: Promise<{ clinic?: string[] }> };

async function route(request: Request, context: Context) {
  return cloudApi(request, (await context.params).clinic);
}

export { route as GET, route as POST, route as DELETE };
