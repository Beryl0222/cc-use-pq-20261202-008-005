import { account,bundle,materialOrder } from './bundle.js';
import { quality,validateReference } from './quality.js';
import { DatabaseSync } from 'node:sqlite';
import { analyse } from './analysis.js';
import { checkCorrespondence,parseLink,parseLinkReview,searchCorrespondence,validateLinkCoordinates } from './bilingual.js';
import { document,edition,key,registry,review } from './input.js';
import { conflicts,digest,formEvidence } from './evidence.js';
import type { Evidence } from './evidence.js';
import type { Analysis,Document,Edition,Link,LinkReview,Registry,Review } from './model.js';
import { need } from './model.js';
import { concordance,alignment } from './concordance.js';
import { packet,readPacketKeys } from './packets.js';
import { triage } from './triage.js';
import { auditPassages,inspectWindow } from './inspection.js';
import { Search } from './search.js';
import { editorialDelta } from './delta.js';

interface ImportReceipt extends ReturnType<typeof account> {
  id:string;
  edition:string;
  inputDigest:string;
  evidenceDigest:string;
  links:ReturnType<Repository['putLink']>[];
}

const schema=`
CREATE TABLE IF NOT EXISTS registry (
  version INTEGER PRIMARY KEY CHECK(version=1),
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS revisions (
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  lineage TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  analysis_digest TEXT NOT NULL,
  PRIMARY KEY(document,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  document TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  FOREIGN KEY(document,revision) REFERENCES revisions(document,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS links (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY(id,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS link_reviews (
  id TEXT PRIMARY KEY,
  link TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS editions (
  id TEXT PRIMARY KEY,
  manifest TEXT NOT NULL,
  manifest_digest TEXT NOT NULL,
  evidence TEXT NOT NULL,
  evidence_digest TEXT NOT NULL
) STRICT;
`;
const limit=10_000;
const engine='voice-index-v1';

interface VersionRow {
  document:string;
  revision:number;
  lineage:string;
  payload:string;
  fingerprint:string;
  analysis_digest:string;
}

interface ReviewRow {
  id:string;
  document:string;
  revision:number;
  payload:string;
  fingerprint:string;
}

interface LinkRow {
  id:string;
  revision:number;
  payload:string;
  fingerprint:string;
}

interface LinkReviewRow {
  id:string;
  link:string;
  payload:string;
  fingerprint:string;
}

interface EditionRow {
  id:string;
  manifest:string;
  manifest_digest:string;
  evidence:string;
  evidence_digest:string;
}

interface Compared {
  manifest:Edition;
  evidence:Evidence[];
  inputDigest:string;
  evidenceDigest:string;
}

function stored<T>(raw:string, expected:string, name:string):T {
  const result=JSON.parse(raw) as T;
  need(digest(result)===expected,'integrity-error',name+' 指纹不一致',500);
  return result;
}

export class Repository {
  private db:DatabaseSync;
  private writing=false;
  readonly registry:Registry;
  readonly registryDigest:string;

