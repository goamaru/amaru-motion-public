import { getSetting } from "@/lib/settings";
import {
  WaveError,
  listBusinesses,
  type WaveBusiness,
  type WaveErrorKind,
} from "@/lib/wave/client";

/** What Settings shows about the Wave connection. */
export interface WaveStatus {
  connected: boolean;
  /** When this check was made, as an ISO time. */
  checkedAt: string;
  /** The business Motion reads, when connected. */
  business: WaveBusiness | null;
  /** The account's businesses, for choosing one. Empty when Wave could not be read. */
  businesses: WaveBusiness[];
  error: WaveErrorKind | null;
}

/**
 * Whether Motion can read Wave now, and which business it reads. It asks Wave for the account's
 * businesses; with no key saved that fails before anything is sent. A Wave failure is an answer
 * here (`error`), never thrown. Any other error is thrown.
 */
export async function waveStatus(): Promise<WaveStatus> {
  const checkedAt = () => new Date().toISOString();
  try {
    const businesses = await listBusinesses();
    const chosen = (await getSetting("wave_business_id")).trim();
    // The business a refresh would read: the chosen one, else the account's only one.
    const business = chosen
      ? businesses.find((b) => b.id === chosen)
      : businesses.length === 1
        ? businesses[0]
        : undefined;
    if (business) {
      return {
        connected: true,
        checkedAt: checkedAt(),
        business,
        businesses,
        error: null,
      };
    }
    // With none listed there is nothing to choose, which is what a refresh would be told.
    const kind = businesses.length === 0 ? "not_found" : "choose_business";
    return {
      connected: false,
      checkedAt: checkedAt(),
      business: null,
      businesses,
      error: kind,
    };
  } catch (error) {
    if (!(error instanceof WaveError)) throw error;
    return {
      connected: false,
      checkedAt: checkedAt(),
      business: null,
      businesses: [],
      error: error.kind,
    };
  }
}
