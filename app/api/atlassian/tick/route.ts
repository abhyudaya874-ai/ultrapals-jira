import { handleTick } from "@/lib/atlassian/handler";
import { liveHandlerDeps, liveTick, tickRunning } from "@/lib/atlassian/live";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * Forge's five-minute scheduled trigger, once per Jira site, with the app's own token. Answers at once (Forge waits 5 seconds) and then
 * checks that site's due standing orders in the background.
 */
export async function POST(req: Request): Promise<Response> {
  return handleTick(req, liveHandlerDeps(), liveTick, tickRunning());
}
