const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const JSZip = require('jszip');
process.env.LEAD_DISPATCH_ENABLED = '';
const { buildExport, buildCsv } = require('../request-export');
const { createLeadDispatch } = require('../lead-dispatch');

const view = {
  reference: 'DM-270104-001',
  summary: { routeShort: 'Paris → Saint-Denis', departure: 'Paris', arrival: 'Saint-Denis', date: '15 mars 2027', volume: '4,4 m³', description: Array.from({ length: 80 }, (_, i) => `Objet ${i}`).join('\n') },
  contact: { name: 'Marie Lefèvre', phone: '+262 692 11 22 33', email: 'm@x.fr', departureStreet: '10 rue A', arrivalStreet: '12 rue B', comment: '=HYPERLINK("http://x")' },
  photos: [{ url: 'https://x/1' }, { url: 'https://x/2' }], registration: [{ url: 'https://x/3' }],
};

test('dossier : fiche, tableau, photos ; un fichier injoignable est signalé', async () => {
  const fetchFile = async url => (url.endsWith('2')
    ? { ok: false, status: 410 }
    : { ok: true, headers: new Headers({ 'content-type': 'image/png' }), arrayBuffer: async () => new Uint8Array([1, 2]).buffer });
  const zip = await JSZip.loadAsync(await buildExport(view, { fetchFile }));
  const names = Object.values(zip.files).filter(f => !f.dir).map(f => f.name).sort();
  assert.deepEqual(names, ['Dodomove-DM-270104-001.csv', 'Dodomove-DM-270104-001.pdf', 'carte-grise.png', 'fichiers-manquants.txt', 'photos/photo-1.png']);
  assert.match(await zip.file('Dodomove-DM-270104-001.pdf').async('string'), /^%PDF/);
});

test('tableau : aucune valeur du client lue comme une formule', () => {
  const csv = buildCsv(view);
  assert.match(csv, /" =HYPERLINK\(""http/);
  assert.doesNotMatch(csv, /"[=+@]/);
});

test('dossier et photos : rien avant le déblocage, tout dès la confirmation', async () => {
  const token = 'T'.repeat(32);
  const send = { id: 'recS', fields: { lien: token, statut: 'Envoyé', demande_id: 'recR', partenaire: ['recP'], reference: 'DM-270104-001', envoye_le: new Date().toISOString() } };
  const request = { id: 'recR', fields: { reference: 'DM-270104-001', has_personal_belongings: true, userEstimatedVolume: 4.44, contact_first_name: 'Marie', contact_last_name: 'Lefèvre', contact_email: 'm@x.fr', departure_city: 'Paris', arrival_city: 'Saint-Denis', photos: [{ url: 'https://x/1' }] } };
  const partner = { id: 'recP', fields: { code: 'alizes', nom: 'Alizés', email: 'a@x.fr', statut: 'prêt', prenom_contact: 'Paul' } };
  const sent = [];
  const base = table => ({
    select: () => ({ all: async () => (table === 'Envois' ? [send] : []), firstPage: async () => (table === 'Envois' ? [send] : []) }),
    find: async id => (id === 'recR' ? request : partner),
    update: async (id, fields) => { if (id === 'recS') Object.assign(send.fields, fields); return {}; },
  });
  const dispatch = createLeadDispatch({ base, resend: { emails: { send: async m => { sent.push(m); return {}; } } } });
  const app = express();
  app.use(express.json());
  app.use('/api/unlock', dispatch.router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/api/unlock/${token}`;
  try {
    assert.equal((await fetch(`${url}/dossier`)).status, 403);
    const before = await (await fetch(url)).json();
    assert.equal(before.contact, null);
    assert.equal(before.summary.volume, '4,4 m³');
    const res = await fetch(`${url}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ free: before.offer.free, amount: before.offer.amount }) });
    const after = await res.json();
    assert.equal(res.status, 200);
    assert.equal(after.photos.length, 1);
    await new Promise(r => setTimeout(r, 30));
    const customer = sent.find(m => /va vous contacter/.test(m.subject));
    assert.equal(customer.subject.endsWith('Un transporteur va vous contacter pour votre devis'), true);
    assert.doesNotMatch(customer.html, /Alizés/);
  } finally { await new Promise(r => server.close(r)); }
});
