import { getSetting } from "@/lib/settings";
import { capAboutYouText, parseSharedLinks, type AboutYou } from "@/lib/about-you";
import {
  ABOUT_YOU_LINKS_KEY,
  ABOUT_YOU_TEXT_KEY,
  DRAFT_WRITER_EFFORT_KEY,
  DRAFT_WRITER_ENABLED_KEY,
} from "@/lib/settings-helpers";

export type WriterEffort = "low" | "medium";

export async function loadAboutYou(): Promise<AboutYou> {
  const [text, links] = await Promise.all([
    getSetting(ABOUT_YOU_TEXT_KEY, ""),
    getSetting(ABOUT_YOU_LINKS_KEY, "[]"),
  ]);
  return { text: capAboutYouText(text), links: parseSharedLinks(links) };
}

export async function loadWriterSettings(): Promise<{ enabled: boolean; effort: WriterEffort }> {
  const [enabled, effort] = await Promise.all([
    getSetting(DRAFT_WRITER_ENABLED_KEY, "false"),
    getSetting(DRAFT_WRITER_EFFORT_KEY, "low"),
  ]);
  return { enabled: enabled === "true", effort: effort === "medium" ? "medium" : "low" };
}
