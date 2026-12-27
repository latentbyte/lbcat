// the expanded sidebar leaves a phone width about 200px of content
const NARROW_WIDTH = 600;

export function initialSiderCollapsed(stored: string | undefined, width: number): boolean {
  return stored === undefined ? width < NARROW_WIDTH : stored === "true";
}
