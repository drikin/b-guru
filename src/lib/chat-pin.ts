/** Web chat: does this scroll event release the "follow the bottom" pin? Only a scroll the member caused away
 *  from the bottom does — and reading history means scrolling UP. Content growth fires scroll events too:
 *  the browser clamps scrollTop a few px, and the pin's own scroll down can land short of a list that grew again
 *  before the event arrived (CI 11-26..12-07: a 380 px move down that ended 260 px above the new bottom). */
export const PIN_RELEASE_UP_PX = 40;

export function scrollReleasesPin(prevTop: number, top: number, atBottom: boolean): boolean {
  return !atBottom && prevTop - top > PIN_RELEASE_UP_PX;
}
