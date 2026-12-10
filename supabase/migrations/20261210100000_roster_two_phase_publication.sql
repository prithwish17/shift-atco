-- ─────────────────────────────────────────────────────────────────────────────
-- Roster publication in two phases: 1st–15th, then the whole month
--
-- A future month used to be released in one go. It is now released twice:
--
--   * phase 'first_half' — employees see duties from the 1st to the 15th.
--   * phase 'full'       — employees see the whole month.
--
-- Still one row per month; no row = nothing of that month is shown. Moving
-- from the first half to the full month (or back) updates the row, so the
-- table now needs UPDATE.
--
-- Existing rows become 'full', which is what they meant before. The client
-- treats a row without a phase as 'full', so it works before and after this
-- migration is applied.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.roster_month_publications
  ADD COLUMN IF NOT EXISTS phase TEXT NOT NULL DEFAULT 'full';

ALTER TABLE public.roster_month_publications
  DROP CONSTRAINT IF EXISTS roster_month_publications_phase_check;
ALTER TABLE public.roster_month_publications
  ADD CONSTRAINT roster_month_publications_phase_check
  CHECK (phase IN ('first_half', 'full'));

COMMENT ON COLUMN public.roster_month_publications.phase IS
  'first_half = employees see the 1st to the 15th; full = the whole month.';

GRANT UPDATE ON public.roster_month_publications TO authenticated;

DROP POLICY IF EXISTS "Supervisors and admins change roster publications" ON public.roster_month_publications;
CREATE POLICY "Supervisors and admins change roster publications"
  ON public.roster_month_publications FOR UPDATE
  TO authenticated
  USING (public.has_role(auth.uid(), 'supervisor') OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (
    (public.has_role(auth.uid(), 'supervisor') OR public.has_role(auth.uid(), 'admin'))
    AND published_by = auth.uid()
  );
