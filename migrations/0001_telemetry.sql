-- One mutable state per participating device. Hold no request headers or raw client keys.
CREATE TABLE devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    digest TEXT NOT NULL UNIQUE,
    first_day TEXT NOT NULL,
    last_day TEXT NOT NULL,
    country TEXT NOT NULL,
    version TEXT NOT NULL,
    platform TEXT NOT NULL,
    history TEXT NOT NULL CHECK (json_valid(history)),
    CHECK (first_day <= last_day)
);

-- Only disclosure-controlled documents may enter this table. Never persist a private range report here.
CREATE TABLE reports (
    period TEXT PRIMARY KEY,
    document TEXT NOT NULL CHECK (json_valid(document))
);

-- The cursor limits cleanup work even after an idle period or a large deployment.
CREATE TABLE maintenance (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
