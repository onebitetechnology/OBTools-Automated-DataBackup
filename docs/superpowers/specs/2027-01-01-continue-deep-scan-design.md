# Continue Deep Scan

Customers on large PCs should be able to finish discovery without repeating completed work. Keep the read-only scanner's local scope and protection rules. Standard Scan and backups are unchanged.

## Approaches

Approved: keep the worker and its traversal in memory while Apps & Email stays open. Restarting with a longer timeout repeats work; persisting a cursor would leave private information on disk.

## Behavior

At the 90-second or 250,000-entry slice boundary, show accumulated results, a cumulative folder count and an amber status: “There are more folders to check. You can continue scanning or review what we've found so far.” Offer Continue Deep Scan only while resumable. Each click allows another bounded slice. Never count the same data twice. Keep incomplete results amber even when no more work can be resumed; explain unavailable locations separately. Only a finished, nonpartial scan gets normal completion styling.

Stop, closing the dialog or app, a new scan, or changed settings discard the session. Never save checkpoints to disk. Recheck safety before proceeding; never treat skipped or unverified locations as protected. No paths in UI progress or reports.
