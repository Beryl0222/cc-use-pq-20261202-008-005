import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { analyse } from '../src/analysis.js';
import { checkCorrespondence,parseLink } from '../src/bilingual.js';
import { document,registry } from '../src/input.js';
import { exhibitServer } from '../src/http.js';
import { Repository } from '../src/repository.js';
import { sampleRegistry } from '../src/default-registry.js';
import { era,failure,segment,source } from './support.js';

function catalog() {
  const base=structuredClone(sampleRegistry);
  base.predicates.find(p=>p.id==='restore')!.forms.push('repair','repaired');
  base.predicates.find(p=>p.id==='register')!.forms.push('registered');
  base.predicates.find(p=>p.id==='collect')!.forms.push('collected');
  base.people.find(p=>p.id==='AncientXu')!.labels.push({text:'Xu',years:{first:1440,last:1504}});
  return registry(base);
}

function open() {
  return new Repository(':memory:',catalog());
}

const zh='据说徐澄并未修复木函。他次年收藏了拓片。';
const en1='It is said that Xu did not repair the wooden case. He collected the rubbings the following year.';
const en2='It is said that Xu repaired the wooden case. He collected the rubbings the following year.';
const en3='Xu did not repair the wooden case. It is said he collected the rubbings the following year.';
const en4='Xu repaired the wooden case. He collected the rubbings the following year.';

const sentences:Record<string,[string,string]>={
  [en1]:['It is said that Xu did not repair the wooden case.','He collected the rubbings the following year.'],
  [en2]:['It is said that Xu repaired the wooden case.','He collected the rubbings the following year.'],
  [en3]:['Xu did not repair the wooden case.','It is said he collected the rubbings the following year.'],
  [en4]:['Xu repaired the wooden case.','He collected the rubbings the following year.'],
};

function linkRaw(revision:number,en:string) {
  const [first,second]=sentences[en];
  return {
    id:'L1',revision,parent:revision===1?null:revision-1,
    source:{document:'Draft',revision:1},
    target:{document:'Rendering',revision},
    alignments:[
      {id:'g1',source:[segment(zh,'据说徐澄并未修复木函。')],target:[segment(en,first)]},
      {id:'g2',source:[segment(zh,'他次年收藏了拓片。')],target:[segment(en,second)]},
    ],
    appellations:[{source:segment(zh,'徐澄'),target:segment(en,'Xu')}],
    supplements:[],
  };
}

function draft() {
  return source('Draft',zh,{world:'narration',anchor:era,narrator:'Fei'});
}

function findings(view:ReturnType<Repository['link']>,group:string) {
  return view.report.findings.filter(f=>f.group===group).map(f=>f.kind+':'+f.status).sort();
}

