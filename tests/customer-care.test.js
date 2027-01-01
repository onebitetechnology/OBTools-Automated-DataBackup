const test = require('node:test');
const assert = require('node:assert/strict');
const {createCustomerCare, contactsFor} = require('../customer-care');
test('malformed phone numbers fall back to support',()=>{
  for(const phone of ['1......','(1) 2-3','1234567890123456']) assert.equal(contactsFor({phone}).phone,'587-290-0200');
  assert.equal(contactsFor({phone:'+1 (403) 555-0132'}).phone,'+1 (403) 555-0132');
});

test('invalid recipients and ambiguous or unsafe links cannot launch', () => {
  for (const email of ['a@b.ca\r\nBcc:user@evil.ca','a@b.ca?cc=b','a%0a@b.ca','a@b.ca,b@c.ca','..@bad.ca','user@-bad.ca']) {
    assert.equal(contactsFor({email}).email,'info@onebitetechnology.ca');
  }
  for (const contactUrl of ['file:///x','javascript:alert(1)','http://a.ca','https://a.ca@evil.ca','https://a.ca\\@evil.ca','https://a.ca/%0a','https://a.ca\n.evil.ca','https:///evil.ca']) {
    assert.equal(contactsFor({contactUrl}).contactUrl,'https://www.onebitetechnology.ca/contact-us');
  }
  assert.equal(contactsFor({contactUrl:'www.example.ca/contact'}).contactUrl,'https://www.example.ca/contact');
});

function fixture() {
  const support = {email:'team+care@example.ca',name:'SECRET',contactUrl:'www.example.ca/help'};
  const opened = [];
  const care = createCustomerCare({readSupport:()=>support, openExternal:url=>opened.push(url), hasMail:()=>true});
  return {support, opened, ...care};
}

test('overdue support preview does not disclose incident metadata or launch contact',()=>{
  const f=fixture();
  const p=f.prepareSupport({health:{overdueIncident:{reason:'SECRET',dueAt:'SECRET'},issues:['offline']}});
  assert.doesNotMatch(p.subject+p.body,/SECRET/);
  f.cancelSupport(p.id);
  assert.deepEqual(f.opened,[]);
});

test('only reconstructed fields enter the exact, single-use draft', async () => {
  const f = fixture();
  const p = f.prepareSupport({version:'1.2.3-beta.1', windows:'10.0.19045', drive:'connected', freeBytes:2147483648,
    health:{lastSuccessAt:'2026-09-12T14:00:00.000Z', issues:['late','access','SECRET'], enabled:true, schedule:{frequency:'daily'}},
    attempt:{failureCode:'access', message:'SECRET C:\\Users\\Alex', warnings:['SECRET']}});
  for (const field of ['1.2.3-beta.1','10.0.19045','2026-09-12','access','connected','2 GiB','daily','late']) assert.ok(p.body.includes(field),field);
  assert.doesNotMatch(p.subject+p.body,/SECRET|Alex/);
  assert.deepEqual(f.opened,[]);
  assert.equal(await f.openDraft(p.id),true);
  assert.equal(await f.openDraft(p.id),false);
  assert.equal(f.opened.length,1);
  const url = new URL(f.opened[0]);
  assert.equal(url.pathname,'team+care@example.ca');
  assert.deepEqual([...url.searchParams],[['subject',p.subject],['body',p.body]]);
});

test('cancel, changed contact, forged ID and missing mail never launch', async () => {
  const f = fixture();
  const p = f.prepareSupport({version:'SECRET',windows:'SECRET',drive:'SECRET',attempt:{failureCode:'SECRET'},health:{lastSuccessAt:'SECRET',issues:['SECRET']}});
  assert.doesNotMatch(p.body,/SECRET/);
  assert.equal(await f.openDraft({id:p.id}),false);
  f.cancelSupport(p.id);
  assert.equal(await f.openDraft(p.id),false);
  const next = f.prepareSupport();
  f.support.email = 'changed@example.ca';
  assert.equal(await f.openDraft(next.id),false);
  assert.equal(await f.openContact(next.id),false);
  for (const hasMail of [()=>false,()=>{throw Error('SECRET');}]) {
    const care = createCustomerCare({readSupport:()=>({}),hasMail,openExternal:url=>f.opened.push(url)});
    assert.equal(await care.openDraft(care.prepareSupport().id),false);
  }
  assert.deepEqual(f.opened,[]);
  assert.equal(await f.openContact(f.prepareSupport().id),true);
  assert.deepEqual(f.opened,['https://www.example.ca/help']);
});

test('mail launch rejection consumes approval and never tries a browser fallback',async()=>{
  const urls=[];
  const care=createCustomerCare({readSupport:()=>({}),hasMail:()=>true,openExternal:async url=>{
    urls.push(url);
    throw Error('SECRET');
  }});
  const p=care.prepareSupport();
  p.contacts.email='tampered@example.ca';
  p.body='SECRET';
  assert.equal(await care.openDraft(p.id),false);
  assert.equal(await care.openDraft(p.id),false);
  assert.equal(urls.length,1);
  assert.match(urls[0],/^mailto:info@/);
  assert.doesNotMatch(urls[0],/SECRET/);
});
