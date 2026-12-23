import { NextResponse } from "next/server";

import { getSubscriptionGateContext } from "@/lib/account/subscription-gate";
import {
  ALL_PREFERENCE_FIELDS,
  parsePreferencesPatch,
  preferencesPatchDenial,
  preferencesResponse,
  type PreferencesGate,
} from "@/lib/notifications/notification-preferences-api";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from "@/lib/notifications/notification-preferences-store";
import { requireAuthUserFromRequest, AuthRequiredError } from "@/lib/watchlist/api-auth";
import { getSupabaseClientForRequest } from "@/lib/supabase/request-client";

function preferencesGate(gate: { canUseActivityAlerts: boolean; isPro: boolean }): PreferencesGate {
  return { canUseActivityAlerts: gate.canUseActivityAlerts, canUseRatingAlerts: gate.isPro };
}

export async function GET(request: Request) {
  try {
    const user = await requireAuthUserFromRequest(request);
    const supabase = await getSupabaseClientForRequest(request);
    const [preferences, gate] = await Promise.all([
      getNotificationPreferences(supabase, user.id),
      getSubscriptionGateContext(supabase, user.id),
    ]);
    return NextResponse.json(preferencesResponse(preferences, preferencesGate(gate)));
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const message = e instanceof Error ? e.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireAuthUserFromRequest(request);
    const supabase = await getSupabaseClientForRequest(request);
    const patch = parsePreferencesPatch(await request.json().catch(() => null));
    if (Object.keys(patch).length === 0) {
      return NextResponse.json(
        { error: `Provide any of: ${ALL_PREFERENCE_FIELDS.join(", ")}` },
        { status: 400 },
      );
    }

    const gate = preferencesGate(await getSubscriptionGateContext(supabase, user.id));
    const denial = preferencesPatchDenial(patch, gate);
    if (denial) return NextResponse.json(denial, { status: 403 });

    const preferences = await updateNotificationPreferences(supabase, user.id, patch);
    return NextResponse.json(preferencesResponse(preferences, gate));
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const message = e instanceof Error ? e.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