test('link keeps tone in place and stops the translation from becoming an independent witness',()=>{
  const desk=open();
  try {
    desk.putDocument(draft());
    desk.putDocument(source('Rendering',en1,{anchor:era}));
    assert.equal(desk.putLink(linkRaw(1,en1)).created,true);
    assert.equal(desk.putLink(linkRaw(1,en1)).created,false);
    failure(()=>desk.putLink({...linkRaw(1,en1),supplements:[{start:0,end:3}]}),'link-conflict');
    const view=desk.link('L1',1);
    assert.deepEqual(findings(view,'g1'),['hearsay:kept','negation:kept']);
    assert.deepEqual(findings(view,'g2'),[]);
    assert.deepEqual(view.report.unmatched.source,[]);
    assert.deepEqual(view.report.unmatched.target,[]);
    const negation=view.report.findings.find(f=>f.kind==='negation')!;
    assert.equal(negation.source[0].text,'并未');
    assert.equal(negation.target[0].text,'did not');
    const hearsay=view.report.findings.find(f=>f.kind==='hearsay')!;
    assert.equal(hearsay.source[0].text,'据说');
    assert.equal(hearsay.target[0].text,'It is said');
    const appellation=view.report.findings.find(f=>f.kind==='appellation')!;
    assert.equal(appellation.status,'paired');
    assert.equal(appellation.mention!.person,'AncientXu');
    assert.equal(appellation.target[0].text,'Xu');
    const basis=(id:string)=>view.report.groups.find(g=>g.id===id)!.basis;
    const r1={id:'R1',link:'L1',group:'g1',basis:basis('g1'),action:'accept' as const,note:'传闻与否定都在本句'};
    const r2={id:'R2',link:'L1',group:'g2',basis:basis('g2'),action:'accept' as const,note:'合译无误'};
    assert.equal(desk.putLinkReview(r1).created,true);
    assert.equal(desk.putLinkReview(r1).created,false);
    assert.equal(desk.putLinkReview(r2).created,true);
    failure(()=>desk.putLinkReview({...r1,basis:'0'.repeat(64)}),'stale-link-review');
    failure(()=>desk.putLinkReview({...r1,id:'R9',group:'g9'}),'missing-group');
    desk.putEdition({id:'E0',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}]});
    const before=desk.query('E0',{person:'AncientXu',verb:'restore'});
    assert.equal(before.total,2);
    assert.equal(before.lineageCount,2);
    assert.equal(desk.contradictions('E0').items.length,1);
    desk.putEdition({id:'E1',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}],
      links:[{id:'L1',revision:1}],translationReviews:['R1','R2']});
    const after=desk.query('E1',{person:'AncientXu',verb:'restore'});
    assert.equal(after.total,2);
    assert.equal(after.lineageCount,1);
    assert.deepEqual(desk.contradictions('E1').items,[]);
    assert.equal(desk.concordance('E1',{actor:'AncientXu',verb:'restore'}).independentSources,1);
    const all=desk.query('E1',{person:'AncientXu',verb:'restore',collapse:false});
    assert.ok(all.matches.every(m=>m.row.lineage==='Draft'));
    const translated=all.matches.find(m=>m.row.document==='Rendering')!;
    assert.equal(translated.row.translationOf,'Draft');
    const sealed=desk.bilingual('E1');
    assert.equal(sealed.links[0].reviews.length,2);
    assert.match(sealed.digest,/^[a-f0-9]{64}$/);
  } finally {desk.close();}
});

test('translator corrections retire only the reviews whose correspondence truly changed',()=>{
  const desk=open();
  try {
    desk.putDocument(draft());
    desk.putDocument(source('Rendering',en1,{anchor:era}));
    desk.putLink(linkRaw(1,en1));
    const first=desk.link('L1',1);
    const basis=(id:string)=>first.report.groups.find(g=>g.id===id)!.basis;
    desk.putLinkReview({id:'R1',link:'L1',group:'g1',basis:basis('g1'),action:'accept',note:'语气在本句'});
    desk.putLinkReview({id:'R2',link:'L1',group:'g2',basis:basis('g2'),action:'accept',note:'合译无误'});
    desk.putEdition({id:'E1',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}],
      links:[{id:'L1',revision:1}],translationReviews:['R1','R2']});
    desk.putDocument(source('Rendering',en2,{anchor:era,revision:2}));
    desk.putLink(linkRaw(2,en2));
    const v2=desk.link('L1',2);
    assert.deepEqual(v2.reviews.map(r=>r.id+':'+r.status),['R1:stale','R2:applies']);
    const lost=v2.report.findings.find(f=>f.group==='g1'&&f.kind==='negation')!;
    assert.equal(lost.status,'lost');
    assert.equal(lost.source[0].text,'并未');
    assert.deepEqual(lost.target,[]);
    failure(()=>desk.putEdition({id:'E2',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:2}],
      links:[{id:'L1',revision:2}],translationReviews:['R1','R2']}),'stale-link-review');
    desk.putEdition({id:'E2',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:2}],
      links:[{id:'L1',revision:2}],translationReviews:['R2']});
    const old=desk.bilingual('E1');
    assert.equal(old.links[0].revision,1);
    assert.ok(old.links[0].report.findings.some(f=>f.kind==='negation'&&f.status==='kept'));
    assert.equal(desk.replay('E1').verified,true);
    desk.putDocument(source('Rendering',en3,{anchor:era,revision:3}));
    desk.putLink(linkRaw(3,en3));
    const v3=desk.link('L1',3);
    const moved=v3.report.findings.find(f=>f.group==='g1'&&f.kind==='hearsay')!;
    assert.equal(moved.status,'moved');
    assert.equal(moved.toGroup,'g2');
    assert.equal(moved.source[0].text,'据说');
    assert.equal(moved.target[0].text,'It is said');
    const layer=v3.report.findings.find(f=>f.group==='g1'&&f.kind==='layer')!;
    assert.equal(layer.status,'moved');
    assert.equal(layer.toGroup,'g2');
    assert.equal(layer.speakers![0].person,'Fei');
    assert.ok(!v3.report.findings.some(f=>f.group==='g2'&&f.kind==='hearsay'&&f.status==='added'));
    desk.putDocument(source('Rendering',en4,{anchor:era,revision:4}));
    desk.putLink(linkRaw(4,en4));
    const v4=desk.link('L1',4);
    assert.deepEqual(findings(v4,'g1'),['hearsay:lost','layer:flattened','negation:lost']);
    assert.deepEqual(findings(v4,'g2'),[]);
    const flattened=v4.report.findings.find(f=>f.kind==='layer')!;
    assert.equal(flattened.speakers![0].person,'Fei');
    assert.equal(desk.linkHistory('L1',0,10).items.length,4);
    assert.equal(desk.linkHistory('L1',3,10).items[0].revision,4);
  } finally {desk.close();}
});

