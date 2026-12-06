# local tarball acceptance

22 passed, 0 failed; 114780 ms total.

| Step | Type | Temp | Time | Exit | Result |
|---|---|---|---:|---:|---|
| install | setup | — | 3754 ms | — | PASS |
| clone and prepare pinned p-memoize | setup | — | 96366 ms | — | PASS |
| version | cli | cold | 100 ms | 0 | PASS |
| doctor --mcp --json | cli | warm | 999 ms | 0 | PASS |
| init --mcp --client codex | cli | warm | 1197 ms | 0 | PASS |
| init --ci | cli | warm | 975 ms | 0 | PASS |
| preflight | cli | warm | 817 ms | 0 | PASS |
| guard empty lock | cli | warm | 106 ms | 0 | PASS |
| save_fix | mcp | cold | 805 ms | — | PASS |
| search_fixes | mcp | warm | 25 ms | — | PASS |
| prepare_repair | mcp | warm | 459 ms | — | PASS |
| verify_repair | mcp | warm | 309 ms | — | PASS |
| guard broken | cli | warm | 1191 ms | 1 | PASS |
| guard fixed | cli | warm | 1415 ms | 0 | PASS |
| check_protected_changes | mcp | warm | 13 ms | — | PASS |
| rollback_repair | mcp | warm | 5 ms | — | PASS |
| retire_fix | mcp | warm | 5 ms | — | PASS |
| discover stale-cache | cli | warm | 2298 ms | 1 | PASS |
| graph --json | cli | warm | 1001 ms | 0 | PASS |
| propagate --enable | cli | warm | 765 ms | 0 | PASS |
| propagate --json | cli | warm | 1426 ms | 0 | PASS |
| library stats | cli | warm | 240 ms | 0 | PASS |
