-- Archiving a reference dataset (reversible): it is hidden from the Screen Designer's picker for new
-- bindings and takes no new entries, but screens that already use it keep showing its entries.
-- A dataset that no screen version uses can be deleted for good (see DataService.deleteDataset).

ALTER TABLE design.reference_datasets ADD COLUMN archived_at timestamptz;
ALTER TABLE design.reference_datasets ADD COLUMN archived_by uuid REFERENCES iam.users(id);
