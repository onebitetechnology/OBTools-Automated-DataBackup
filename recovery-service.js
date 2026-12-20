'use strict';
const {randomUUID} = require('crypto');
const path = require('path').win32;

const SESSION = 15 * 60000;
const REVIEW = 5 * 60000;
const fail = code => ({ok:false, code});
const invalid = fail('invalid');
const count = n => Number.isSafeInteger(n) && n >= 0;
const fields = (p, names) => p && Object.getPrototypeOf(p) === Object.prototype &&
  Object.keys(p).every(k => names.includes(k));
const issues = list => list.slice(0, 205).map(item => item.slice(0, 1024));
const scope = ['sessionId','pcId','mode'];
const rules = {
  list: [...scope,'query','parentId','cursor'],
  review: [...scope,'entryIds','allLatest','destinationMode'],
  run: ['reviewId','allowPartial'], cancel: ['sessionId'], open: ['resultId']
};

function sameContext(a,b) {
  return !!a?.configPath && !!a.identityPath && a.configPath === b?.configPath && a.identityPath === b.identityPath;
}

function relativeName(name) {
  return typeof name === 'string' && !/[\x00-\x1f<>:"/|?*]/.test(name) &&
    name.split('\\').every(part=>part.length && part.length <= 255 && !/[. ]$/.test(part));
}

function originalPreview({plan,summary},request) {
  const {outputFolder,destinations,fileCount} = summary;
  const selection = plan?.selection;
  if (plan?.destinationMode !== 'original' || summary.destinationMode !== 'original' ||
      !sameContext(plan.originalContext,request.originalContext) || plan.driveRoot !== request.driveRoot ||
      !plan.review || selection?.computerId !== request.computerId || selection.group !== request.group ||
      selection.all !== false || !Array.isArray(selection.keys) || selection.keys.length !== request.keys.length ||
      selection.keys.some((key,i)=>key !== request.keys[i]) ||
      plan.targetParent !== outputFolder || !/^[a-z]:\\/i.test(outputFolder) ||
      (outputFolder.length > 3 && !relativeName(outputFolder.slice(3))) ||
      summary.destinationsTruncated !== false || !Array.isArray(destinations) ||
      destinations.length > 100 || destinations.length < fileCount || (summary.canRun && !destinations.length)) return null;
  const names = [];
  let chars = 0;
  for (const {requested,actual,createdUtc,localLabel} of destinations) {
    if (!relativeName(requested) || !relativeName(actual) || path.dirname(requested) !== path.dirname(actual)) return null;
    chars += requested.length + actual.length;
    if (chars > 32768) return null;
    const name = {requested,actual};
    for (const [key,value] of Object.entries({createdUtc,localLabel})) {
      if (value == null) continue;
      if (typeof value !== 'string' || value.length > 64) return null;
      name[key] = value;
    }
    names.push(name);
  }
  return names;
}

function workerFailure(error) {
  if (/^Choose a local folder outside/.test(error)) return fail('sync');
  if (/^Choose (a folder on another|a local folder|another local|an NTFS)/.test(error)) return fail('destination');
  if (/^(Backup |Drive |Refresh |The selection )/.test(error)) return fail('changed');
  if (/^There are no/.test(error)) return fail('empty');
  if (/^Conflicting /.test(error)) return fail('conflict');
  return fail('unavailable');
}

function createRecoveryService(ports) {
  const sessions = new Map();
  const now = () => ports.now ? ports.now() : Date.now();
  const invalidate = sender => sessions.delete(sender);
  let copying = false;

  async function invoke(sender, method, p) {
    const choosing = method === 'choose';
    if (choosing ? p !== undefined : !Object.hasOwn(rules,method) || !fields(p,rules[method])) return invalid;
    let s = sessions.get(sender);
    if (s?.copying) return fail('busy');
    if (choosing) {
      s = {sessionId:randomUUID(), pcs:new Map(), entries:new Map(), ids:new Map(), revision:0};
      sessions.set(sender,s);
    } else {
      if (!s || (!s.pending && now()-s.used >= SESSION)) {
        invalidate(sender);
        return fail('expired');
      }
      if (!['run','open'].includes(method) && p.sessionId !== s.sessionId) return invalid;
      if (method === 'cancel') {
        invalidate(sender);
        return {ok:true};
      }
    }

    const revision = s.revision + 1;
    const current = () => sessions.get(sender) === s && revision === s.revision;
    let action;
    if (choosing) {
      action = async () => {
        const driveRoot = await ports.pick(true);
        if (!driveRoot) return {ok:false,canceled:true};
        if (!/^[a-z]:\\$/i.test(driveRoot)) return fail('drive');
        const reply = await ports.worker({action:'discover',driveRoot});
        if (reply.error) return workerFailure(reply.error);
        const pcs = reply.pcs.map(({computerId,authorityDigest,name,state,localLabel,createdUtc,issues:list})=>{
          const pcId = randomUUID();
          if (state === 'ready') s.pcs.set(pcId,{computerId,authorityDigest,driveRoot,volumeId:reply.volumeId});
          return {pcId,name,state,localLabel,createdUtc,issues:issues(list)};
        });
        return {ok:true,sessionId:s.sessionId,pcs};
      };
    } else if (method === 'open') {
      const result = s.result;
      if (!result || result.resultId !== p.resultId) return invalid;
      action = async () => {
        if (await ports.identify(result.folder) !== result.identity || !current()) return fail('changed');
        await ports.open(result.folder);
        return {ok:true};
      };
    } else if (method === 'run') {
      const r = s.review;
      if (!r || r.reviewId !== p.reviewId || typeof p.allowPartial !== 'boolean' ||
          (r.partial && !p.allowPartial)) return invalid;
      action = async () => {
        if (now()-r.created >= REVIEW) return fail('expired');
        // The worker rebuilds the plan from disk and verifies the binding before copying.
        if (r.original && !sameContext(r.plan.originalContext,ports.originalContext())) return fail('changed');
        copying = s.copying = true;
        try {
          const out = await ports.worker({action:'run',plan:r.plan,allowPartial:p.allowPartial}, progress=>{
            const {processed,total,verified,failed} = progress;
            if (current() && [processed,total,verified,failed].every(count))
              ports.progress(sender,{reviewId:r.reviewId,processed,total,verified,failed});
          });
          if (out.error) return workerFailure(out.error);
          const {status,verified,skipped,failed,outputFolder} = out;
          if (outputFolder !== r.folder || ![verified,skipped,failed].every(count) ||
              !['complete','incomplete','failed'].includes(status) || skipped !== r.skipped ||
              (status === 'complete' && (skipped || failed || verified !== r.fileCount))) return fail('interrupted');
          let resultId = null;
          try {
            const identity = await ports.identify(outputFolder);
            if (typeof identity === 'string' && identity && identity === out.outputIdentity) {
              resultId = randomUUID();
              s.result = {identity,folder:outputFolder,resultId};
            }
          } catch { /* Keep the counts even when the drive is no longer available. */ }
          // The worker prefixes diagnostics with the same omissions bound to this review.
          const details = r.original ? [...r.omissions,...issues(out.issues.slice(skipped))] : issues(out.issues);
          return {ok:true,status,verified,skipped,failed,outputFolder,resultId,issues:details};
        } finally { copying = s.copying = false; }
      };
    } else {
      const pc = s.pcs.get(p.pcId);
      if (!pc || !['latest','newPC','history'].includes(p.mode)) return invalid;
      const group = p.mode === 'history' ? 'history' : 'latest';
      const sameScope = s.pc === pc && s.mode === p.mode;
      if (method === 'list') {
        const {parentId=null,query='',cursor=null} = p;
        const parent = sameScope && s.entries.get(parentId);
        if (typeof query !== 'string' || query.length > 256 || /[\x00-\x1f]/.test(query) ||
            (parentId !== null && !parent?.navigable)) return invalid;
        const page = s.page;
        if (cursor !== null && (!sameScope || !page || page.cursor !== cursor ||
            page.parentId !== parentId || page.query !== query)) return invalid;
        s.page = null;
        action = async () => {
          const reply = await ports.worker({...pc,action:'list',group,source:parent?.source,
            folder:parent?.relativePath,search:query,cursor:cursor ? page.offset : 0});
          if (!current()) return invalid;
          if (reply.error) return workerFailure(reply.error);
          if (reply.rows.length > 100) return fail('unavailable');
          const rows = reply.rows.map(({key,source,relativePath,kind,version,size,available,createdUtc,localLabel})=>{
            const entryId = s.ids.get(key) || randomUUID();
            const navigable = kind === 'directory' && (group === 'latest' || !relativePath);
            const selectable = available === true && !(group === 'history' && !relativePath);
            s.ids.set(key,entryId);
            s.entries.set(entryId,{key,source,relativePath,navigable,selectable});
            return {entryId,source,relativePath,kind,version,size,available,createdUtc,localLabel,navigable,selectable};
          });
          if (count(reply.nextCursor)) s.page = {cursor:randomUUID(),offset:reply.nextCursor,parentId,query};
          return {ok:true,rows,cursor:s.page?.cursor ?? null};
        };
      } else {
        const {entryIds,allLatest,destinationMode='separate'} = p;
        const original = destinationMode === 'original';
        if (original ? p.mode === 'newPC' || allLatest : destinationMode !== 'separate') return invalid;
        if (typeof allLatest !== 'boolean' || !Array.isArray(entryIds) || entryIds.length > 1000 ||
            new Set(entryIds).size !== entryIds.length ||
            (allLatest ? group !== 'latest' || entryIds.length : !sameScope || !entryIds.length) ||
            entryIds.some(id=>!s.entries.get(id)?.selectable)) return invalid;
        const keys = entryIds.map(id=>s.entries.get(id).key);
        action = async () => {
          const request = {...pc,action:'plan',group,keys,all:allLatest};
          if (original) {
            request.originalContext = ports.originalContext();
          } else {
            request.targetParent = await ports.pick(false);
            if (!request.targetParent) return {ok:false,canceled:true};
            if (!current() || !/^[a-z]:\\/i.test(request.targetParent)) return fail('destination');
          }
          const reply = await ports.worker(request);
          if (!current()) return invalid;
          if (reply.error) return workerFailure(reply.error);
          const {outputFolder,fileCount,bytes,freeBytes,skipped,partialHistory,canRun} = reply.summary;
          if (![fileCount,bytes,freeBytes,skipped].every(count) || typeof outputFolder !== 'string' ||
              typeof partialHistory !== 'boolean' || typeof canRun !== 'boolean' ||
              (canRun && bytes > freeBytes)) return fail('destination');
          const destinations = original && originalPreview(reply,request);
          if (original) {
            if (!destinations) return fail('preview');
          } else if (reply.plan.destinationMode !== undefined || reply.summary.destinationMode !== undefined ||
              reply.plan.originalContext !== undefined ||
              !/^Recovered files(?: \(\d+\))?$/.test(path.basename(outputFolder)) ||
              path.join(request.targetParent,path.basename(outputFolder)) !== outputFolder) return fail('destination');
          const partial = skipped > 0;
          const detail = reply.summary.issues;
          // Match the worker budget. Never issue authority based on shortened paths or a summary.
          const bounded = Array.isArray(detail) && detail.length <= 1002 &&
            detail.every(item=>typeof item === 'string' && item.length > 0) &&
            detail.reduce((total,item)=>total+item.length,0) <= 524288;
          const complete = bounded && skipped <= 1000 && (!canRun || detail.length === skipped);
          const reviewId = canRun === true && complete ? randomUUID() : null;
          const list = complete ? detail : ['Cannot show every skipped item. Choose a smaller selection.'];
          if (reviewId) s.review = {reviewId,created:now(),folder:outputFolder,plan:reply.plan,
            partial,skipped,fileCount,original,omissions:original ? list : null};
          return {ok:true,reviewId,outputFolder,fileCount,bytes,freeBytes,skipped,partialHistory,
            destinationMode,...(original ? {destinations} : {}),
            partial,canRun:!!reviewId,issues:list};
        };
      }
      if (!sameScope) {
        s.entries.clear();
        s.ids.clear();
        s.page = null;
        s.pc = pc;
        s.mode = p.mode;
      }
    }

    // Consume synchronously; superseded work must not regain authority when the queue drains.
    s.review = null;
    s.result = method === 'open' ? s.result : null;
    s.revision = revision;
    s.pending = true;
    try {
      const reply = await ports.queue(()=>current() ? action() : invalid);
      return current() ? reply : invalid;
    } catch {
      return fail(method === 'run' ? 'interrupted' : 'unavailable');
    } finally {
      if (current()) {
        s.pending = false;
        s.used = now();
      }
    }
  }
  return {invoke,invalidate,isCopying:()=>copying};
}

module.exports = {createRecoveryService};
