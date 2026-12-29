import { pushKeys } from "../_shared/push.ts";
import { notifyUsers } from "../_shared/notify.ts";
import { supabase } from "../_shared/supabase.ts";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  const reply = (body: unknown, status = 200) => Response.json(body, { headers, status });
  // Publish only the public application server key, after checking the pair.
  if (req.method === "GET") {
    try {
      return reply({ publicKey: pushKeys().publicKey });
    } catch { /* Never expose configuration details. */ }
    return reply({ error: "Push configuration unavailable" }, 503);
  }
  const jwt = req.headers.get("authorization")?.replace(/^Bearer /i, "");
  if (!jwt) return reply({ error: "Sign in required" }, 401);
  const { data: { user } } = await supabase.auth.getUser(jwt);
  if (!user) return reply({ error: "Sign in required" }, 401);
  try {
    const input = await req.json();
    if (input.testDevice) {
      if (typeof input.testDevice !== "string") return reply({ error: "Invalid device" }, 400);
      return reply(
        await notifyUsers({
          user_ids: [user.id],
          category: "push_test",
          title: "Atcora test notification",
          body: "Push is working on this device. Tap to view delivery details.",
          url: "/settings#notifications",
          metadata: { device: input.testDevice },
        }),
      );
    }
    const { user_ids, title, body, url, category = "general", metadata } = input;
    if (
      !Array.isArray(user_ids) || !user_ids.length || user_ids.length > 500 || typeof title !== "string" ||
      !title ||
      typeof category !== "string" || category === "push_test" || (url && !/^\/(?![\/\\])/.test(url))
    ) {
      return reply({ error: "Invalid notification" }, 400);
    }
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", user.id).eq(
      "approved",
      true,
    );
    if (
      !roles?.some((r) => ["admin", "wso", "supervisor"].includes(r.role)) &&
      user_ids.some((id) => id !== user.id)
    ) {
      return reply({ error: "Not authorized to notify other users" }, 403);
    }
    return reply(await notifyUsers({ user_ids, title, body: body || "", url, category, metadata }));
  } catch (error) {
    const message = (error as Error).message;
    if (message?.startsWith("Please wait")) return reply({ error: message }, 429);
    if (message?.startsWith("Reconnect")) return reply({ error: message }, 409);
    return reply({ error: "Unable to queue notification" }, 500);
  }
});