const vague='徐澄登记旧册。据说他收藏拓片。他亲自修复木函。馆内对此存疑。';
const note='Curator Xu registered the old albums and, it is said, collected rubbings he would never sell. He repaired the case himself. The work took a year. (Not in the catalogue.) See appendix.';

function vagueLink() {
  return {
    id:'L2',revision:1,parent:null,
    source:{document:'Vague',revision:1},
    target:{document:'Note',revision:1},
    alignments:[
      {id:'g1',source:[segment(vague,'徐澄登记旧册。'),segment(vague,'据说他收藏拓片。')],
        target:[segment(note,'Curator Xu registered the old albums and, it is said, collected rubbings he would never sell.')]},
      {id:'g2',source:[segment(vague,'他亲自修复木函。')],
        target:[segment(note,'He repaired the case himself.'),segment(note,'The work took a year.')]},
    ],
    appellations:[
      {source:segment(vague,'徐澄'),target:segment(note,'Curator Xu')},
      {source:segment(vague,'旧册'),target:segment(note,'old albums')},
    ],
    supplements:[segment(note,'(Not in the catalogue.)')],
  };
}

test('appellations, supplements, additions and unmatched ranges stay visible on both sides',()=>{
  const desk=open();
  try {
    desk.putDocument(source('Vague',vague));
    desk.putDocument(source('Note',note));
    desk.putLink(vagueLink());
    const view=desk.link('L2',1);
    assert.deepEqual(view.report.groups.map(g=>[g.source.length,g.target.length]),[[2,1],[1,2]]);
    assert.ok(view.report.findings.some(f=>f.kind==='hearsay'&&f.status==='kept'));
    const added=view.report.findings.filter(f=>f.status==='added').map(f=>f.kind).sort();
    assert.deepEqual(added,['hypothesis','negation']);
    const supplement=view.report.findings.find(f=>f.status==='supplement')!;
    assert.equal(supplement.kind,'negation');
    assert.equal(supplement.target[0].text,'Not');
    const appellations=view.report.findings.filter(f=>f.kind==='appellation');
    assert.equal(appellations[0].status,'unverified');
    assert.deepEqual(appellations[0].mention!.candidates,['AncientXu','ModernXu']);
    assert.equal(appellations[1].status,'no-source-mention');
    assert.deepEqual(view.report.unmatched.source.map(s=>s.text),['馆内对此存疑。']);
    assert.deepEqual(view.report.unmatched.target.map(s=>s.text),[' See appendix.']);
    desk.putEdition({id:'E3',documents:[{id:'Vague',revision:1},{id:'Note',revision:1}],
      links:[{id:'L2',revision:1}]});
    const sealed=desk.bilingual('E3');
    assert.equal(sealed.links[0].report.findings.length,view.report.findings.length);
    const found=desk.query('E3',{text:'sell',collapse:false});
    assert.ok(found.total>0);
    assert.ok(found.matches.every(m=>m.row.lineage==='Vague'));
    assert.equal(found.matches[0].row.translationOf,'Vague');
    const hits=desk.linkSearch('L2',1,{phrase:'Not'});
    assert.equal(hits.target.total,1);
    assert.deepEqual(hits.target.hits[0].groups,[]);
    const zhHits=desk.linkSearch('L2',1,{phrase:'修复'});
    assert.deepEqual(zhHits.source.hits[0].groups,['g2']);
    failure(()=>desk.linkSearch('L2',1,{phrase:'  '}),'invalid-text');
  } finally {desk.close();}
});

