/**
 * Whether a trigger input fires a shot.
 * Automatic weapons fire while the trigger is held; semi-automatic ones fire once per press,
 * so holding the button down must not keep shooting (BUG-024).
 */
export function triggerFires(automatic: boolean, pressedNow: boolean, wasPressed: boolean): boolean {
  return pressedNow && (automatic || !wasPressed);
}
