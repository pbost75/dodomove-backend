// Dossier d'une demande débloquée, pour le transporteur : un zip avec la fiche en PDF, la même
// fiche en tableau (une ligne, pour l'importer dans son outil), les photos et la carte grise.
// Demande de Marin et Pierre du 27/12/2026. Rien n'est écrit sur le disque.

const fs = require('fs');
const path = require('path');

const LOGO = path.join(__dirname, 'assets', 'logo-dodomove.png');
const NAVY = '#243163';
const GREY = '#6b7280';
const FILE_TIMEOUT_MS = 15000;

function exportRows(view) {
  const { summary, contact, reference } = view;
  return {
    contact: [
      ['Nom', contact.name], ['Téléphone', contact.phone], ['Email', contact.email],
      ['Adresse de départ', contact.departureStreet || summary.departure],
      ['Adresse d\'arrivée', contact.arrivalStreet || summary.arrival],
      ['Message', contact.comment],
    ],
    project: [
      ['Référence', reference], ['Date', summary.date], ['Enlèvement', summary.pickup], ['Livraison', summary.delivery],
      ['Motif', summary.reason], ['Volume', summary.volume], ['Véhicules', summary.vehicles], ['Objets', summary.description],
      ['Photos', summary.photos],
    ],
  };
}

// Les polices standard du PDF n'ont ni la flèche ni les espaces fines
function pdfText(value) {
  return String(value ?? '').replace(/→/g, '-').replace(/[\u202f\u2009]/g, ' ').replace(/\r/g, '');
}

function buildPdf(view) {
  // Chargé à la demande : un souci de cette librairie ne doit jamais empêcher le serveur de démarrer
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Demande ${view.reference}`, Author: 'Dodomove' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const labelWidth = 120;
    const valueWidth = doc.page.width - left * 2 - labelWidth;
    if (fs.existsSync(LOGO)) doc.image(LOGO, left - 23, 40, { width: 130 });
    doc.y = 100;
    doc.font('Helvetica-Bold').fontSize(19).fillColor(NAVY).text(pdfText(view.summary.routeShort), left);
    const rows = exportRows(view);
    const section = (title, items) => {
      doc.moveDown(1).font('Helvetica-Bold').fontSize(13).fillColor(NAVY).text(title, left).moveDown(0.4);
      for (const [label, value] of items) {
        if (!value) continue;
        const text = pdfText(value);
        doc.font('Helvetica').fontSize(10.5);
        const height = doc.heightOfString(text, { width: valueWidth });
        // Une ligne courte ne se coupe pas entre deux pages ; une longue liste continue sur la suivante
        if (doc.y + Math.min(height, 60) > doc.page.height - 60) doc.addPage();
        const y = doc.y;
        doc.fillColor(GREY).text(label, left, y, { width: labelWidth - 8 });
        doc.fillColor('#111827').text(text, left + labelWidth, y, { width: valueWidth });
        doc.moveDown(0.45);
      }
    };
    section('Contact', rows.contact);
    section('Le projet', rows.project);
    doc.moveDown(1).font('Helvetica').fontSize(9).fillColor(GREY)
      .text('Demande transmise par Dodomove. Les dimensions marquées « estimation Dodomove » sont à vérifier avec le client.', left, doc.y, { width: doc.page.width - left * 2 });
    doc.end();
  });
}

// Point-virgule et BOM : Excel en français l'ouvre directement. Une valeur saisie par le client ne
// doit jamais être lue comme une formule.
function buildCsv(view) {
  const { contact, project } = exportRows(view);
  const rows = [...project.slice(0, 1), ...contact, ...project.slice(1)];
  const cell = (value) => {
    const text = String(value ?? '');
    return `"${(/^[=+\-@\t\r]/.test(text) ? ` ${text}` : text).replace(/"/g, '""')}"`;
  };
  return `\ufeff${rows.map(([l]) => cell(l)).join(';')}\r\n${rows.map(([, v]) => cell(v)).join(';')}\r\n`;
}

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

async function download(file, fetchFile) {
  const res = await fetchFile(file.url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get('content-type') || '').split(';')[0];
  return { data: Buffer.from(await res.arrayBuffer()), extension: EXTENSIONS[type] || 'jpg' };
}

async function buildExport(view, { fetchFile = fetch } = {}) {
  const JSZip = require('jszip');
  const zip = new JSZip();
  const name = `Dodomove-${view.reference}`;
  zip.file(`${name}.pdf`, await buildPdf(view));
  zip.file(`${name}.csv`, buildCsv(view));
  const files = [
    ...(view.photos || []).map((f, i) => ({ ...f, target: `photos/photo-${i + 1}` })),
    ...(view.registration || []).map((f, i) => ({ ...f, target: `carte-grise${i ? `-${i + 1}` : ''}` })),
  ];
  const results = await Promise.allSettled(files.map(f => download(f, fetchFile)));
  const missing = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') zip.file(`${files[i].target}.${r.value.extension}`, r.value.data);
    else missing.push(files[i].target);
  });
  if (missing.length) {
    zip.file('fichiers-manquants.txt', `Ces fichiers n'ont pas pu être joints : ${missing.join(', ')}.\nIls restent visibles sur la page de la demande.\n`);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { buildExport, buildCsv, buildPdf };
