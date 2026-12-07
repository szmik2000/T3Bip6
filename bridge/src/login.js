// One-time (every ~30 days) sign-in to the local T3 Code server.
//   npm run login                 -> full-access ceiling (can message any thread)
//   npm run login -- approval-required
import { login } from "./t3.js";
import { config } from "./config.js";

const access = process.argv[2] || "full-access";
try {
  const saved = await login({ access });
  console.log(`Signed in to T3 Code (access: ${saved.access}, scopes: ${saved.scope}).`);
  console.log(`Token valid until ${saved.expiresAt}.`);
  console.log(`\nWatch API key (paste into the Zepp app settings for T3Bip6):\n  ${config.apiKey}`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
