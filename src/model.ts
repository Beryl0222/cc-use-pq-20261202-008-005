export interface Span {
  start: number;
  end: number;
}

export interface YearRange {
  first: number;
  last: number;
}

export interface Person {
  id: string;
  label: string;
  years: YearRange;
  labels: { text: string; years: YearRange }[];
}

export type Voice = 'narration' | 'documented' | 'tradition' | 'visitor' | 'reenactment' | 'unclear';
export type DocumentKind = 'exhibit' | 'letter' | 'script' | 'archive';
export type Position = 'affirmed' | 'negated' | 'hypothetical' | 'question';
export type SpeakerStatus = 'resolved' | 'ambiguous' | 'unattributed' | 'outside-era';

export interface Registry {
  id: string;
  people: Person[];
  predicates: { id: string; forms: string[] }[];
}

export interface Passage extends Span {
  id: string;
  world: Voice;
  anchor?: YearRange;
  narrator?: string;
}

export interface Cue extends Span {
  speaker?: string;
  world?: Voice;
  anchor?: YearRange;
}

export interface Document {
  id: string;
  revision: number;
  parent: number | null;
  title: string;
  text: string;
  kind: DocumentKind;
  lineage: string;
  passages: Passage[];
  cues: Cue[];
}

export interface Shadow extends Span {
  value: string;
}

export interface Mention extends Span {
  surface: string;
  person: string | null;
  candidates: string[];
  status: SpeakerStatus;
  how: 'alias' | 'pronoun' | 'speaker-cue';
}

export interface Scope extends Span {
  id: string;
  passage: string;
  depth: number;
  parent: string | null;
  voice: Voice;
  speaker: Mention | null;
  anchor: YearRange | null;
  closed: boolean;
}

export interface Statement extends Span {
  id: string;
  passage: string;
  scope: string;
  voice: Voice;
  position: Position;
  verb: string;
  trigger: Span;
  subject: Mention | null;
  evidence: string;
  years: YearRange | null;
  timeSource: 'explicit' | 'relative' | 'context' | 'unknown';
  warnings: string[];
}

export interface Analysis {
  revision: number;
  document: string;
  registry: string;
  offsets: 'utf16';
  scopes: Scope[];
  mentions: Mention[];
  statements: Statement[];
  issues: { code: string; start: number; end: number }[];
}

export interface Review {
  id: string;
  document: string;
  revision: number;
  statement: string;
  basis: string;
  action: 'accept' | 'suppress' | 'resolve';
  person?: string;
  note: string;
}

export interface Edition {
  id: string;
  documents: { id: string; revision: number }[];
  reviews: string[];
  links: { id: string; revision: number }[];
  translationReviews: string[];
}

export interface AlignmentGroup {
  id: string;
  source: Span[];
  target: Span[];
}

export interface Appellation {
  source: Span;
  target: Span;
}

export interface Link {
  id: string;
  revision: number;
  parent: number | null;
  source: { document: string; revision: number };
  target: { document: string; revision: number };
  alignments: AlignmentGroup[];
  appellations: Appellation[];
  supplements: Span[];
}

export interface LinkReview {
  id: string;
  link: string;
  group: string;
  basis: string;
  action: 'accept' | 'flag';
  note: string;
}

export const voices: Voice[] = ['narration','documented','tradition','visitor','reenactment','unclear'];
export const kinds: DocumentKind[] = ['exhibit','letter','script','archive'];
export const positions: Position[] = ['affirmed','negated','hypothetical','question'];

export class TextError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
  }
}

export function need(condition: unknown, code: string, detail: string, status = 400): asserts condition {
  if (!condition) throw new TextError(code, detail, status);
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function includes(inside: Span, outer: Span) {
  return outer.start <= inside.start && inside.end <= outer.end;
}

export function shares(a: Span, b: Span) {
  return a.start < b.end && b.start < a.end;
}

export function inYears(a: YearRange, b: YearRange) {
  return a.first <= b.last && b.first <= a.last;
}

export function splitBoundary(text: string, offset: number) {
  if (!offset || offset === text.length) return true;
  const next = text.charCodeAt(offset);
  return next < 0xdc00 || next > 0xdfff;
}


export function boundedWork(total:number,maximum:number,kind:string) {
  need(Number.isSafeInteger(total)&&total>=0,'illegal-estimate','不能核对操作规模',500);
  need(total<=maximum,'operation-capacity',kind+' 超出了单次复核容量，请缩小材料范围',413);
}
