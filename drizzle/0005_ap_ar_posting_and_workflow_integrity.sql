-- AP/AR payment allocations now move through the same draft/approval/posting gate as journals.
-- Existing rows remain posted because their invoice paidAmount was already updated by the legacy flow.
ALTER TABLE payment_allocations ADD COLUMN status TEXT NOT NULL DEFAULT 'posted';
--> statement-breakpoint
ALTER TABLE payment_allocations ADD COLUMN transaction_id INTEGER;
--> statement-breakpoint
ALTER TABLE payment_allocations ADD COLUMN journal_id INTEGER;
