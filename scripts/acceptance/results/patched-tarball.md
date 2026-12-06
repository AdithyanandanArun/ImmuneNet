# local tarball acceptance

22 passed, 0 failed; 120100 ms total.

| Step | Type | Temp | Time | Exit | Result |
|---|---|---|---:|---:|---|
| install | setup | — | 18814 ms | — | PASS |
| clone and prepare pinned p-memoize | setup | — | 87955 ms | — | PASS |
| version | cli | cold | 100 ms | 0 | PASS |
| doctor --mcp --json | cli | warm | 889 ms | 0 | PASS |
| init --mcp --client codex | cli | warm | 836 ms | 0 | PASS |
| init --ci | cli | warm | 1025 ms | 0 | PASS |
| preflight | cli | warm | 900 ms | 0 | PASS |
| guard empty lock | cli | warm | 61 ms | 0 | PASS |
| save_fix | mcp | cold | 45 ms | — | PASS |
| search_fixes | mcp | warm | 38 ms | — | PASS |
| prepare_repair | mcp | warm | 556 ms | — | PASS |
| verify_repair | mcp | warm | 424 ms | — | PASS |
| guard broken | cli | warm | 1239 ms | 1 | PASS |
| guard fixed | cli | warm | 1051 ms | 0 | PASS |
| check_protected_changes | mcp | warm | 12 ms | — | PASS |
| rollback_repair | mcp | warm | 3 ms | — | PASS |
| retire_fix | mcp | warm | 4 ms | — | PASS |
| discover stale-cache | cli | warm | 1919 ms | 1 | PASS |
| graph --json | cli | warm | 749 ms | 0 | PASS |
| propagate --enable | cli | warm | 1127 ms | 0 | PASS |
| propagate --json | cli | warm | 876 ms | 0 | PASS |
| library stats | cli | warm | 570 ms | 0 | PASS |
