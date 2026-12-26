# TheGame schema archive

`manifest.json` is the registry of the current schema version for each persisted entity type. All listed types currently use V1.

`archive/v1/` contains the immutable source snapshots for the V1 entity, enum, and type-alias contracts. Current implementation types remain in `../types/`; the archive records the contract for that version and is not imported by runtime code.

The entity `version` field is record data and is not a schema version. Do not add a schema-version marker to each stored entity. When a schema changes, add a new version snapshot and update only the affected entity type in the manifest after the Creator approves the version change and migration scope. Do not edit an existing archive snapshot after it is published.

