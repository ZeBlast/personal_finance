-- Every card starts paid in full each month, which is what the cash forecast has always assumed.
ALTER TABLE `accounts` ADD `payment_plan` text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE `accounts` ADD `payment_fixed_minor` integer;
