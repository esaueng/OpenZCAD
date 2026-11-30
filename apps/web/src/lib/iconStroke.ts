/**
 * The stroke every interface icon is drawn with, on lucide's 24px grid (U13
 * slice 2): one family for the phone, the iPad and the desktop. main.tsx
 * hands it to every lucide icon through `LucideProvider`; the hand-drawn
 * glyphs that sit among them (lib/toolIcons.tsx, the sketch rail's, the
 * encryption lock) read it too, so none stands out heavier. An icon that
 * passes its own `strokeWidth` keeps it.
 */
export const ICON_STROKE_WIDTH = 1.75;
