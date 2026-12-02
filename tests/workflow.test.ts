import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Repository } from '../src/repository.js';
import { verifyPacket } from '../src/packets.js';
import { digest } from '../src/evidence.js';
import { catalog,era,failure,imported,material,open,segment,source } from './support.js';

test('independent source groups separate disagreement from repetitions and modern voices',()=>{
  const desk=open();
  try {
    const prepared=imported(desk);
    assert.match(prepared.evidenceDigest,/^[a-f0-9]{64}$/);
    const conflicts=desk.contradictions('Exhibit');
    assert.equal(conflicts.items.length,1);
    const conflict=conflicts.items[0];
    assert.equal(conflict.group,'AncientXu/restore');
    assert.deepEqual([conflict.first,conflict.last],[1474,1474]);
    assert.deepEqual(conflict.affirmingLineages,['Archive']);
    assert.deepEqual(conflict.denyingLineages,['Independent']);
    assert.equal(conflict.witnesses.length,3);
    assert.ok(conflict.witnesses.some(x=>x.document==='Copy'));
    const common=desk.query('Exhibit',{verb:'restore'});
    assert.equal(common.total,4);
    assert.equal(common.lineageCount,2);
    assert.equal(common.matches.length,2);
    assert.deepEqual(common.facets.voice,{narration:3,visitor:1});
    const historical=desk.concordance('Exhibit',{actor:'AncientXu',verb:'restore',style:'historical'});
    assert.equal(historical.matched,3);
    assert.equal(historical.independentSources,2);
    assert.equal(historical.lineages[0].count,2);
    const years=desk.timeline('Exhibit','AncientXu','restore',1473,1476);
    assert.deepEqual(years.timeline,[{year:1474,affirming:['Archive'],
      denying:['Independent'],uncommitted:[],disagreement:true}]);
    failure(()=>desk.timeline('Exhibit','AncientXu','restore',1400,1800),'invalid-timeline');
  } finally {desk.close();}
});

test('canonical phrase matching returns exact original spelling and excludes unrelated filters',()=>{
  const desk=open();
  try {
    imported(desk);
    const result=desk.query('Exhibit',{text:'木函',quotedPhrase:'1474年徐馆员',
      person:'AncientXu',verb:'restore',years:era,collapse:false});
    assert.equal(result.total,1);
    const match=result.matches[0];
    assert.equal(match.row.document,'Copy');
    assert.ok(match.score>0);
    assert.ok(match.terms.includes('木函'));
    const raw=desk.document('Copy',1).document.text;
    const {start,end}=match.highlights[0];
    assert.equal(raw.slice(start,end),'１４７４年徐馆员');
    assert.equal(result.evidenceDigest,desk.edition('Exhibit').evidenceDigest);
    const no=desk.query('Exhibit',{quotedPhrase:'未修复',positions:['affirmed']});
    assert.equal(no.total,0);
    const visited=desk.query('Exhibit',{verb:'restore',voices:['visitor']});
    assert.equal(visited.total,1);
    assert.equal(visited.matches[0].row.person,'Lin');
    failure(()=>desk.query('Exhibit',{limit:0}),'invalid-integer');
    failure(()=>desk.query('Exhibit',{text:'？🌫️'}),'empty-search');
  } finally {desk.close();}
});

test('reviews bind exact evidence; later documents do not rewrite sealed editions',()=>{
  const desk=open();
  try {
    const base=source('NoDate','徐澄登记馆中留存的木函札记。');
    desk.putDocument(base);
    const one=desk.document('NoDate',1).evidence[0];
    assert.equal(one.person,null);
    const input={id:'ReadA',document:'NoDate',revision:1,statement:one.statement.id,
      basis:one.basis,action:'resolve',person:'AncientXu',note:'依据编校登记意见'};
    failure(()=>desk.putReview({...input,basis:'0'.repeat(64)}),'stale-evidence');
    failure(()=>desk.putReview({...input,person:'Fei'}),'invalid-resolution');
    assert.equal(desk.putReview(input).created,true);
    assert.equal(desk.putReview(input).created,false);
    const original={id:'Earlier',documents:[{id:'NoDate',revision:1}],reviews:['ReadA']};
    const initial=desk.putEdition(original);
    assert.equal(desk.query('Earlier',{person:'AncientXu'}).total,1);
    assert.equal(desk.putEdition(original).created,false);
    failure(()=>desk.putEdition({...original,reviews:[]}),'edition-conflict');
    const second=source('NoDate','1480年徐澄未登记馆中留存的木函札记。',{revision:2,anchor:era});
    desk.putDocument(second);
    failure(()=>desk.putEdition({id:'Wrong',documents:[{id:'NoDate',revision:2}],reviews:['ReadA']}),'review-scope');
    desk.putEdition({id:'Later',documents:[{id:'NoDate',revision:2}]});
    assert.equal(desk.replay('Earlier').evidenceDigest,initial.evidenceDigest);
    assert.equal(desk.document('NoDate',1).document.text,base.text);
    const delta=desk.compare('Earlier','Later');
    assert.equal(delta.changed.length,1);
    assert.deepEqual(delta.changed[0].changes,['interpretation','wording','review','coordinates']);
    assert.equal(delta.changed[0].after.position,'negated');
    const continuation=desk.history('NoDate',0,1);
    assert.equal(continuation.next,1);
    assert.deepEqual(desk.history('NoDate',1,1).items.map(x=>x.revision),[2]);
    const suppressed={...input,id:'Suppress',action:'suppress',person:undefined};
    desk.putReview(suppressed);
    failure(()=>desk.putEdition({id:'DuplicateReview',documents:original.documents,reviews:['ReadA','Suppress']}),'review-conflict');
    desk.putEdition({id:'Hidden',documents:original.documents,reviews:['Suppress']});
    assert.equal(desk.query('Hidden',{}).total,0);
    failure(()=>desk.packets('Hidden',{bases:[one.basis]}),'missing-evidence');
  } finally {desk.close();}
});

