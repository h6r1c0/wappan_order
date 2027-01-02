-- ISOLATED CANDIDATE ONLY. Not a production migration or deployment.
PRAGMA foreign_keys = ON;
CREATE TABLE portal_round (
  round_id TEXT PRIMARY KEY, catalog_id TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL CHECK(version>0),
  sync TEXT NOT NULL CHECK(sync IN ('ready','unknown')),
  catalog TEXT NOT NULL CHECK(json_valid(catalog) AND length(CAST(catalog AS BLOB))<1500000)
);
CREATE TABLE portal_category (
  round_id TEXT NOT NULL REFERENCES portal_round(round_id), category TEXT NOT NULL,
  closes_at INTEGER NOT NULL, closed INTEGER NOT NULL CHECK(closed IN (0,1)),
  sent INTEGER NOT NULL CHECK(sent IN (0,1)), seal_id TEXT,
  PRIMARY KEY(round_id,category),
  CHECK(seal_id IS NULL OR closed=1)
);
CREATE TABLE portal_identity (
  subject TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  generation INTEGER NOT NULL CHECK(generation>0),
  invite_hash TEXT, expires INTEGER NOT NULL, device_hash TEXT,
  CHECK(invite_hash IS NULL OR length(invite_hash)=64),
  CHECK(device_hash IS NULL OR length(device_hash)=64)
);
CREATE TABLE portal_order (
  order_id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES portal_round(round_id),
  subject TEXT NOT NULL REFERENCES portal_identity(subject),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  current_receipt TEXT CHECK(current_receipt IS NULL OR (json_valid(current_receipt) AND length(CAST(current_receipt AS BLOB))<1500000)),
  UNIQUE(round_id,subject), CHECK((revision=0)=(current_receipt IS NULL))
);
CREATE INDEX portal_order_round ON portal_order(round_id);
CREATE TABLE portal_request (
  request_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES portal_order(order_id),
  revision INTEGER NOT NULL CHECK(revision>0),
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
  receipt TEXT NOT NULL CHECK(json_valid(receipt) AND length(CAST(receipt AS BLOB))<1500000),
  UNIQUE(order_id,revision)
);
-- The conditional INSERT is the only normal writer; the receipt and head
-- update are one SQLite statement/transaction. No read-then-unconditional-write.
CREATE TRIGGER portal_request_apply AFTER INSERT ON portal_request
BEGIN
  UPDATE portal_order SET revision=NEW.revision,current_receipt=NEW.receipt
    WHERE order_id=NEW.order_id AND revision=NEW.revision-1;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'stale order') END;
END;
CREATE TRIGGER portal_request_no_update BEFORE UPDATE ON portal_request
BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TRIGGER portal_request_no_delete BEFORE DELETE ON portal_request
BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TRIGGER portal_category_seal AFTER UPDATE OF seal_id ON portal_category
WHEN OLD.seal_id IS NULL AND NEW.seal_id IS NOT NULL
BEGIN
  UPDATE portal_round SET version=version+1 WHERE round_id=NEW.round_id;
END;
