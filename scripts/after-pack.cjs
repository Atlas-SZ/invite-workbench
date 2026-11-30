const { execFileSync } = require("node:child_process");
const path = require("node:path");

// Local builds have no Developer ID. macOS still needs a valid signature for
// the bundle to launch, so fall back to an ad-hoc signature.
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  try {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
    console.log(`[after-pack] ad-hoc signed ${appPath}`);
  } catch (error) {
    console.warn(`[after-pack] ad-hoc signing skipped: ${error.message}`);
  }
};
