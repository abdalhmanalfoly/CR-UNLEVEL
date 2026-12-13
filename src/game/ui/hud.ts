import type { WeaponId } from "../config";

export type BotRole = "entry" | "support" | "defense";

/** Arabic killfeed labels for the bot roles (the whole HUD is Arabic, right to left). */
export const BOT_ROLE_LABELS: Record<BotRole, string> = {
  entry: "مقتحم",
  support: "مساند",
  defense: "مدافع",
};

export interface KillfeedEntry {
  killer: string;
  marker: string;
  victim: string;
  reward: string;
}

export function killfeedEntry(victim: string, reward: number, headshot = false): KillfeedEntry {
  return { killer: "أنت", marker: headshot ? "◈" : "›", victim, reward: `+$${reward}` };
}

/** Builds a killfeed row from text nodes only, so no label can inject markup. */
export function renderKillfeedItem(doc: Document, entry: KillfeedEntry): HTMLDivElement {
  const item = doc.createElement("div");
  const killer = doc.createElement("b");
  killer.textContent = entry.killer;
  const reward = doc.createElement("span");
  reward.textContent = entry.reward;
  item.append(killer, doc.createTextNode(` ${entry.marker} ${entry.victim} `), reward);
  return item;
}

export interface FallbackWeaponShape {
  body: [width: number, height: number, length: number];
  barrelLength: number;
  barrelZ: number;
  color: number;
}

/** Proportions of the placeholder viewmodel drawn when a weapon has no model file. */
export function fallbackWeaponShape(id: WeaponId): FallbackWeaponShape {
  switch (id) {
    case "pistol":
      return { body: [0.06, 0.11, 0.24], barrelLength: 0.1, barrelZ: -0.16, color: 0x2f3536 };
    case "rifle":
      return { body: [0.11, 0.13, 0.75], barrelLength: 0.45, barrelZ: -0.55, color: 0x364644 };
    case "sniper":
      return { body: [0.11, 0.13, 1.0], barrelLength: 0.45, barrelZ: -0.55, color: 0x596044 };
    case "smg":
      return { body: [0.09, 0.12, 0.45], barrelLength: 0.2, barrelZ: -0.32, color: 0x3a4142 };
    case "shotgun":
      return { body: [0.1, 0.12, 0.8], barrelLength: 0.4, barrelZ: -0.55, color: 0x4a3f33 };
    case "knife":
      return { body: [0.03, 0.05, 0.12], barrelLength: 0.18, barrelZ: -0.15, color: 0x8a9699 };
  }
}
