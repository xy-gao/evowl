import { createHash } from "node:crypto";
import { build } from "esbuild";
import { writeFileSync, readFileSync, readdirSync } from "node:fs";
const built = await build({
  entryPoints: ["src/agent-runtime.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome120",
  outfile: "extension/vendor/agent-sdk.js",
  minify: true,
  metafile: true,
  legalComments: "eof",
  define: { "process.env.NODE_ENV": '"production"' },
});
const pkgs = [
  ...new Set(
    Object.keys(built.metafile.inputs)
      .map((file) => file.match(/(?:^|\/)node_modules\/(\@[^/]+\/[^/]+|[^/]+)/)?.[1])
      .filter(Boolean),
  ),
].sort();
if (!pkgs.length) throw new Error("No dependency notices found for the agent bundle.");
writeFileSync(
  "extension/vendor/NOTICE.txt",
  pkgs
    .map((p) => {
      const j = JSON.parse(readFileSync("node_modules/" + p + "/package.json"));
      const root = "node_modules/" + p;
      const license = readdirSync(root)
        .filter((f) => /^licen[sc]e(?:[.-].*)?$/i.test(f))
        .map((f) => readFileSync(root + "/" + f, "utf8"))
        .join("\n");
      return p + " " + j.version + " — " + j.license + "\n" + license;
    })
    .join("\n\n"),
);
console.log("Bundled the browser agent runtime locally.");

const digest = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
writeFileSync(
  "extension/vendor/runtime-meta.json",
  JSON.stringify(
    {
      engine: JSON.parse(readFileSync("node_modules/ai/package.json")).version,
      sources: Object.fromEntries(
        ["src/agent-runtime.js", "src/agent-contracts.js", "src/model-transport.js"].map((f) => [
          f,
          digest(f),
        ]),
      ),
      bundle: digest("extension/vendor/agent-sdk.js"),
    },
    null,
    2,
  ) + "\n",
);
