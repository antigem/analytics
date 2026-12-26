-- Operator only. No identifiers or original prefix values are persisted.
CREATE TABLE sketches (
    day TEXT PRIMARY KEY,
    registers TEXT NOT NULL CHECK(json_array_length(registers) = 4096)
);
