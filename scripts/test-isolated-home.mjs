// Loaded via `node --import` for the test suite. Points HOME and XDG_CONFIG_HOME at a throwaway directory so tests
// (and the CLI/MCP child processes they spawn) never read the developer's real ~/.config/immunenet/auth.json.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.IMMUNENET_TEST_HOME) {
  const home = mkdtempSync(join(tmpdir(), "immunenet-test-home-"));
  process.env.IMMUNENET_TEST_HOME = home;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  delete process.env.IMMUNENET_AUTH_FILE;
}
