-- Virus scan result of each file (clean: scanned and clean; unscanned: scanning off, or the scanner was
-- down and the operator chose VIRUS_SCAN_ON_ERROR=allow). Infected files are rejected before storage, so
-- they never get a row; the rejection is in audit.log as file.scan_blocked.
ALTER TABLE files.objects
  ADD COLUMN scan_status text NOT NULL DEFAULT 'unscanned' CHECK (scan_status IN ('clean', 'unscanned')),
  ADD COLUMN scanned_at  timestamptz;
