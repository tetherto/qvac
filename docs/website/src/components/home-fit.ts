/**
 * MOCK: the height a home diagram may fill, from `top` (page offset) down to
 * the bottom of the viewport, less a small margin. It ignores the floating
 * Ask AI bar: the mock is shown with the bar dismissed.
 */
export function homeFitHeight(top: number) {
  return window.innerHeight - (top - window.scrollY) - 16;
}
