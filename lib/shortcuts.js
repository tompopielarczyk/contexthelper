// Keyboard shortcut slots (chrome.commands run-action-1..4)

export const COMMAND_SLOT_RE = /^run-action-([1-4])$/;

/**
 * The key combo bound to each slot; unbound slots are left out.
 * @returns {Promise<Map<string, string>>}
 */
export async function getShortcutsBySlot() {
  const bySlot = new Map();
  try {
    for (const command of await chrome.commands.getAll()) {
      const slot = COMMAND_SLOT_RE.exec(command.name)?.[1];
      if (slot && command.shortcut) bySlot.set(slot, command.shortcut);
    }
  } catch {
    // commands API unavailable — no combos shown
  }
  return bySlot;
}
