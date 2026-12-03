import { useEffect } from "react";
import { useLocation } from "react-router-dom";

// menu keys are route paths; follow the route so navigation outside the menu (the first-use tour) moves the highlight
export function RouteMenuSync({ onRoute }: { onRoute: (pathname: string) => void }) {
  const { pathname } = useLocation();
  useEffect(() => onRoute(pathname), [pathname, onRoute]);
  return null;
}
