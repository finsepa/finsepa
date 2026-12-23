-- Finsepa Rating notifications (Pro; default on): daily alerts for watchlist stocks after the latest
-- completed close. Three independent toggles; Free users never receive them regardless of these values.

ALTER TABLE public.user_notification_preferences
  ADD COLUMN IF NOT EXISTS rating_changes_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.user_notification_preferences
  ADD COLUMN IF NOT EXISTS rating_opportunities_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.user_notification_preferences
  ADD COLUMN IF NOT EXISTS rating_fundamentals_enabled boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.user_notification_preferences.rating_changes_enabled IS
  'When true (default), Pro users get an alert when a followed stock''s Finsepa Rating changes zone.';

COMMENT ON COLUMN public.user_notification_preferences.rating_opportunities_enabled IS
  'When true (default), Pro users get alerts when a followed stock becomes Exceptional or an Opportunity period opens or ends.';

COMMENT ON COLUMN public.user_notification_preferences.rating_fundamentals_enabled IS
  'When true (default), Pro users get an alert when a followed stock has a sharp decline in Business, Growth or Financial Health.';
