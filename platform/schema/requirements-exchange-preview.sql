-- REQ-SPEC-003: single-tree exchange preview.
CREATE TABLE requirement_tree (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,
    source_node_id TEXT,
    source_url TEXT,
    source_config_id TEXT,
    source_tree_name TEXT
);
CREATE TABLE requirement_node (
    req_id TEXT PRIMARY KEY NOT NULL,
    parent_req_id TEXT REFERENCES requirement_node(req_id),
    position INTEGER NOT NULL CHECK (position >= 0),
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,
    source_node_id TEXT UNIQUE
);
