import en, { type Texts } from "./en.ts";
import ru from "./ru.ts";

export type { Texts };
export type Language = "en" | "ru";
export type TelegramTexts = Texts["telegram"];

export function textsFor(language: Language): Texts {
  return language === "ru" ? ru : en;
}
