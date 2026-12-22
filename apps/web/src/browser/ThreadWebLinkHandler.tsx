import { useEffect, useEffectEvent } from "react";

import { useActiveThreadRefFromRoute } from "~/hooks/useActiveThreadRefFromRoute";
import { getClientSettings } from "~/hooks/useSettings";

import { canOpenLinksInApp, isWebUrl, resolveLinkTarget } from "./browserLinkTarget";
import { useOpenLink } from "./useOpenLink";

/** Applies "Open links in" to new-tab links whose own component does not handle the click. */
export function ThreadWebLinkHandler() {
  const threadRef = useActiveThreadRefFromRoute();
  const openLink = useOpenLink(threadRef);

  const handleClick = useEffectEvent((event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[target="_blank"][href]');
    if (
      link === null ||
      link.hasAttribute("download") ||
      !isWebUrl(link.href) ||
      link.origin === window.location.origin ||
      resolveLinkTarget({
        url: link.href,
        event,
        preference: getClientSettings().linkOpenTarget,
        canOpenInApp: canOpenLinksInApp(threadRef),
      }) !== "app"
    ) {
      return;
    }
    event.preventDefault();
    void openLink(link.href).catch(console.error);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on window, after React's own handlers have had the click
  useEffect(() => {
    const onClick = (event: MouseEvent) => handleClick(event);
    window.addEventListener("click", onClick);
    return () => window.removeEventListener("click", onClick);
  }, []);

  return null;
}
