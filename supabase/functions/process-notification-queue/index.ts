import { supabase } from "../_shared/supabase.ts";
import { processPush } from "../_shared/notify.ts";

Deno.serve(async (req) => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || req.headers.get("Authorization") !== "Bearer " + key) {
    const credential = req.headers.get("x-atcora-worker");
    if (!credential || !(await supabase.rpc("verify_push_worker", { credential })).data) {
      return new Response("Unauthorized", { status: 401 });
    }
  }
  try {
    return Response.json(await processPush());
  } catch (error) {
    console.error("[process-notification-queue]", (error as Error).message);
    return Response.json({ error: "Unable to process push queue" }, { status: 500 });
  }
});