test('link coordinates, overlap rules, edition scope and bundle import are validated atomically',()=>{
  const desk=open();
  try {
    desk.putDocument(draft());
    desk.putDocument(source('Rendering',en1,{anchor:era}));
    const base=linkRaw(1,en1);
    failure(()=>desk.putLink({...base,id:'LB',alignments:[
      {id:'g1',source:[{start:0,end:500}],target:[segment(en1,'It is said')]}]}),'invalid-offset');
    failure(()=>desk.putLink({...base,id:'LB',alignments:[
      {id:'g1',source:[segment(zh,'据说徐澄并未修复木函。')],target:[segment(en1,'It is said that Xu did not repair the wooden case.')]},
      {id:'g2',source:[segment(zh,'徐澄并未修复木函。')],target:[segment(en1,'He collected the rubbings the following year.')]},
    ]}),'invalid-alignment');
    failure(()=>desk.putLink({...base,id:'LB',supplements:[segment(en1,'did not')]}),'supplement-overlap');
    failure(()=>desk.putLink({...base,id:'L9',revision:2,parent:1}),'missing-parent');
    failure(()=>desk.putLink({...base,source:{document:'Draft',revision:1},target:{document:'Draft',revision:1}}),'invalid-link');
    desk.putLink(base);
    desk.putDocument(source('Other','徐澄收藏拓片。',{anchor:era}));
    desk.putLink({id:'L8',revision:1,parent:null,source:{document:'Other',revision:1},
      target:{document:'Rendering',revision:1},
      alignments:[{id:'g1',source:[segment('徐澄收藏拓片。','徐澄收藏拓片。')],
        target:[segment(en1,'He collected the rubbings the following year.')]}],
      appellations:[],supplements:[]});
    failure(()=>desk.putEdition({id:'E8',documents:[{id:'Draft',revision:1},{id:'Other',revision:1},{id:'Rendering',revision:1}],
      links:[{id:'L1',revision:1},{id:'L8',revision:1}]}),'link-overlap');
    failure(()=>desk.putEdition({id:'E9',documents:[{id:'Draft',revision:1}],
      links:[{id:'L1',revision:1}]}),'link-scope');
    const other=desk.link('L8',1);
    desk.putLinkReview({id:'R8',link:'L8',group:'g1',basis:other.report.groups[0].basis,action:'flag',note:'待核'});
    failure(()=>desk.putEdition({id:'EA',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}],
      links:[{id:'L1',revision:1}],translationReviews:['R8']}),'review-scope');
    const view=desk.link('L1',1);
    const g1=view.report.groups.find(g=>g.id==='g1')!;
    desk.putLinkReview({id:'R1',link:'L1',group:'g1',basis:g1.basis,action:'accept',note:'一'});
    desk.putLinkReview({id:'R1B',link:'L1',group:'g1',basis:g1.basis,action:'flag',note:'二'});
    failure(()=>desk.putEdition({id:'EB',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}],
      links:[{id:'L1',revision:1}],translationReviews:['R1','R1B']}),'review-conflict');
    const bundleZh=source('BundleZh','据说徐澄并未修复木函。',{world:'tradition',anchor:era});
    const bundleEn=source('BundleEn','It is said that Xu did not repair the case.',{anchor:era});
    const bundleLink={id:'BL',revision:1,parent:null,
      source:{document:'BundleZh',revision:1},target:{document:'BundleEn',revision:1},
      alignments:[{id:'g1',source:[segment(bundleZh.text,bundleZh.text)],target:[segment(bundleEn.text,bundleEn.text)]}],
      appellations:[],supplements:[]};
    const cat=catalog();
    const zhDoc=document(bundleZh,cat);
    const report=checkCorrespondence(parseLink(bundleLink),zhDoc,analyse(zhDoc,cat),document(bundleEn,cat));
    const bundleReview={id:'BR1',link:'BL',group:'g1',basis:report.groups[0].basis,action:'accept',note:'导入前核对'};
    const bundle={id:'Bundle',documents:[bundleZh,bundleEn],links:[bundleLink],
      translationReviews:[bundleReview],
      edition:{id:'BundleEdition',documents:[{id:'BundleZh',revision:1},{id:'BundleEn',revision:1}],
        links:[{id:'BL',revision:1}],translationReviews:['BR1']}};
    const imported=desk.import(bundle);
    assert.equal(imported.created,true);
    assert.equal(imported.links.length,1);
    const again=desk.import(bundle);
    assert.equal(again.created,false);
    assert.equal(again.evidenceDigest,imported.evidenceDigest);
    assert.equal(desk.bilingual('BundleEdition').links[0].reviews[0].id,'BR1');
    assert.equal(desk.replay('BundleEdition').verified,true);
  } finally {desk.close();}
});

