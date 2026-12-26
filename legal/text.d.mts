export interface LegalRun {
  text: string;
  bold?: boolean;
  /** Not decided yet. */
  open?: boolean;
  mail?: string;
}
export interface LegalBlock {
  kind: 'text' | 'item' | 'step';
  number?: number;
  runs: LegalRun[];
}
export interface LegalText {
  title: string;
  intro: string;
  sections: { id: string; heading: string; blocks: LegalBlock[] }[];
}
export type LegalId = 'privacy' | 'terms' | 'support';
export interface Legal {
  approved: string | null;
  written: string;
  pages: ({ id: LegalId } & Record<'en' | 'es', LegalText>)[];
}
export const ORDER: LegalId[];
export function legal(): Legal;
export function problems(l?: Legal): string[];
