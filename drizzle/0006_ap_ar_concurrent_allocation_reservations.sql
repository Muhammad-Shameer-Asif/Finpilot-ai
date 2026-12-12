-- Capacity reservations make multiple pending payments safe against concurrent over-allocation.
ALTER TABLE invoices ADD COLUMN reserved_amount INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX idx_allocations_invoice_status ON payment_allocations(invoice_id, status);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_allocations_journal_unique ON payment_allocations(journal_id);
