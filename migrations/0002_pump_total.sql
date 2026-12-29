-- Pumping is logged as one total. Earlier left/right amounts are added together.
ALTER TABLE pumps ADD COLUMN total_ml INTEGER NOT NULL DEFAULT 0;
UPDATE pumps SET total_ml = left_ml + right_ml;
ALTER TABLE pumps DROP COLUMN left_ml;
ALTER TABLE pumps DROP COLUMN right_ml;
ALTER TABLE pumps DROP COLUMN duration_min;
