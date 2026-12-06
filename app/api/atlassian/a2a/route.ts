import { handleA2A } from "@/lib/atlassian/handler";
import { liveHandlerDeps } from "@/lib/atlassian/live";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// a streamed task stays open until it ends; Jira gives a stream 900 s and UltraPals stops a task at 14 minutes
export const maxDuration = 900;
/**
 * Jira's remote-agent endpoint (A2A 1.0 over JSON-RPC 2.0): SendMessage, SendStreamingMessage, GetTask, CancelTask, SubscribeToTask.
 * Every request carries a Forge Invocation Token, verified before anything else happens. docs/ATLASSIAN.md.
 */
export async function POST(req: Request): Promise<Response> {
  return handleA2A(req, liveHandlerDeps());
}