  constructor(path:string,raw:unknown) {
    this.registry=registry(raw);
    this.registryDigest=digest(this.registry);
    this.db=new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
      this.transact(()=>{
        const version=this.db.prepare('PRAGMA user_version').get()?.user_version;
        need(version===0||version===1,'schema-mismatch','不支持此档案库结构',500);
        this.db.exec(schema);
        const row=this.db.prepare('SELECT payload,fingerprint FROM registry WHERE version=1').get();
        if(row) {
          stored(String(row.payload),String(row.fingerprint),'人物与谓词表');
          need(row.fingerprint===this.registryDigest,'registry-mismatch','档案库已绑定另一份人物和谓词表',409);
        } else this.db.prepare('INSERT INTO registry VALUES(1,?,?)').run(JSON.stringify(this.registry),this.registryDigest);
        this.db.exec('PRAGMA user_version=1');
      });
    } catch(error) {
      this.db.close();
      throw error;
    }
  }

  private transact<T>(work:()=>T):T {
    if(this.writing) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.writing=true;
    try {
      const value=work();
      this.db.exec('COMMIT');
      return value;
    } catch(error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.writing=false;
    }
  }

  private version(id:string,revision:number) {
    const row=this.db.prepare('SELECT * FROM revisions WHERE document=? AND revision=?').get(id,revision);
    return row as unknown as VersionRow|undefined;
  }

  private decodeVersion(row:VersionRow) {
    const doc=stored<Document>(row.payload,row.fingerprint,'原文版本');
    need(doc.id===row.document&&doc.revision===row.revision&&doc.lineage===row.lineage,
      'integrity-error','原文档案编号不一致',500);
    return doc;
  }

  private material(id:string,revision:number) {
    const row=this.version(id,revision);
    need(row,'missing-document','没有这个文稿版本',404);
    const doc=this.decodeVersion(row);
    const result=analyse(doc,this.registry);
    need(row.analysis_digest===digest({engine,result}),'integrity-error','当前解析结果与封存指纹不同',500);
    return {doc,result,fingerprint:row.fingerprint,analysisDigest:row.analysis_digest};
  }

  putDocument(raw:unknown) {
    const doc=document(raw,this.registry);
    const fingerprint=digest(doc);
    const result=analyse(doc,this.registry);
    const analysisDigest=digest({engine,result});
    return this.transact(()=>{
      const current=this.version(doc.id,doc.revision);
      if(current) {
        this.decodeVersion(current);
        need(current.fingerprint===fingerprint,'material-conflict','相同文稿版本已有不同内容',409);
        need(current.analysis_digest===analysisDigest,'integrity-error','已保存解析指纹不同',500);
        return {id:doc.id,revision:doc.revision,fingerprint,analysisDigest,created:false};
      }
      if(doc.parent!==null) {
        const earlier=this.version(doc.id,doc.parent);
        need(earlier,'missing-parent','先保存紧邻的上一版原文',409);
        this.decodeVersion(earlier);
        need(earlier.lineage===doc.lineage,'lineage-conflict','原文版本不能自行更改来源组',409);
      }
      this.db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?)')
        .run(doc.id,doc.revision,doc.lineage,JSON.stringify(doc),fingerprint,analysisDigest);
      return {id:doc.id,revision:doc.revision,fingerprint,analysisDigest,created:true};
    });
  }

  document(id:string,revision:number) {
    const material=this.material(id,revision);
    return {document:material.doc,analysis:material.result,
      fingerprint:material.fingerprint,analysisDigest:material.analysisDigest,
      evidence:formEvidence(material.doc,material.result,this.registryDigest)};
  }

  window(id:string,revision:number,input:unknown) {
    const {doc,result}=this.material(id,revision);
    return inspectWindow(doc,result,input);
  }

  audit(id:string,revision:number) {
    const data=this.material(id,revision);
    return {id,revision,digest:data.analysisDigest,items:auditPassages(data.doc,data.result)};
  }

  private reviewRow(id:string):ReviewRow|undefined {
    return this.db.prepare('SELECT * FROM reviews WHERE id=?').get(id) as unknown as ReviewRow|undefined;
  }

  private loadReview(id:string) {
    const row=this.reviewRow(id);
    need(row,'missing-review','缺少复核 '+id,404);
    const item=stored<Review>(row.payload,row.fingerprint,'复核意见');
    need(item.id===row.id&&item.document===row.document&&item.revision===row.revision,
      'integrity-error','复核档案编号不一致',500);
    return item;
  }

  putReview(raw:unknown) {
    const input=review(raw);
    const fingerprint=digest(input);
    return this.transact(()=>{
      const material=this.material(input.document,input.revision);
      formEvidence(material.doc,material.result,this.registryDigest,[input]);
      const previous=this.reviewRow(input.id);
      if(previous) {
        this.loadReview(input.id);
        need(previous.fingerprint===fingerprint,'review-id-conflict','相同复核编号已有不同意见',409);
        return {review:input,created:false,fingerprint};
      }
      this.db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?)')
        .run(input.id,input.document,input.revision,JSON.stringify(input),fingerprint);
      return {review:input,created:true,fingerprint};
    });
  }

  private linkRow(id:string,revision:number) {
    return this.db.prepare('SELECT * FROM links WHERE id=? AND revision=?').get(id,revision) as unknown as LinkRow|undefined;
  }

  private decodeLink(row:LinkRow) {
    const link=stored<Link>(row.payload,row.fingerprint,'双语对应');
    need(link.id===row.id&&link.revision===row.revision,'integrity-error','双语对应档案编号不一致',500);
    return link;
  }

  private loadLink(id:string,revision:number) {
    const row=this.linkRow(id,revision);
    need(row,'missing-link','没有这个双语对应版本',404);
    return {link:this.decodeLink(row),fingerprint:row.fingerprint};
  }

  putLink(raw:unknown) {
    const link=parseLink(raw);
    const fingerprint=digest(link);
    return this.transact(()=>{
      const current=this.linkRow(link.id,link.revision);
      if(current) {
        this.decodeLink(current);
        need(current.fingerprint===fingerprint,'link-conflict','相同对应版本已有不同内容',409);
        return {id:link.id,revision:link.revision,fingerprint,created:false};
      }
      if(link.parent!==null) {
        const earlier=this.linkRow(link.id,link.parent);
        need(earlier,'missing-parent','先保存紧邻的上一版对应',409);
        this.decodeLink(earlier);
      }
      const source=this.material(link.source.document,link.source.revision);
      const target=this.material(link.target.document,link.target.revision);
      validateLinkCoordinates(link,source.doc.text,target.doc.text);
      this.db.prepare('INSERT INTO links VALUES(?,?,?,?)').run(link.id,link.revision,JSON.stringify(link),fingerprint);
      return {id:link.id,revision:link.revision,fingerprint,created:true};
    });
  }

  private correspondence(link:Link) {
    const source=this.material(link.source.document,link.source.revision);
    const target=this.material(link.target.document,link.target.revision);
    return checkCorrespondence(link,source.doc,source.result,target.doc);
  }

  private linkReviewsFor(id:string) {
    const rows=this.db.prepare('SELECT * FROM link_reviews WHERE link=? ORDER BY id').all(id) as unknown as LinkReviewRow[];
    return rows.map(row=>{
      const item=stored<LinkReview>(row.payload,row.fingerprint,'译审');
      need(item.id===row.id&&item.link===row.link,'integrity-error','译审档案编号不一致',500);
      return item;
    });
  }

  private loadLinkReview(id:string) {
    const row=this.db.prepare('SELECT * FROM link_reviews WHERE id=?').get(id) as unknown as LinkReviewRow|undefined;
    need(row,'missing-review','缺少译审 '+id,404);
    const item=stored<LinkReview>(row.payload,row.fingerprint,'译审');
    need(item.id===row.id&&item.link===row.link,'integrity-error','译审档案编号不一致',500);
    return item;
  }

  link(id:string,revision:number) {
    const {link,fingerprint}=this.loadLink(id,revision);
    const report=this.correspondence(link);
    const reviews=this.linkReviewsFor(link.id).map(item=>({
      id:item.id,group:item.group,action:item.action,note:item.note,
      status:report.groups.some(group=>group.id===item.group&&group.basis===item.basis)?'applies':'stale',
    }));
    return {link,report,reviews,fingerprint};
  }

  linkHistory(document:unknown,after:number,limit:number) {
    const id=key(document,'link');
    const rows=this.db.prepare('SELECT * FROM links WHERE id=? AND revision>? ORDER BY revision LIMIT ?')
      .all(id,after,limit+1) as unknown as LinkRow[];
    const page=rows.slice(0,limit);
    return {items:page.map(row=>{
      const link=this.decodeLink(row);
      return {id:link.id,revision:link.revision,parent:link.parent,
        source:link.source,target:link.target,digest:row.fingerprint};
    }),next:rows.length>limit?page.at(-1)!.revision:null};
  }

  linkSearch(id:string,revision:number,raw:unknown) {
    const {link}=this.loadLink(id,revision);
    const source=this.material(link.source.document,link.source.revision);
    const target=this.material(link.target.document,link.target.revision);
    return searchCorrespondence(link,source.doc,target.doc,raw);
  }

  putLinkReview(raw:unknown) {
    const input=parseLinkReview(raw);
    const fingerprint=digest(input);
    return this.transact(()=>{
      const latest=this.db.prepare('SELECT MAX(revision) AS revision FROM links WHERE id=?').get(input.link) as {revision:number|null};
      need(latest.revision!==null,'missing-link','没有这份双语对应',404);
      const report=this.correspondence(this.loadLink(input.link,latest.revision).link);
      const group=report.groups.find(item=>item.id===input.group);
      need(group,'missing-group','对应关系中没有这句组 '+input.group,404);
      need(group.basis===input.basis,'stale-link-review','译审依据与当前对应关系不一致',409);
      const previous=this.db.prepare('SELECT * FROM link_reviews WHERE id=?').get(input.id) as unknown as LinkReviewRow|undefined;
      if(previous) {
        this.loadLinkReview(input.id);
        need(previous.fingerprint===fingerprint,'review-id-conflict','相同译审编号已有不同意见',409);
        return {review:input,created:false,fingerprint};
      }
      this.db.prepare('INSERT INTO link_reviews VALUES(?,?,?,?)').run(input.id,input.link,JSON.stringify(input),fingerprint);
      return {review:input,created:true,fingerprint};
    });
  }

  private build(manifest:Edition) {
    const reviews=new Map<string,Review[]>();
    for(const id of manifest.reviews) {
      const item=this.loadReview(id);
      const selection=manifest.documents.find(doc=>doc.id===item.document&&doc.revision===item.revision);
      need(selection,'review-scope','复核 '+id+' 与展册选定版本不一致',409);
      const list=reviews.get(item.document)??[];
      list.push(item);
      reviews.set(item.document,list);
    }
    const linkData=manifest.links.map(ref=>{
      const {link,fingerprint}=this.loadLink(ref.id,ref.revision);
      const covered=(end:{document:string;revision:number})=>
        manifest.documents.some(doc=>doc.id===end.document&&doc.revision===end.revision);
      need(covered(link.source)&&covered(link.target),'link-scope',
        '双语对应 '+ref.id+' 引用的文稿版本不在展册中',409);
      return {link,fingerprint,report:this.correspondence(link)};
    });
    const translated=new Set<string>();
    for(const {link} of linkData) {
      need(!translated.has(link.target.document),'link-overlap','同一译稿在展册中只能对应一份原文',409);
      translated.add(link.target.document);
    }
    const translationReviews=new Map<string,LinkReview>();
    for(const id of manifest.translationReviews) {
      const item=this.loadLinkReview(id);
      const data=linkData.find(row=>row.link.id===item.link);
      need(data,'review-scope','译审 '+id+' 与展册选定对应不一致',409);
      const group=data.report.groups.find(row=>row.id===item.group);
      need(group&&group.basis===item.basis,'stale-link-review','译审 '+id+' 依据的对应关系已更正',409);
      const slot=item.link+'/'+item.group;
      need(!translationReviews.has(slot),'review-conflict','同一展册不能使用互相冲突的译审',409);
      translationReviews.set(slot,item);
    }
    const entries:Evidence[]=[];
    const material=[];
    const texts=new Map<string,Document>();
    for(const selected of manifest.documents) {
      const {doc,result,fingerprint,analysisDigest}=this.material(selected.id,selected.revision);
      entries.push(...formEvidence(doc,result,this.registryDigest,reviews.get(doc.id)));
      material.push({...selected,fingerprint,analysisDigest});
      texts.set(selected.id+'/'+selected.revision,doc);
      need(entries.length<=limit,'edition-capacity','此展册断言数量超出本地上限',413);
    }
    const effective=new Map(manifest.documents.map(row=>
      [row.id+'/'+row.revision,texts.get(row.id+'/'+row.revision)!.lineage]));
    for(const {link} of linkData) {
      const sourceKey=link.source.document+'/'+link.source.revision;
      const targetKey=link.target.document+'/'+link.target.revision;
      const lineage=effective.get(sourceKey)!;
      for(const entry of entries) {
        if(entry.document+'/'+entry.revision!==targetKey) continue;
        entry.translationOf=link.source.document;
        entry.lineage=lineage;
      }
      effective.set(targetKey,lineage);
    }
    const inputDigest=digest({manifest,registry:this.registryDigest,material,
      links:linkData.map(row=>({id:row.link.id,revision:row.link.revision,fingerprint:row.fingerprint}))});
    return {inputDigest,evidence:entries,evidenceDigest:digest(entries)};
  }

  private editionRow(id:string):EditionRow|undefined {
    return this.db.prepare('SELECT * FROM editions WHERE id=?').get(id) as unknown as EditionRow|undefined;
  }

  putEdition(raw:unknown) {
    const manifest=edition(raw);
    return this.transact(()=>{
      const data=this.build(manifest);
      const old=this.editionRow(manifest.id);
      if(old) {
        const original=this.load(manifest.id);
        need(original.inputDigest===data.inputDigest,'edition-conflict','此展册编号已封存不同材料',409);
        return {id:manifest.id,created:false,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
      }
      this.db.prepare('INSERT INTO editions VALUES(?,?,?,?,?)').run(manifest.id,JSON.stringify(manifest),
        data.inputDigest,JSON.stringify(data.evidence),data.evidenceDigest);
      return {id:manifest.id,created:true,inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest};
    });
  }

  private load(name:string):Compared {
    const row=this.editionRow(name);
    need(row,'missing-edition','找不到该展册',404);
    const manifest=JSON.parse(row.manifest) as Edition;
    need(manifest.id===row.id,'integrity-error','展册编号不一致',500);
    const entries=stored<Evidence[]>(row.evidence,row.evidence_digest,'展册证据');
    return {manifest,evidence:entries,inputDigest:row.manifest_digest,evidenceDigest:row.evidence_digest};
  }

  edition(name:string) {
    const item=this.load(name);
    return {manifest:item.manifest,inputDigest:item.inputDigest,evidenceDigest:item.evidenceDigest,
      statements:item.evidence.length,registry:this.registryDigest};
  }

  replay(name:string) {
    const item=this.load(name);
    const actual=this.build(item.manifest);
    need(actual.inputDigest===item.inputDigest&&actual.evidenceDigest===item.evidenceDigest,
      'integrity-error','重放得到的证据与封存结果不同',500);
    return {...this.edition(name),verified:true};
  }

  import(raw:unknown) {
    const work=bundle(raw);
    const order=materialOrder(work.documents).map(raw=>document(raw,this.registry));
    const links=materialOrder(work.links).map(raw=>parseLink(raw));
    const reviews=work.reviews.map(review).sort((a,b)=>a.id.localeCompare(b.id,'en'));
    need(new Set(reviews.map(item=>item.id)).size===reviews.length,'duplicate-review','同一次导入中复核编号重复');
    const translationReviews=work.translationReviews.map(parseLinkReview).sort((a,b)=>a.id.localeCompare(b.id,'en'));
    need(new Set(translationReviews.map(item=>item.id)).size===translationReviews.length,'duplicate-review','同一次导入中译审编号重复');
    const manifest=edition(work.edition);
    const source=digest({engine,order,links,reviews,translationReviews,manifest});
    return this.transact(()=>{
      const previous=this.db.prepare('SELECT * FROM imports WHERE id=?').get(work.id);
      if(previous) {
        need(previous.source===source,'import-conflict','批量导入编号已用于不同材料',409);
        const result=stored<ImportReceipt>(String(previous.payload),String(previous.fingerprint),'导入回执');
        need(result.id===work.id&&result.edition===manifest.id,'integrity-error','导入回执编号不一致',500);
        this.replay(manifest.id);
        return {...result,created:false};
      }
      const included=order.map(raw=>this.putDocument(raw));
      const includedLinks=links.map(raw=>this.putLink(raw));
      for(const review of reviews) this.putReview(review);
      for(const item of translationReviews) this.putLinkReview(item);
      const editionResult=this.putEdition(manifest);
      const data=this.load(manifest.id);
      const result={id:work.id,edition:editionResult.id,
        inputDigest:data.inputDigest,evidenceDigest:data.evidenceDigest,
        ...account(manifest,data.evidence,included),links:includedLinks};
      this.db.prepare('INSERT INTO imports VALUES(?,?,?,?)')
        .run(work.id,source,JSON.stringify(result),digest(result));
      return {...result,created:true};
    });
  }

  bilingual(name:string) {
    const item=this.load(name);
    const links=item.manifest.links.map(ref=>{
      const {link,fingerprint}=this.loadLink(ref.id,ref.revision);
      const report=this.correspondence(link);
      const reviews=item.manifest.translationReviews.map(id=>this.loadLinkReview(id))
        .filter(row=>row.link===link.id)
        .map(row=>({id:row.id,group:row.group,action:row.action,note:row.note}));
      return {id:link.id,revision:link.revision,fingerprint,
        source:link.source,target:link.target,report,reviews};
    });
    const body={edition:name,evidenceDigest:item.evidenceDigest,links};
    return {...body,digest:digest(body)};
  }

  triage(name:string,input:unknown) {
    const item=this.load(name);
    return {edition:name,evidenceDigest:item.evidenceDigest,
      ...triage(item.evidence,input,digest({name,digest:item.evidenceDigest}))};
  }

  quality(name:string,input:unknown) {
    const item=this.load(name);
    const local=new Map<string,string>();
    for(const row of item.manifest.documents) {
      const material=this.material(row.id,row.revision);
      local.set(row.id+'/'+row.revision,material.doc.text);
    }
    const reference=validateReference(input,this.registry,local);
    return {edition:name,evidenceDigest:item.evidenceDigest,
      ...quality(item.evidence,reference)};
  }

  query(name:string,input:unknown) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...new Search(data.evidence).run(input)};
  }

  concordance(name:string,input:unknown) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...concordance(data.evidence,input)};
  }

  timeline(name:string,person:string,verb:string,from:number,to:number) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,...alignment(data.evidence,person,verb,from,to)};
  }

  packets(name:string,input:unknown) {
    const data=this.load(name);
    const bases=readPacketKeys(input);
    const index=new Map(data.evidence.map(item=>[item.basis,item]));
    const cached=new Map<string,ReturnType<Repository['material']>>();
    const packets=[];
    for(const basis of bases) {
      const item=index.get(basis);
      need(item&&item.resolution!=='suppressed','missing-evidence','封存展册没有这项可发布证据',404);
      const key=item.document+'/'+item.revision;
      let source=cached.get(key);
      if(!source) {
        source=this.material(item.document,item.revision);
        cached.set(key,source);
      }
      packets.push(packet(source.doc,source.result,item,name,data.evidenceDigest));
    }
    return {edition:name,evidenceDigest:data.evidenceDigest,packets};
  }

  contradictions(name:string) {
    const data=this.load(name);
    return {edition:name,evidenceDigest:data.evidenceDigest,items:conflicts(data.evidence)};
  }

  compare(before:string,after:string) {
    const a=this.load(before),b=this.load(after);
    return {before,after,oldDigest:a.evidenceDigest,newDigest:b.evidenceDigest,
      ...editorialDelta(a.evidence,b.evidence)};
  }

  history(document:unknown,after:number,limit:number) {
    const id=key(document,'document');
    const rows=this.db.prepare('SELECT * FROM revisions WHERE document=? AND revision>? ORDER BY revision LIMIT ?')
      .all(id,after,limit+1) as unknown as VersionRow[];
    const page=rows.slice(0,limit);
    return {items:page.map(row=>{
      const doc=this.decodeVersion(row);
      return {id:doc.id,title:doc.title,revision:doc.revision,parent:doc.parent,
        lineage:doc.lineage,digest:row.fingerprint,analysis:row.analysis_digest};
    }),next:rows.length>limit?page.at(-1)!.revision:null};
  }

  close() {
    this.db.close();
  }
}
