# local tarball acceptance

22 passed, 0 failed; 99277 ms total.

| Step | Type | Temp | Time | Exit | Result |
|---|---|---|---:|---:|---|
| install | setup | — | 4573 ms | — | PASS |
| clone and prepare pinned p-memoize | setup | — | 79427 ms | — | PASS |
| version | cli | cold | 70 ms | 0 | PASS |
| doctor --mcp --json | cli | warm | 938 ms | 0 | PASS |
| init --mcp --client codex | cli | warm | 1279 ms | 0 | PASS |
| init --ci | cli | warm | 1153 ms | 0 | PASS |
| preflight | cli | warm | 798 ms | 0 | PASS |
| guard empty lock | cli | warm | 69 ms | 0 | PASS |
| save_fix | mcp | cold | 186 ms | — | PASS |
| search_fixes | mcp | warm | 23 ms | — | PASS |
| prepare_repair | mcp | warm | 1125 ms | — | PASS |
| verify_repair | mcp | warm | 425 ms | — | PASS |
| guard broken | cli | warm | 1085 ms | 1 | PASS |
| guard fixed | cli | warm | 1616 ms | 0 | PASS |
| check_protected_changes | mcp | warm | 22 ms | — | PASS |
| rollback_repair | mcp | warm | 5 ms | — | PASS |
| retire_fix | mcp | warm | 5 ms | — | PASS |
| discover stale-cache | cli | warm | 2313 ms | 1 | PASS |
| graph --json | cli | warm | 1136 ms | 0 | PASS |
| propagate --enable | cli | warm | 844 ms | 0 | PASS |
| propagate --json | cli | warm | 1644 ms | 0 | PASS |
| library stats | cli | warm | 218 ms | 0 | PASS |
