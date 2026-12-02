import type { Cue, Document, Passage, Scope, Span, Voice } from './model.js';

const pairs: Readonly<Record<string,string>> = {
  '“':'”','‘':'’','「':'」','『':'』','«':'»',
};
const closing=new Set(Object.values(pairs));

export interface ParsedScope extends Scope {
  cue?: Cue;
}

export interface QuoteResult {
  scopes: ParsedScope[];
  issues: {code:string;start:number;end:number}[];
}

function base(section:Passage): ParsedScope {
  return {
    id:section.id+'/0',passage:section.id,start:section.start,end:section.end,
    parent:null,depth:0,voice:section.world,speaker:null,anchor:section.anchor??null,closed:true,
  };
}

function inherited(current:Voice, tag:Voice|undefined) {
  if (current==='visitor'||current==='reenactment') return current;
  if (current==='tradition'&&tag!=='visitor'&&tag!=='reenactment') return 'tradition';
  return tag??(current==='narration'?'unclear':current);
}

export function quotes(document:Document): QuoteResult {
  const scopes:ParsedScope[]=[];
  const issues:QuoteResult['issues']=[];
  const tags=new Map(document.cues.map(c=>[c.start+'/'+c.end,c]));
  for(const block of document.passages) {
    const root=base(block);
    const result=[root];
    const stack:{expected:string;open:number;scope:ParsedScope}[]=[];
    for(let i=block.start;i<block.end;i++) {
      const char=document.text[i];
      if(Object.hasOwn(pairs,char)) {
        const holder=stack.at(-1)?.scope??root;
        const scope:ParsedScope={
          id:block.id+'/'+(i+1-block.start),start:i+1,end:block.end,passage:block.id,parent:holder.id,
          depth:stack.length+1,voice:'unclear',speaker:null,anchor:null,closed:false,
        };
        stack.push({expected:pairs[char],open:i,scope});
        result.push(scope);
      } else if(closing.has(char)) {
        const prior=stack.at(-1);
        if(prior?.expected===char) {
          prior.scope.end=i;
          prior.scope.closed=true;
          stack.pop();
        } else issues.push({code:'unexpected-quote-close',start:i,end:i+1});
      }
    }
    for(const pending of stack) issues.push({code:'unclosed-quote',start:pending.open,end:block.end});
    const byId=new Map<string,ParsedScope>([[root.id,root]]);
    for(const scope of result.slice(1)) {
      const parent=byId.get(scope.parent!)!;
      const key=scope.start+'/'+scope.end;
      const found=tags.get(key);
      if(found) tags.delete(key);
      scope.cue=found;
      scope.voice=scope.closed?inherited(parent.voice,found?.world):inherited(parent.voice,'unclear');
      scope.anchor=found?.anchor??parent.anchor;
      byId.set(scope.id,scope);
    }
    scopes.push(...result);
  }
  for(const unmatched of tags.values()) issues.push({code:'cue-not-exact-quote',start:unmatched.start,end:unmatched.end});
  issues.sort((a,b)=>a.start-b.start||a.end-b.end);
  return {scopes,issues};
}

function spans(doc:Document,start:number,end:number): Span[] {
  const clauses:Span[]=[];
  let left=start;
  for(let i=start;i<=end;i++) {
    if(i!==end&&!/[。！？!?；;\n]/.test(doc.text[i])) continue;
    let a=left,b=i;
    while(a<b&&/\s/.test(doc.text[a])) a++;
    while(b>a&&/\s/.test(doc.text[b-1])) b--;
    if(a<b) clauses.push({start:a,end:b});
    left=i+1;
  }
  return clauses;
}

export interface Clause extends Span {
  scope: string;
  question: boolean;
}

export function clauses(document:Document, scopes:ParsedScope[]): Clause[] {
  const children=new Map<string,ParsedScope[]>();
  for(const scope of scopes) {
    if(!scope.parent) continue;
    const siblings=children.get(scope.parent)??[];
    siblings.push(scope);
    children.set(scope.parent,siblings);
  }
  const output:Clause[]=[];
  for(const scope of scopes) {
    let first=scope.start;
    function push(end:number) {
      for(const item of spans(document,first,end)) {
        output.push({...item,scope:scope.id,question:/[？?]/.test(document.text[item.end]??'')});
      }
    }
    for(const nested of children.get(scope.id)??[]) {
      push(nested.start-1);
      first=nested.end+Number(nested.closed);
    }
    push(scope.end);
  }
  return output.sort((a,b)=>a.start-b.start||a.end-b.end);
}
