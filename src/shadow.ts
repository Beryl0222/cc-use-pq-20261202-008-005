import type { Shadow, Span } from './model.js';

const segmenter = new Intl.Segmenter('zh',{granularity:'grapheme'});

export function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

export interface TextShadow {
  value: string;
  source: Shadow[];
  first: number[];
}

export function makeShadow(text: string, origin = 0): TextShadow {
  const pieces: string[] = [];
  const source: Shadow[] = [];
  const first: number[] = [];
  for (const part of segmenter.segment(text)) {
    const value = normalize(part.segment);
    const record = { value, start: origin + part.index, end: origin + part.index + part.segment.length };
    first.push(source.length);
    for (let i = 0; i < value.length; i++) source.push(record);
    pieces.push(value);
  }
  first.push(source.length);
  return { value: pieces.join(''), source, first };
}

export function original(shadow: TextShadow, from: number, to: number): Span {
  return { start: shadow.source[from].start, end: shadow.source[to - 1].end };
}

function latin(text: string) {
  return /[a-z0-9]/.test(text);
}

function boundedMatch(text: string, token: string, at: number) {
  if (latin(token[0]) && at > 0 && latin(text[at-1])) return false;
  const end = at + token.length;
  return !(latin(token[token.length-1]) && end < text.length && latin(text[end]));
}

interface Node<T> {
  next: Map<string,Node<T>>;
  entries: T[];
}

export class Lexicon<T> {
  private root: Node<T> = { next: new Map(),entries: [] };

  add(surface: string, entry: T) {
    let node=this.root;
    for (const char of normalize(surface)) {
      let next=node.next.get(char);
      if (!next) {
        next={next:new Map(),entries:[]};
        node.next.set(char,next);
      }
      node=next;
    }
    node.entries.push(entry);
  }

  matches(shadow: TextShadow) {
    const output: { entries: T[]; span: Span; form: string }[]=[];
    const ends=new Set(shadow.first);
    let skip=0;
    for (const i of shadow.first) {
      if (i < skip || i === shadow.value.length) continue;
      let node: Node<T> | undefined=this.root;
      let at=i;
      let winner: {node:Node<T>;end:number;form:string} | undefined;
      for (const char of shadow.value.slice(i, i + 400)) {
        node=node.next.get(char);
        if (!node) break;
        at+=char.length;
        if (!node.entries.length || !ends.has(at)) continue;
        const form=shadow.value.slice(i,at);
        if (boundedMatch(shadow.value,form,i)) winner={node,end:at,form};
      }
      if (!winner) continue;
      output.push({entries:winner.node.entries,span:original(shadow,i,winner.end),form:winner.form});
      skip=winner.end;
    }
    return output;
  }
}

const han = /\p{Script=Han}/u;
const alpha = /[a-z0-9]/;
export function terms(raw: string): string[] {
  const result: string[]=[];
  let previousHan='';
  let run='';
  for (const char of normalize(raw)) {
    if (han.test(char)) {
      if (run) result.push(run);
      run='';
      result.push(char);
      if (previousHan) result.push(previousHan+char);
      previousHan=char;
    } else {
      previousHan='';
      if (alpha.test(char)) run+=char;
      else if (run) {
        result.push(run);
        run='';
      }
    }
  }
  if (run) result.push(run);
  return result;
}
