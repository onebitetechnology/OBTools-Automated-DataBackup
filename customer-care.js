const {randomUUID} = require('node:crypto');
const {URL} = require('node:url');

const defaults = {
  name: 'One Bite Technology', phone: '587-290-0200',
  email: 'info@onebitetechnology.ca', contactUrl: 'https://www.onebitetechnology.ca/contact-us'
};
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
function contactPage(value) {
  if (typeof value !== 'string' || value.length > 512 ||
      !/^(?:https:\/\/)?[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(value)) return defaults.contactUrl;
  try {
    const url = new URL(/^https:/i.test(value) ? value : 'https://' + value);
    if (domain.test(url.hostname)) return url.href;
  } catch {}
  return defaults.contactUrl;
}

function contactsFor(support = {}) {
  const {name, phone, email, contactUrl} = support || {};
  const parts = typeof email === 'string' && email.length <= 254 ? email.split('@') : [];
  const valid = parts.length === 2 && parts[0].length <= 64 &&
    /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(parts[0]) && domain.test(parts[1]);
  return {
    name: typeof name === 'string' && /^[\p{L}\p{N} &'.,()-]{1,80}$/u.test(name) && name.trim() || defaults.name,
    phone: typeof phone === 'string' && /^\+?[\d ().-]{7,30}$/.test(phone) &&
      /^\d{7,15}$/.test(phone.replace(/\D/g,'')) ? phone : defaults.phone,
    email: valid ? email : defaults.email,
    contactUrl: contactPage(contactUrl)
  };
}

const failures = ['access','low-space','source','warning','partial','interrupted','integrity','failed','busy','transient','blocked','committed-with-warning'];
const events = [...failures,'offline','wrong-drive','setup','cleanup','late','never','manual'];
function versionOf(value) {
  return typeof value === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-beta(?:\.\d{1,6})?)?$/.test(value) ? value : 'unknown';
}

function diagnostics({version, windows, health = {}, attempt, drive, freeBytes}) {
  const issues = Array.isArray(health.issues) ? health.issues.filter(i=>events.includes(i)).slice(0,12) : [];
  const date = health.lastSuccessAt;
  const confirmed = typeof date === 'string' && /^\d{4}-\d\d-\d\dT/.test(date) && Number.isFinite(Date.parse(date))
    ? new Date(date).toISOString().slice(0,10) : 'unknown';
  const code = [attempt?.failureCode, attempt?.outcome, ...issues].find(c=>failures.includes(c));
  const frequency = health.schedule?.frequency;
  return [
    'I need help with DataSafe.',
    'DataSafe: ' + versionOf(version),
    'Windows: ' + versionOf(windows),
    'Last confirmed backup (UTC): ' + confirmed,
    'Failure code: ' + (code || 'none recorded'),
    'Drive: ' + (['connected','offline','wrong-drive'].includes(drive) ? drive : 'unknown'),
    'Free space: ' + (Number.isSafeInteger(freeBytes) && freeBytes >= 0 ? Math.floor(freeBytes / 2**30) + ' GiB' : 'unknown'),
    'Schedule: ' + (health.enabled === true ? (['daily','weekly'].includes(frequency) ? frequency : 'enabled') :
      health.enabled === false ? 'manual' : 'unknown'),
    'Health events: ' + (issues.join(', ') || 'none recorded')
  ].join('\n');
}

function createCustomerCare({readSupport, openExternal, hasMail}) {
  let pending;
  function prepareSupport(state = {}) {
    pending = {id:randomUUID(), contacts:contactsFor(readSupport()), subject:'DataSafe support request', body:diagnostics(state)};
    return structuredClone(pending);
  }
  function cancelSupport(id) {
    if (pending && pending.id === id) pending = null;
  }
  async function launch(id, mail) {
    if (!pending || id !== pending.id) return false;
    const {contacts, subject, body} = pending;
    if (mail) pending = null;
    try {
      if (JSON.stringify(contacts) !== JSON.stringify(contactsFor(readSupport()))) return false;
      if (mail && !hasMail()) return false;
      await openExternal(mail ? 'mailto:' + contacts.email + '?subject=' + encodeURIComponent(subject) +
        '&body=' + encodeURIComponent(body) : contacts.contactUrl);
      return true;
    } catch {
      return false;
    }
  }
  return {prepareSupport, cancelSupport, openDraft:id=>launch(id,true), openContact:id=>launch(id,false)};
}

module.exports = {createCustomerCare, contactsFor};
