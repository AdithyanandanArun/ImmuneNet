# local tarball acceptance

22 passed, 0 failed; 104706 ms total.

| Step | Type | Temp | Time | Exit | Result |
|---|---|---|---:|---:|---|
| install | setup | — | 2209 ms | — | PASS |
| clone and prepare pinned p-memoize | setup | — | 88199 ms | — | PASS |
| version | cli | cold | 91 ms | 0 | PASS |
| doctor --mcp --json | cli | warm | 936 ms | 0 | PASS |
| init --mcp --client codex | cli | warm | 893 ms | 0 | PASS |
| init --ci | cli | warm | 1240 ms | 0 | PASS |
| preflight | cli | warm | 728 ms | 0 | PASS |
| guard empty lock | cli | warm | 63 ms | 0 | PASS |
| save_fix | mcp | cold | 195 ms | — | PASS |
| search_fixes | mcp | warm | 22 ms | — | PASS |
| prepare_repair | mcp | warm | 1163 ms | — | PASS |
| verify_repair | mcp | warm | 463 ms | — | PASS |
| guard broken | cli | warm | 1287 ms | 1 | PASS |
| guard fixed | cli | warm | 1352 ms | 0 | PASS |
| check_protected_changes | mcp | warm | 19 ms | — | PASS |
| rollback_repair | mcp | warm | 4 ms | — | PASS |
| retire_fix | mcp | warm | 5 ms | — | PASS |
| discover stale-cache | cli | warm | 1640 ms | 1 | PASS |
| graph --json | cli | warm | 1317 ms | 0 | PASS |
| propagate --enable | cli | warm | 1059 ms | 0 | PASS |
| propagate --json | cli | warm | 1154 ms | 0 | PASS |
| library stats | cli | warm | 357 ms | 0 | PASS |
