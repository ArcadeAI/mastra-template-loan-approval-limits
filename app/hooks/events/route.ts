/**
 * `GET /hooks/events`: the live governance stream the panel renders, SSE.
 *
 * Signed-in browsers only. The stream names people, amounts and rules, and the
 * panel and the chat both read it from this app's own origin, so the sealed
 * session cookie arrives with the request and no token has to reach the page.
 * The module itself stays unauthenticated (`scripts/control-plane.ts` serves it
 * to the test harnesses, which have no sessions); this route is the gate.
 *
 * Served by the control-plane module (`lib/control-plane/`), in-process, since
 * #4 folded `apps/hooks` into the app. Under `/hooks` by the human's decision
 * on #4. The service served it at `/events`, and `mountedFetch` hands the module
 * that path.
 */
import { serve } from "../../../lib/control-plane/instance.ts";
import { readSession } from "../../../lib/identity/session.ts";

export const dynamic = "force-dynamic";

// Every method goes to the control plane, which answers the ones it does not
// serve with the same JSON 405 it always has (#4).
export async function GET(request: Request): Promise<Response> {
  if ((await readSession(request)) === null) {
    return Response.json(
      { error: "Sign in to watch the governance stream." },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }
  const response = await serve(request);
  // Same-origin only: the module's `*` is for its standalone runner.
  response.headers.delete("access-control-allow-origin");
  return response;
}
export const POST = serve;
export const PUT = serve;
export const PATCH = serve;
export const DELETE = serve;
export const OPTIONS = serve;
