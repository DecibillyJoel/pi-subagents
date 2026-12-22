import { spawnSync } from "node:child_process";

const packages = [
  "@earendil-works/pi-coding-agent@latest",
  "@earendil-works/pi-ai@latest",
  "@earendil-works/pi-tui@latest",
];

const result = spawnSync("npm", ["install", "--no-save", ...packages], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
