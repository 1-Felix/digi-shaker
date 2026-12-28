import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const [build, ...tauriArgs] = process.argv.slice(2);
if (!/^\d+$/.test(build ?? "")) throw new Error("Usage: bun scripts/build-release.ts <build number> [tauri build arguments]");
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error("TAURI_SIGNING_PRIVATE_KEY is not set, so the overlay could not verify this release");

const root = resolve(import.meta.dir, "..");
const cargo = Bun.TOML.parse(await Bun.file(join(root, "src-tauri/Cargo.toml")).text()) as { package: { version: string } };
const version = `${cargo.package.version.split(".").slice(0, 2).join(".")}.${build}`;

const overrides = { version, bundle: { createUpdaterArtifacts: true } };
const { exitCode } = Bun.spawnSync([process.execPath, "run", "tauri", "build", ...tauriArgs, "--config", JSON.stringify(overrides)], {
  cwd: root,
  stdio: ["inherit", "inherit", "inherit"],
});
if (exitCode !== 0) process.exit(exitCode);

const target = tauriArgs.includes("--target") ? tauriArgs[tauriArgs.indexOf("--target") + 1] : "";
const bundle = join(root, "src-tauri/target", target, "release/bundle/nsis");
const installer = readdirSync(bundle).find((name) => name.endsWith(`_${version}_x64-setup.exe`));
if (!installer) throw new Error(`No installer for ${version} in ${bundle}`);

const release = join(root, "release");
const tag = `overlay-v${version}`;
const asset = "Digi-Shaker-Overlay-Setup.exe";
mkdirSync(release, { recursive: true });
copyFileSync(join(bundle, installer), join(release, asset));
await Bun.write(join(release, "latest.json"), JSON.stringify({
  version,
  platforms: {
    "windows-x86_64": {
      url: `https://github.com/1-Felix/digi-shaker/releases/download/${tag}/${asset}`,
      signature: await Bun.file(join(bundle, `${installer}.sig`)).text(),
    },
  },
}, null, 2));
await Bun.write(join(release, "tag"), tag);
console.log(`Built ${tag}`);