test('packet round trip preserves quote chain, line coordinates and full source fragments',()=>{
  const desk=open();
  try {
    const {a,raw}=material();
    const edition=imported(desk);
    const candidate=desk.document(a.id,1).evidence.find(e=>e.statement.scope.includes('/')&&e.statement.voice==='documented')!;
    const received=desk.packets('Exhibit',{bases:[candidate.basis]});
    assert.equal(received.evidenceDigest,edition.evidenceDigest);
    const part=received.packets[0];
    assert.equal(part.evidence.value,'吾未登记卷册');
    assert.equal(part.trigger.value,'登记');
    assert.equal(part.subject?.value,'吾');
    assert.deepEqual(part.provenance.map(item=>item.voice),['narration','documented']);
    assert.equal(raw.slice(part.evidence.start,part.evidence.end),part.evidence.value);
    assert.equal(part.evidence.from.column,part.evidence.start+1);
    assert.equal(verifyPacket(part).valid,true);
    const tampered=structuredClone(part);
    tampered.evidence.value=tampered.evidence.value.replace('卷','纸');
    assert.equal(verifyPacket(tampered).checksumMatches,false);
    assert.equal(verifyPacket(tampered).offsetsMatch,false);
    const {fingerprint:_,...body}=tampered;
    assert.equal(verifyPacket({...body,fingerprint:digest(body)}).valid,false);
    failure(()=>desk.packets('Exhibit',{bases:[candidate.basis,candidate.basis]}),'duplicate-basis');
  } finally {desk.close();}
});

test('bundled import is atomic, deterministic across order, and binds previous results',()=>{
  const desk=open();
  try {
    const original=source('Trial','徐澄修复卷册。',{anchor:era});
    const next=source('Trial','徐澄修复卷册。徐澄收藏山卷。',{anchor:era,revision:2});
    const bad={id:'Batch',documents:[next,original],reviews:[],
      edition:{id:'Compiled',documents:[{id:'Trial',revision:3}]}};
    failure(()=>desk.import(bad),'missing-document');
    failure(()=>desk.document('Trial',1),'missing-document');
    const good={...bad,edition:{id:'Compiled',documents:[{id:'Trial',revision:2}]}};
    const result=desk.import(good);
    assert.equal(result.created,true);
    assert.equal(result.evidence,2);
    assert.deepEqual(result.documents.map(row=>[row.revision,row.selected,row.counts.all]),[[1,false,0],[2,true,2]]);
    const repeat=desk.import({...good,documents:[original,next]});
    assert.equal(repeat.created,false);
    assert.equal(repeat.evidenceDigest,result.evidenceDigest);
    failure(()=>desk.import({...good,edition:{id:'Different',documents:good.edition.documents}}),'import-conflict');
    failure(()=>desk.import({...good,id:'Other',documents:[original,original]}),'duplicate-version');
  } finally {desk.close();}
});

