import { useEffect } from "react";
import { useLocation } from "react-router-dom";

// menu keys are route paths; follow the route so navigation outside the menu (the first-use tour) moves the highlight.
// pages without a menu item (the script editor) keep the last highlight
export function RouteMenuSync({ routes, onRoute }: { routes: readonly string[]; onRoute: (pathname: string) => void }) {
  const { pathname } = useLocation();
  useEffect(() => {
    if (routes.includes(pathname)) onRoute(pathname);
  }, [pathname, routes, onRoute]);
  return null;
}
