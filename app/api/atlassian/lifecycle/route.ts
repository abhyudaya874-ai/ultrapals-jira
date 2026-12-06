import { handleLifecycle } from "@/lib/atlassian/handler";
import { liveHandlerDeps } from "@/lib/atlassian/live";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Forge app installed or upgraded. Verified and acknowledged within Forge's 5 seconds; UltraPals keeps no record of installations. */
export async function POST(req: Request): Promise<Response> {
  return handleLifecycle(req, liveHandlerDeps());
}
