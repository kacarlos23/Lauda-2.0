"use strict";

const fs = require("node:fs");
const path = require("node:path");

const mobileDir = path.resolve(__dirname, "..");

const TAR_PKG_CANDIDATES = [
  path.join(mobileDir, "node_modules", "tar", "package.json"),
  path.join(mobileDir, "node_modules", "expo", "node_modules", "@expo", "cli", "node_modules", "tar", "package.json"),
  path.join(mobileDir, "node_modules", "@expo", "cli", "node_modules", "tar", "package.json"),
];

const NPM_JS_CANDIDATES = [
  path.join(mobileDir, "node_modules", "expo", "node_modules", "@expo", "cli", "build", "src", "utils", "npm.js"),
  path.join(mobileDir, "node_modules", "@expo", "cli", "build", "src", "utils", "npm.js"),
];

const MARKER = "/* lauda-tar-v8-compat */";

const LEGACY_BLOCK = [
  "    const transformStream = new (_stream()).PassThrough();",
  "    transformStream.on('data', (chunk)=>{",
  "        hash.update(chunk);",
  "    });",
  "    await pipeline(stream, transformStream, (0, _tar().extract)({",
  "        cwd,",
  "        filter,",
  "        onentry: (0, _createFileTransform.createEntryResolver)(name),",
  "        strip: strip ?? 1",
  "    }, fileList));",
].join("\n");

const PATCHED_BLOCK = [
  "    /* lauda-tar-v8-compat */",
  "    async function* hashStream(source) {",
  "        for await (const chunk of source) {",
  "            hash.update(chunk);",
  "            yield chunk;",
  "        }",
  "    }",
  "    await (0, _tar().extract)({",
  "        input: hashStream(stream),",
  "        cwd,",
  "        filter,",
  "        onentry: (0, _createFileTransform.createEntryResolver)(name),",
  "        strip: strip ?? 1",
  "    }, fileList);",
].join("\n");

/**
 * Resolve the installed tar package version from known node_modules paths.
 */
function readInstalledTarVersion() {
  for (const candidate of TAR_PKG_CANDIDATES) {
    if (!fs.existsSync(candidate)) continue;
    const pkg = JSON.parse(fs.readFileSync(candidate, "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  return null;
}

function main() {
  const tarVersion = readInstalledTarVersion();
  const major = tarVersion ? Number.parseInt(tarVersion.split(".")[0], 10) : 0;
  if (!tarVersion || !Number.isFinite(major) || major < 8) {
    console.log("[patch-expo-cli-tar] Skipping (tar < 8 or not installed)");
    return;
  }

  for (const candidate of NPM_JS_CANDIDATES) {
    if (!fs.existsSync(candidate)) continue;
    const relPath = path.relative(mobileDir, candidate).replace(/\\/g, "/");
    const raw = fs.readFileSync(candidate, "utf8");
    const usesCrlf = raw.includes("\r\n");
    const normalized = usesCrlf ? raw.replace(/\r\n/g, "\n") : raw;

    if (normalized.includes(MARKER)) {
      console.log(`[patch-expo-cli-tar] Already patched ${relPath}`);
      continue;
    }

    if (!normalized.includes("_tar().extract")) {
      console.log(`[patch-expo-cli-tar] Skipping ${relPath} (no _tar().extract call found)`);
      continue;
    }

    if (!normalized.includes(LEGACY_BLOCK)) {
      throw new Error(
        `[patch-expo-cli-tar] Expected extractNpmTarballAsync snippet not found in ${relPath} for tar@${tarVersion}`
      );
    }

    const updatedNormalized = normalized.replace(LEGACY_BLOCK, PATCHED_BLOCK);
    const updated = usesCrlf ? updatedNormalized.replace(/\n/g, "\r\n") : updatedNormalized;
    fs.writeFileSync(candidate, updated, "utf8");
    console.log(`[patch-expo-cli-tar] Patched ${relPath} for tar@${tarVersion}`);
  }
}

main();
