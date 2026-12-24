-- Single-owner push device registration: the signed-in account claims a token for one platform and
-- environment, atomically removing other accounts' rows for that exact token (a phone shared across
-- sign-ins). Concurrent claims of one token are serialized. Additive and backward compatible: no
-- existing rows change until a fresh authenticated registration claims them.

CREATE OR REPLACE FUNCTION public.claim_device_push_token(
  p_token text,
  p_platform text,
  p_environment text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_token text := lower(btrim(coalesce(p_token, '')));
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF length(v_token) < 16
     OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android')
     OR p_environment IS NULL OR p_environment NOT IN ('sandbox', 'production') THEN
    RAISE EXCEPTION 'invalid_device_token' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('device_push_token:' || v_token, 0));

  DELETE FROM public.device_push_tokens
  WHERE token = v_token
    AND platform = p_platform
    AND environment = p_environment
    AND user_id <> v_user;

  INSERT INTO public.device_push_tokens (user_id, token, platform, environment, updated_at)
  VALUES (v_user, v_token, p_platform, p_environment, now())
  ON CONFLICT (user_id, token) DO UPDATE
    SET platform = EXCLUDED.platform,
        environment = EXCLUDED.environment,
        updated_at = EXCLUDED.updated_at;
END;
$$;

COMMENT ON FUNCTION public.claim_device_push_token(text, text, text) IS
  'Registers a push token for auth.uid() as its only owner for that platform and environment.';

REVOKE ALL ON FUNCTION public.claim_device_push_token(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_device_push_token(text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.claim_device_push_token(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_device_push_token(text, text, text) TO service_role;
