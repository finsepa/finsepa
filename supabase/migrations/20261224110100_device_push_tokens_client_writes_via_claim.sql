-- Clients register push tokens only through claim_device_push_token (single owner). Signed-in
-- accounts keep reading and deleting (logout) their own rows under the existing RLS policies.
-- Apply after the app's device-token route calls the claim function.

REVOKE INSERT, UPDATE ON public.device_push_tokens FROM authenticated;
REVOKE ALL ON public.device_push_tokens FROM anon;
