-- Community listings are served only by /api/portfolios/listings* (service role), gated on the
-- owner's current portfolio privacy. The old "read all" policy let any signed-in user read stored
-- metrics/snapshot copies directly via Supabase even after the owner set the portfolio Private.
--
-- Deploy order: ship the API that reads via SUPABASE_SERVICE_ROLE_KEY first, then apply this.
-- Owner INSERT/UPDATE/DELETE policies are unchanged; the owner can still read (and upsert) own rows.

DROP POLICY IF EXISTS "Authenticated users read all public portfolio listings" ON public.public_portfolio_listings;
DROP POLICY IF EXISTS "Users read own public portfolio listings" ON public.public_portfolio_listings;
CREATE POLICY "Users read own public portfolio listings"
  ON public.public_portfolio_listings FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);