test('HTTP exposes links, translation reviews, bilingual editions and phrase search',async t=>{
  const desk=open();
  const server=exhibitServer(desk);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    const done=once(server,'close');
    server.close();
    await done;
    desk.close();
  });
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const get=(path:string)=>fetch(base+path);
  const post=(path:string,payload:unknown)=>fetch(base+path,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  assert.equal((await post('/documents',draft())).status,201);
  assert.equal((await post('/documents',source('Rendering',en1,{anchor:era}))).status,201);
  assert.equal((await post('/links',linkRaw(1,en1))).status,201);
  assert.equal((await post('/links',linkRaw(1,en1))).status,200);
  const view=await (await get('/links/L1/1')).json() as ReturnType<Repository['link']>;
  assert.equal(view.reviews.length,0);
  const basis=view.report.groups.find(g=>g.id==='g1')!.basis;
  const review={id:'HR1',link:'L1',group:'g1',basis,action:'flag',note:'请译者确认'};
  assert.equal((await post('/translation-reviews',review)).status,201);
  assert.equal((await post('/translation-reviews',review)).status,200);
  const manifest={id:'HE',documents:[{id:'Draft',revision:1},{id:'Rendering',revision:1}],
    links:[{id:'L1',revision:1}],translationReviews:['HR1']};
  assert.equal((await post('/editions',manifest)).status,201);
  const bilingual=await (await get('/editions/HE/bilingual')).json() as ReturnType<Repository['bilingual']>;
  assert.equal(bilingual.links[0].reviews[0].action,'flag');
  assert.ok(bilingual.links[0].report.findings.some(f=>f.kind==='hearsay'&&f.status==='kept'));
  const found=await (await post('/links/L1/1/search',{phrase:'did not'})).json() as ReturnType<Repository['linkSearch']>;
  assert.equal(found.target.total,1);
  assert.deepEqual(found.target.hits[0].groups,['g1']);
  assert.equal((await get('/links/L1')).status,200);
  assert.equal((await get('/links/Missing/1')).status,404);
  assert.equal((await get('/links')).status,405);
  assert.equal((await get('/editions/HE/bilingual')).status,200);
});