test('manual span benchmark distinguishes extraction, speaker ambiguity and interpretation',()=>{
  const desk=open();
  try {
    const raw='1474年徐馆员登记文札。徐澄提到旧存本。无名人修复板。';
    desk.putDocument(source('Marked',raw));
    desk.putDocument(source('Outside','1474年徐澄未登记文札。',{anchor:era}));
    desk.putEdition({id:'Reviewed',documents:[{id:'Marked',revision:1},{id:'Outside',revision:1}]});
    const mark={id:'Good',document:'Marked',revision:1,trigger:segment(raw,'登记'),
      verb:'register',voice:'narration',position:'negated',person:'AncientXu',years:era};
    const missing={...mark,id:'Missed',trigger:segment(raw,'提到'),verb:'collect',position:'affirmed'};
    const data={documents:[{id:'Marked',revision:1}],marks:[mark,missing]};
    const report=desk.quality('Reviewed',data);
    assert.equal(report.detection.precision.numerator,1);
    assert.equal(report.detection.precision.denominator,1);
    assert.equal(report.detection.recall.fraction,0.5);
    assert.equal(report.detection.allAttributes.fraction,0);
    assert.deepEqual(report.mismatches[0].fields,['position']);
    assert.equal(report.missed[0].id,'Missed');
    assert.equal(report.uncommitted.length,1);
    assert.equal(report.uncommitted[0].verb,'restore');
    const measured=desk.quality('Reviewed',{...data,unresolved:'count'});
    assert.equal(measured.detection.precision.fraction,0.5);
    assert.deepEqual(measured.uncommitted,[]);
    failure(()=>desk.quality('Reviewed',{...data,marks:[mark,{...mark,id:'Duplicate'}]}),'conflicting-reference');
  } finally {desk.close();}
});

test('triage keeps stable pagination and never reuses a cursor against another edition or filter',()=>{
  const desk=open();
  try {
    const text='徐澄收藏拓片。有人说：“我登记札记。远行';
    desk.putDocument(source('Issues',text));
    const refs=[{id:'Issues',revision:1}];
    desk.putEdition({id:'IssuesA',documents:refs});
    desk.putEdition({id:'IssuesB',documents:refs});
    const first=desk.triage('IssuesA',{limit:1});
    assert.equal(first.total,3);
    assert.ok(first.items[0].reason.includes('ambiguous-person'));
    assert.ok(first.next);
    const second=desk.triage('IssuesA',{limit:2,cursor:first.next});
    assert.equal(second.items.length,2);
    assert.equal(second.next,null);
    assert.ok(second.items.every(x=>x.basis!==first.items[0].basis));
    failure(()=>desk.triage('IssuesB',{cursor:first.next}),'stale-cursor');
    failure(()=>desk.triage('IssuesA',{reason:'unknown-date',cursor:first.next}),'stale-cursor');
  } finally {desk.close();}
});

test('two SQLite handles and reopened corpus verify archived sources and reject corruption',t=>{
  const folder=mkdtempSync(join(tmpdir(),'exhibit-voice-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const path=join(folder,'archive.sqlite');
  const first=new Repository(path,catalog());
  const second=new Repository(path,catalog());
  const original=source('Stored','1474年徐澄登记古籍。',{anchor:era});
  let evidenceDigest:string;
  try {
    assert.equal(first.putDocument(original).created,true);
    assert.equal(second.putDocument(original).created,false);
    failure(()=>second.putDocument({...original,title:'改稿'}),'material-conflict');
    const result=second.putEdition({id:'Frozen',documents:[{id:'Stored',revision:1}]});
    evidenceDigest=result.evidenceDigest;
  } finally {first.close();second.close();}
  const again=new Repository(path,catalog());
  const raw=new DatabaseSync(path);
  try {
    assert.equal(again.replay('Frozen').evidenceDigest,evidenceDigest);
    failure(()=>new Repository(path,{...catalog(),id:'Foreign'}),'registry-mismatch');
    raw.prepare('UPDATE editions SET evidence=? WHERE id=?').run('[]','Frozen');
    failure(()=>again.query('Frozen',{}),'integrity-error');
    raw.prepare('UPDATE revisions SET analysis_digest=? WHERE document=?').run('bad','Stored');
    failure(()=>again.document('Stored',1),'integrity-error');
  } finally {raw.close();again.close();}
});

test('an editor window exposes clipped highlights while retaining exact scope and trigger ranges',()=>{
  const desk=open();
  try {
    const {a,raw}=material();
    desk.putDocument(a);
    const start=raw.indexOf('登记');
    const answer=desk.window('Archive',1,{start:start+1,end:start+3});
    assert.equal(answer.text,raw.slice(start+1,start+3));
    assert.equal(answer.statements[0].triggerInWindow,false);
    assert.equal(answer.statements[0].trigger.start,start);
    assert.equal(answer.statements[0].complete,false);
    assert.deepEqual(answer.scopes.map(item=>item.voice),['narration','documented']);
    assert.ok(answer.scopes.every(item=>item.clipped.start===start+1));
    assert.match(answer.digest,/^[a-f0-9]{64}$/);
    failure(()=>desk.window('Archive',1,{start:1,end:5}),'invalid-offset');
    const audit=desk.audit('Archive',1);
    assert.equal(audit.items[0].parsedQuotes,3);
    assert.deepEqual(audit.items[0].malformedQuotes,[]);
    assert.equal(audit.items[0].statementCount,5);
  } finally {desk.close();}
});
