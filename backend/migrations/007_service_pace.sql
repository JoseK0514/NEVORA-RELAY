-- Service pace: one target time for a ticket, and a Start that can be taken back.

-- How long a ticket may take from reaching the kitchen to being handed off before it counts as
-- late. One number for the restaurant, set by the owner.
ALTER TABLE locations ADD COLUMN target_ticket_minutes integer NOT NULL DEFAULT 10 CHECK (target_ticket_minutes BETWEEN 1 AND 120);

-- How many times a Start on this portion was taken back. Each new Start after an undo records its
-- stock use under a new effect key, so the append-only journal keeps both the use and its return.
ALTER TABLE preparation_attempts ADD COLUMN start_undos integer NOT NULL DEFAULT 0 CHECK (start_undos >= 0);
