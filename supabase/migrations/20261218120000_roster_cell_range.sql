-- ====================================================
-- Roster grid cell position
-- Created: 2026-12-18
-- Purpose: carry where each roster cell sits in the sheet, merges included
-- ====================================================
--
-- row_index gives the sheet's row order, but not which sub-column a name is
-- in, nor how far its merged cell reaches.  The duty grid had to guess those:
-- two names on one row came back in no fixed order, merged cells were moved
-- into a separate "covering" column, and two merges of different heights
-- starting on the same row were folded into one, hiding the names under it.
--
-- The scraper now emits the A1 range each cell occupies ("J13", "K13:K16",
-- "E20:F20"), so the grid can draw the ACC block exactly as the sheet does.

ALTER TABLE rosters ADD COLUMN IF NOT EXISTS cell_range text;

COMMENT ON COLUMN rosters.cell_range IS
  'A1 range the cell occupies in the roster sheet, merges included: "J13" or '
  '"K13:K16".  Lets the duty grid reproduce the sheet''s columns and merged '
  'cells exactly.  NULL for rows synced before this column existed, and for '
  'supervision and special-duty rows, which are read from flat ranges.';

-- Deliberately NOT part of the natural key, for the same reason as row_index:
-- a roster reshuffled in the sheet updates its rows in place.
