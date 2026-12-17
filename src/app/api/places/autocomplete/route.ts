import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getSetting } from "@/lib/settings";

interface GoogleAutocompleteResponse {
  suggestions?: Array<{
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: {
        mainText?: { text?: string };
        secondaryText?: { text?: string };
      };
    };
  }>;
}

export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { input } = (await req.json()) as {
      input?: string;
    };

    const query = input?.trim() ?? "";
    if (query.length < 3) {
      return NextResponse.json({ suggestions: [] });
    }

    if (/^https?:\/\//i.test(query)) {
      return NextResponse.json({ suggestions: [] });
    }

    const apiKey = await getSetting("google_places_api_key");
    if (!apiKey) {
      return NextResponse.json(
        { error: "Google Places is not configured. Add the Places API key in Settings." },
        { status: 400 }
      );
    }

    const response = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": [
          "suggestions.placePrediction.placeId",
          "suggestions.placePrediction.text.text",
          "suggestions.placePrediction.structuredFormat.mainText.text",
          "suggestions.placePrediction.structuredFormat.secondaryText.text",
        ].join(","),
      },
      body: JSON.stringify({
        input: query,
        includeQueryPredictions: false,
        languageCode: "en-US",
      }),
      cache: "no-store",
    });

    const data = (await response.json().catch(() => null)) as GoogleAutocompleteResponse | null;
    if (!response.ok) {
      const message =
        (data as { error?: { message?: string } } | null)?.error?.message ??
        "Failed to fetch address suggestions.";
      return NextResponse.json({ error: message }, { status: response.status });
    }

    const suggestions = (data?.suggestions ?? [])
      .map((suggestion) => suggestion.placePrediction)
      .filter(Boolean)
      .map((prediction) => ({
        placeId: prediction?.placeId ?? "",
        text: prediction?.text?.text ?? "",
        mainText: prediction?.structuredFormat?.mainText?.text ?? "",
        secondaryText: prediction?.structuredFormat?.secondaryText?.text ?? "",
      }))
      .filter((prediction) => prediction.text.length > 0)
      .slice(0, 5);

    return NextResponse.json({ suggestions });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch place suggestions";
    console.error("[places/autocomplete] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
