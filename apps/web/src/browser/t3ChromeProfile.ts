import {
  DEFAULT_BROWSER_PROFILE_ID,
  T3_CHROME_BROWSER_PROFILE_ID,
  type PreviewRuntime,
} from "@t3tools/contracts";

/** A product name: it stays as written in every language. */
export const T3_CHROME_NAME = "T3 Chrome";

/** T3 Chrome tabs live in a real Chrome window the environment's server drives, so they only stream. */
export function isT3ChromeProfile(profileId: string | undefined): boolean {
  return profileId === T3_CHROME_BROWSER_PROFILE_ID;
}

/** Without a server browser there is no T3 Chrome, and the tab uses the Default profile. */
export function availableBrowserProfileId(profileId: string, serverBrowser: boolean): string {
  return isT3ChromeProfile(profileId) && !serverBrowser ? DEFAULT_BROWSER_PROFILE_ID : profileId;
}

/** The profile and runtime a new tab asks for. T3 Chrome always runs in the server browser. */
export function browserOpenTarget(input: {
  readonly profileId: string;
  readonly runtime: PreviewRuntime | undefined;
  readonly serverBrowser: boolean;
}): { readonly profileId: string; readonly runtime: PreviewRuntime | undefined } {
  const profileId = availableBrowserProfileId(input.profileId, input.serverBrowser);
  return { profileId, runtime: isT3ChromeProfile(profileId) ? "server" : input.runtime };
}
