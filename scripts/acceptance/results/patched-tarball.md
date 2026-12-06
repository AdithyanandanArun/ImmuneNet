# local tarball acceptance

22 passed, 0 failed; 116749 ms total.

| Step | Type | Temp | Time | Exit | Result |
|---|---|---|---:|---:|---|
| install | setup | — | 4760 ms | — | PASS |
| clone and prepare pinned p-memoize | setup | — | 98967 ms | — | PASS |
| version | cli | cold | 66 ms | 0 | PASS |
| doctor --mcp --json | cli | warm | 872 ms | 0 | PASS |
| init --mcp --client codex | cli | warm | 886 ms | 0 | PASS |
| init --ci | cli | warm | 866 ms | 0 | PASS |
| preflight | cli | warm | 804 ms | 0 | PASS |
| guard empty lock | cli | warm | 75 ms | 0 | PASS |
| save_fix | mcp | cold | 634 ms | — | PASS |
| search_fixes | mcp | warm | 21 ms | — | PASS |
| prepare_repair | mcp | warm | 439 ms | — | PASS |
| verify_repair | mcp | warm | 326 ms | — | PASS |
| guard broken | cli | warm | 1238 ms | 1 | PASS |
| guard fixed | cli | warm | 1183 ms | 0 | PASS |
| check_protected_changes | mcp | warm | 15 ms | — | PASS |
| rollback_repair | mcp | warm | 4 ms | — | PASS |
| retire_fix | mcp | warm | 4 ms | — | PASS |
| discover stale-cache | cli | warm | 1871 ms | 1 | PASS |
| graph --json | cli | warm | 1062 ms | 0 | PASS |
| propagate --enable | cli | warm | 828 ms | 0 | PASS |
| propagate --json | cli | warm | 1215 ms | 0 | PASS |
| library stats | cli | warm | 268 ms | 0 | PASS |
