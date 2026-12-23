-- Finsepa Rating notifications (Pro): separate switch for upgrades to Buy (score crossing 70) or
-- Strong Buy (crossing 85). Every other zone change stays on `rating_changes_enabled`.
--
-- Nullable on purpose: NULL means "not set yet" and inherits an explicit Rating changes opt-out made
-- before this switch existed (otherwise on). The app stores an explicit value the first time either
-- switch is changed, so the two stay independent afterwards.

ALTER TABLE public.user_notification_preferences
  ADD COLUMN IF NOT EXISTS rating_buy_signals_enabled boolean;

COMMENT ON COLUMN public.user_notification_preferences.rating_buy_signals_enabled IS
  'Pro alert when a followed stock''s Finsepa Rating is upgraded to Buy or Strong Buy. NULL = unset: off if rating_changes_enabled is false, otherwise on.';

COMMENT ON COLUMN public.user_notification_preferences.rating_changes_enabled IS
  'When true (default), Pro users get an alert when a followed stock''s Finsepa Rating changes zone, except upgrades to Buy or Strong Buy (rating_buy_signals_enabled).';
