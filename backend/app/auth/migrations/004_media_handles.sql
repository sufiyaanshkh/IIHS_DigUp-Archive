CREATE TABLE media_handles (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    kind TEXT NOT NULL,
    segment_id INTEGER,
    loc REAL,
    loc_end REAL,
    code INTEGER NOT NULL DEFAULT 0 CHECK (code IN (0, 1)),
    archive INTEGER NOT NULL DEFAULT 0 CHECK (archive IN (0, 1)),
    index_generation INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);

CREATE INDEX idx_media_handles_session ON media_handles(session_id);
CREATE INDEX idx_media_handles_expires_at ON media_handles(expires_at);
