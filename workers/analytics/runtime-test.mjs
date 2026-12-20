// Run the real snapshot code on workerd, with outbound requests routed only to a fixture.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";

const date = readFileSync("wrangler.toml", "utf8").match(/compatibility_date = "([\d-]+)"/)[1];
const dir = mkdtempSync(join(tmpdir(), "atcora-runtime-"));
try {
  buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      import { Reports } from "./index.mjs";
      export default { async test() {
        const storage = new Map();
        storage.put = storage.set;
        const cache = new Reports({storage}, {
          POSTHOG_PROJECT_ID:"1", POSTHOG_API_KEY:"test", SENTRY_ORG:"example",
          SENTRY_PROJECT_ID:"2", SENTRY_TOKEN:"test"
        });
        const report = await (await cache.fetch()).json();
        if (report.posthog?.data.rows.length !== 0 || report.sentry?.data.length !== 0)
          throw Error("Empty provider results should be successful: " + JSON.stringify(report));
      }};
    ` },
    bundle: true, format: "esm", outfile: join(dir, "test.js"),
  });
  writeFileSync(join(dir, "fixture.js"), `
    export default {fetch(request) {
      const host = new URL(request.url).hostname;
      if (host === "us.posthog.com" && request.method === "POST") return Response.json({ results: [] });
      if (host === "sentry.io" && request.method === "GET") return Response.json([]);
      throw Error("Unexpected upstream request");
    }};
  `);
  writeFileSync(join(dir, "test.capnp"), `
    using Workerd = import "/workerd/workerd.capnp";
    const config :Workerd.Config = (services=[
      (name="main",worker=(compatibilityDate="${date}",modules=[(name="test.js",esModule=embed "test.js")],globalOutbound="mock")),
      (name="mock",worker=(compatibilityDate="${date}",modules=[(name="fixture.js",esModule=embed "fixture.js")]))
    ]);
  `);
  execFileSync("node_modules/.bin/workerd", ["test", join(dir, "test.capnp")], { stdio: "inherit" });
} finally {
  for (const file of readdirSync(dir)) unlinkSync(join(dir, file));
  rmdirSync(dir);
}
