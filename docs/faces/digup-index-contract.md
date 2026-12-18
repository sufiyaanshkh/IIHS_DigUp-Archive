# DigUp index read-only contract

Source: `backend/engine/DigUp/Sources/DigUpKit/IndexStore.swift`.

The face scanner may inspect `index.sqlite` only through a SQLite read-only URI
and only when `PRAGMA user_version` is exactly `5`. Any other schema version,
or an unavailable or unreadable index, must stop the scan and preserve existing
face and DigUp records.

The schema 5 `files` table columns are:

| Column | SQLite type | Meaning |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY | DigUp file record identifier |
| `path` | TEXT NOT NULL UNIQUE | Indexed file path |
| `kind` | TEXT NOT NULL | DigUp media kind |
| `size` | INTEGER NOT NULL | File size |
| `mtime` | REAL NOT NULL | File modification time |
| `inode` | INTEGER NOT NULL | File inode |
| `device` | INTEGER NOT NULL | Device identifier |
| `state` | TEXT NOT NULL | `pending`, `done`, `partial`, `skipped`, or `failed` |
| `detail` | TEXT | Failure/skip reason or processing progress |
| `info` | TEXT | JSON metadata, including media attributes |
| `indexed_at` | REAL | Index completion timestamp |

Schema evidence: `IndexStore.create()` defines these columns; the migrations
advance `PRAGMA user_version` through version 5. The face feature must not write
to this database or depend on columns not listed above.
